import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ImportService } from '../electron/main/import.js';
import { ProjectService } from '../electron/main/project.js';
import { exec } from '../electron/main/utils.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-init-'));
  roots.push(root);
  return {
    root,
    project: new ProjectService('create-test'),
    input: { root, title: '开书', kind: 'novel' as const },
  };
}
describe('建书要么完整可用，要么能安全重来', () => {
  it('在导入后半段失败也不留下半本可打开的书，可重试同一位置', async () => {
    const { root, project, input } = await fixture();
    const imported = [
      { path: '一.md', content: '第一章\n测试原文。' },
      { path: '二'.repeat(330) + '.txt', content: '第二章' },
    ];
    await expect(project.create(input, imported)).rejects.toThrow();
    expect((await readdir(root)).filter((name) => name !== '.git')).toEqual([]);
    expect(project.isActive).toBe(false);
    const state = await project.create(input, imported.slice(0, 1));
    expect(state.dataWarnings).toEqual([]);
    expect(state.manuscriptStats.draftedChapterCount).toBe(1);
  });
  it('普通目录的稿件只能经导入预览并复制，误开不能就地留下隐藏文件和空书', async () => {
    const { root, project } = await fixture();
    await writeFile(path.join(root, '稿件.TXT'), '原字节\r\n');
    await expect(project.open(root)).rejects.toThrow('导入');
    const importer = new ImportService();
    const preview = await importer.inspectLooseDirectory(root);
    expect(preview?.files.map((item) => item.name)).toEqual(['稿件.txt']);
    expect(await readdir(root)).toEqual(['稿件.TXT']);
    expect(await readFile(path.join(root, '稿件.TXT'), 'utf8')).toBe('原字节\r\n');
  });
  it('已经有作品记录而清单缺失时不能自动创建新身份', async () => {
    const { root, project } = await fixture();
    await mkdir(path.join(root, '.novel', 'events'), { recursive: true });
    await expect(project.open(root)).rejects.toThrow('清单');
    expect(await readdir(root)).toEqual(['.novel']);
    expect(await readdir(path.join(root, '.novel'))).toEqual(['events']);
  });
  it('已有本地历史和待删除稿件即使看起来空白也拒绝覆盖', async () => {
    const { root, project, input } = await fixture();
    await exec('git', ['init'], root);
    const file = path.join(root, 'AGENTS.md');
    await writeFile(file, '还要恢复的旧稿');
    await exec('git', ['add', 'AGENTS.md'], root);
    await rm(file);
    await expect(project.create(input)).rejects.toThrow(/版本|内容/);
    expect(await readdir(root)).toEqual(['.git']);
    expect((await exec('git', ['show', ':AGENTS.md'], root)).stdout).toBe('还要恢复的旧稿');
  });
  it('版本目录异常时还未建立清单或发布文件', async () => {
    const { root, project, input } = await fixture();
    await writeFile(path.join(root, '.git'), 'invalid');
    await expect(project.create(input)).rejects.toThrow();
    expect(await readdir(root)).toEqual(['.git']);
  });
  it('链接目录不允许作为新书的落点，两个请求同时建立新书只有一个成功', async () => {
    const { root, project, input } = await fixture();
    const target = path.join(root, '新书');
    await mkdir(target);
    await symlink(target, path.join(root, '别名'));
    await expect(project.create({ ...input, root: path.join(root, '别名') })).rejects.toThrow(/链接|原目录/);
    expect(await readdir(target)).toEqual([]);
    const done = await Promise.allSettled(
      ['甲', '乙'].map((title, i) =>
        new ProjectService('seed' + i).create({ ...input, root: target, title }, [
          { path: '正文.txt', content: title },
        ])
      )
    );
    expect(done.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const success = await project.open(target);
    expect((await project.readFile('manuscript/正文.txt')).content).toBe(success.manifest.title);
    expect(success.dataWarnings).toEqual([]);
  });
});

it('作品直接打开，混有空正文目录和资料的原稿只预览正文，不带入项目说明', async () => {
  const { root, project } = await fixture();
  const importer = new ImportService();
  await mkdir(path.join(root, 'manuscript'));
  await mkdir(path.join(root, 'canon'));
  await writeFile(path.join(root, 'canon', '人物.md'), '资料');
  await writeFile(path.join(root, '随笔.txt'), '原稿');
  await writeFile(path.join(root, 'README.md'), '说明');
  expect((await importer.inspectLooseDirectory(root))?.files.map((item) => item.name)).toEqual(['随笔.txt']);
  const other = await fixture();
  await project.create(other.input);
  expect(await importer.inspectLooseDirectory(other.root)).toBeNull();
});
