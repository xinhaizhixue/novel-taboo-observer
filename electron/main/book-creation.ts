import { lstat, mkdir, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { checkBookDestination, scanTextTree } from './text-tree.js';
import { MANIFEST_PATH, PROJECT_FOLDERS } from '../../src/shared/constants.js';
import { STORY_PLAN_TEMPLATE, storyPlanPath } from '../../src/shared/planning-audit.js';
import type { ProjectManifest } from '../../src/shared/types.js';
import { eventBatch, type EventChange } from './events.js';
import { GitService } from './git.js';
import type { ImportedFile } from './import.js';
import { validateManifest } from './manifest.js';
import { atomicWrite, checkedPath, exists, hashText } from './utils.js';

const incomplete = '作品记录已存在，但找不到清单。请先恢复作品记录，或把正文导入到新的位置。原件未改动。';

async function checkDirectory(root: string) {
  const entry = await lstat(root);
  if (entry.isSymbolicLink() || !entry.isDirectory())
    throw new Error('请选择实际的作品目录，不要选择文件或链接。');
}

/** A loose collection has no workbench layout. Inspect names only. Never initialize
 * a Git repository among an author's originals as a side effect of opening it. */
export async function bookLayout(root: string): Promise<'book' | 'empty' | 'adopt' | 'import'> {
  await checkDirectory(root);
  const manifest = await checkedPath(root, MANIFEST_PATH);
  if (await exists(manifest)) return 'book';
  if (await exists(path.join(root, '.novel'))) throw new Error(incomplete);
  const { files: texts, skipped } = await scanTextTree(root, 'layout');
  if (!texts.length && skipped.length) throw new Error('目录中有独立作品或版本库，请分别选择要打开的子目录。');
  if (texts.some((file) => file.startsWith('manuscript/'))) return 'adopt';
  if (texts.some((file) => !PROJECT_FOLDERS.some((dir) => file.startsWith(dir + '/')))) return 'import';
  if (
    !texts.length &&
    (await readdir(root)).some(
      (name) => name !== '.git' && name !== '.DS_Store' && !PROJECT_FOLDERS.some((folder) => name === folder)
    )
  )
    throw new Error('没有找到可打开的稿件。请直接选择作品目录，或用“新建作品”选择空目录。');
  return texts.length ? 'adopt' : 'empty';
}

export async function prepareNewDirectory(root: string) {
  await checkBookDestination(root);
  await mkdir(root, { recursive: true });
  await checkDirectory(root);
  const entries = await readdir(root);
  if (entries.some((name) => name !== '.git'))
    throw new Error('目标目录已有内容，请填写新目录或空目录。接管已有作品请使用“打开其他作品”。');
  if (entries.includes('.git')) {
    if (!(await lstat(path.join(root, '.git'))).isDirectory())
      throw new Error('目标目录已有版本记录，请选择新目录。');
    const git = new GitService(root);
    if ((await git.status()).files.length || (await git.hasHistory()))
      throw new Error('此目录仍有本地版本或待恢复的文件，请选择新目录。');
  }
}

/** Publish a new manifest last. An open or a second creator cannot see partial
 * chapters as a working book. Rollback never walks/removes a tree. */
export async function initializeBook(
  root: string,
  manifest: ProjectManifest,
  sessionId: string,
  seeds: ImportedFile[],
  changes: EventChange[],
  fresh: boolean
) {
  validateManifest(root, manifest);
  await checkBookDestination(root);
  const batch = eventBatch(sessionId, manifest.activeWorkId, changes);
  const files = [
    ...seeds,
    { path: '.novel/events/' + batch.key, content: batch.lines.join('\n') + '\n' },
    { path: MANIFEST_PATH, content: JSON.stringify(manifest, null, 2) + '\n' },
  ];
  const owned = new Map<string, { inode: bigint; device: bigint; digest: string }>();
  const folders = new Set<string>();
  const paths = new Set<string>();
  const git = new GitService(root);
  const ensure = async (name: string, claim = false) => {
    const dir = await checkedPath(root, name);
    try {
      await mkdir(dir);
      folders.add(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (claim) throw new Error('这里已有作品，或另一个窗口正在建书。请选择新目录。');
      if (!(await lstat(dir)).isDirectory()) throw new Error('文件与作品目录同名，请选择其他位置。');
    }
    paths.add(name);
  };
  try {
    // This directory is also the creation lock. Never take over another creator's contents.
    await ensure('.novel', true);
    await git.ensureRepository();
    const openedDirty = fresh
      ? new Set<string>()
      : new Set((await git.status()).files.map((file) => file.path));
    for (const name of PROJECT_FOLDERS) await ensure(name);
    for (const file of files) {
      const parts = file.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join('/');
        if (!paths.has(parent)) await ensure(parent);
      }
      const target = await checkedPath(root, file.path);
      let receipt: { inode: bigint; device: bigint; digest: string } | undefined;
      await atomicWrite(target, file.content, {
        exclusive: true,
        beforePublish: async (temporary) => {
          const stat = await lstat(temporary, { bigint: true });
          receipt = { inode: stat.ino, device: stat.dev, digest: hashText(file.content) };
          await checkedPath(root, file.path);
        },
      });
      owned.set(file.path, receipt!);
    }
    return openedDirty;
  } catch (error) {
    for (const [name, receipt] of [...owned].reverse()) {
      try {
        const target = await checkedPath(root, name);
        const stat = await lstat(target, { bigint: true });
        if (
          stat.ino === receipt.inode &&
          stat.dev === receipt.device &&
          stat.isFile() &&
          hashText(await readFile(target)) === receipt.digest
        )
          await unlink(target);
      } catch {
        /* Leave any changed or inaccessible file in place. */
      }
    }
    for (const name of [...folders].reverse()) {
      try {
        await rmdir(await checkedPath(root, name));
      } catch {
        /* not empty or no longer ours */
      }
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'ENOTDIR')
      throw new Error('建书时遇到了同名文件。原件未覆盖，请检查目录。');
    if (code === 'ENAMETOOLONG') throw new Error('目录或章节名过长。请缩短名称后重试，原稿未改动。');
    throw error;
  }
}

/** Templates are files for the author. Model instructions come from the active
 * capability modules, never by scanning arbitrary files inside a book. */
export function seedFiles(manifest: ProjectManifest, imported: ImportedFile[] = [], idea = '', full = true) {
  const prefix = manifest.works[0].manuscriptRoot + '/';
  const result: ImportedFile[] = imported.length
    ? imported.map((file) => ({ ...file, path: prefix + file.path }))
    : [{ path: prefix + '第一章.md', content: '# 第一章\n\n' }];
  result.push({
    path: 'canon/故事正典.md',
    content:
      '# 故事正典\n\n> AI 推断与建议不得自动升级为作者确认。\n\n## 人物\n\n## 世界规则\n\n## 时间线\n\n## 知识边界\n\n## 伏笔与承诺\n',
  });
  result.push({
    path: 'planning/滚动规划.md',
    content: `# ${manifest.title} · 滚动规划\n\n## 初始灵感（待确认）\n\n${
      idea || '待探索'
    }\n\n## 全书方向与结局假设\n\n待探索\n\n## 当前卷骨架\n\n## 未来一至三章\n`,
  });
  result.push({ path: storyPlanPath(manifest), content: STORY_PLAN_TEMPLATE });
  if (!full) return result;
  result.push({
    path: 'research/README.md',
    content:
      '# 研究资料\n\nResearcher 可以在任务授权范围内写入这里。区分来源事实、合理推断和待核实问题；研究资料不会自动升级为作品正典。\n',
  });
  result.push({
    path: 'decisions/README.md',
    content: '# 已确认决定\n\n高影响创作决定写在这里，保留日期、理由和影响范围。\n',
  });
  result.push({
    path: 'canon/作品风格.md',
    content:
      '# 作品风格与角色声音\n\n## 已确认规则\n\n## 候选规则（需作者确认）\n\n## 角色声音\n\n## 临时例外\n',
  });
  result.push({
    path: 'AGENTS.md',
    content: `# 小说 Agent 协作规则\n\n这里保存中文长篇小说，请尊重这部作品的题材、节奏和视角。\n\n- 正文位于 \`manuscript/\`，正典位于 \`canon/\`，滚动规划位于 \`planning/\`，研究资料位于 \`research/\`。\n- 工作台发起写作时，Writer 只返回授权 Markdown/TXT 稿件的改动。经工作台校验后写入。Researcher 同样只交付指定的 \`research/\` 范围。\n- 不得执行 \`git add\`、\`git commit\`、\`git push\`、\`git pull\`、merge 或 rebase；这些动作必须由作者另行明确授权。\n- 不得把 AI 推断或建议升级为作者确认的正典。核心正典变化只提出候选、证据和影响分析。\n- 保留人物知识边界、时间线、伏笔与正文证据。上下文不足时明确说明，不编造已经发生的事实。\n- 不建立隐藏正文草稿。作者可在工作台比较或撤回本次修改。\n- 不修改 \`.novel/events/\` 的历史行；平台事件只追加。\n`,
  });
  result.push({
    path: '.novel/roles/writer.md',
    content:
      '# Writer\n\n工作台按任务提供正文与参考材料，按作者选定的写法交付文字。尊重人物知识、视角和声音。由工作台校验改动范围和版本后写入。本文件是说明，实际生效的写作指令见本轮记录。\n',
  });
  result.push({
    path: '.novel/roles/observer.md',
    content:
      '# Observer\n\n只读本次送审的版本。整章精读先独立阅读全文，再结合本轮实际提供的材料复核。局部检查只看改处和相邻文字，不能代替整章结论。评论必须逐字锚定原文。正文变化后重新核对版本，旧意见留作历史。即使没有意见，也由作者判断是否采用。\n',
  });
  result.push({
    path: '.novel/README.md',
    content:
      '# .novel 数据目录\n\n`manifest.json` 标识项目与数据版本。`events/YYYY-MM/session-*.jsonl` 是目标、任务、评论、反馈和 Agent 摘要的只追加事件流，随 Git 迁移。完整 Agent 日志、界面缓存、登录凭据与未保存恢复点不放在这里。\n',
  });
  result.push({ path: '.gitignore', content: ['.DS_Store', '*.swp', '*.tmp', ''].join('\n') });
  return result;
}
