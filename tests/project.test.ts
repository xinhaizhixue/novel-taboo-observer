import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectService } from '../electron/main/project.js';
import { storyPlanPath } from '../src/shared/planning-audit.js';
import { exec } from '../electron/main/utils.js';
import type { AuthorProfile } from '../src/shared/types.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-project-'));
  roots.push(root);
  const project = new ProjectService('test-session');
  const state = await project.create({ root, title: '雾城来信', kind: 'novel', idea: '死者会在雨夜寄回一封信。' });
  return { root, project, state };
}

describe('可迁移作品仓库', () => {
  it('把正文、正典、规划、目标和任务写入 Git 仓库', async () => {
    const { root, state } = await fixture();
    expect(state.manifest.title).toBe('雾城来信');
    expect(state.manifest.gitPolicy).toBe('author-checkpoints');
    expect(state.continueCard.next.length).toBeGreaterThan(0);
    expect(state.manuscriptStats).toMatchObject({ targetCharacters: 0, progress:0, chapterCount: 1, draftedChapterCount: 0, totalCharacters: 0 });
    expect(state.planningAudit.attention).toHaveLength(6);
    expect(await readFile(path.join(root, 'planning', '全书路线.md'), 'utf8')).toContain('待定：谁在改变，又有谁不肯改变');
    expect(await readFile(path.join(root, 'manuscript', '第一章.md'), 'utf8')).not.toContain('创作灵感');
    expect(await readFile(path.join(root, 'planning', '滚动规划.md'), 'utf8')).toContain('死者会在雨夜寄回一封信。');
    expect(await readFile(path.join(root, 'research', 'README.md'), 'utf8')).toContain('不会自动升级为作品正典');
    const events = await readFile(path.join(root, '.novel', 'events', new Date().toISOString().slice(0, 7), 'session-test-session.jsonl'), 'utf8');
    expect(events).toContain('goal.upsert');
    expect(events).toContain('task.upsert');
  });

  it('从新目录绝对路径创建作品，拒绝覆盖已有 Git 仓库内容', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-new-root-'));
    roots.push(base);
    const novelRoot = path.join(base, '待创建的新书');
    const project = new ProjectService('new-root');
    const created = await project.create({ root: novelRoot, title: '新书', kind: 'novel' });
    expect(created.root).toBe(novelRoot);
    expect((await readFile(path.join(novelRoot, 'planning', '全书路线.md'), 'utf8'))).toContain('人物变化与选择');

    const existing = path.join(base, '已有内容');
    await exec('git', ['init', existing], base);
    await writeFile(path.join(existing, 'README.md'), '保留原文件');
    await expect(new ProjectService('must-not-overwrite').create({ root: existing, title: '误建', kind: 'novel' })).rejects.toThrow('目标目录已有内容');
    expect(await readFile(path.join(existing, 'README.md'), 'utf8')).toBe('保留原文件');
    await expect(new ProjectService('relative').create({ root: 'relative-path', title: '误建', kind: 'novel' })).rejects.toThrow('绝对路径');
  });

  it('把仅本地提交策略写进作品清单并在重新打开后恢复', async () => {
    const { root, project } = await fixture();
    const updated = await project.updateGitPolicy('local-only');
    expect(updated.manifest.gitPolicy).toBe('local-only');
    const manifest = JSON.parse(await readFile(path.join(root, '.novel', 'manifest.json'), 'utf8')) as { gitPolicy?: string };
    expect(manifest.gitPolicy).toBe('local-only');
    const restored = await new ProjectService('local-only-restore').open(root);
    expect(restored.manifest.gitPolicy).toBe('local-only');
    const events = await project.eventStore.all();
    expect(events.some((event) => event.type === 'project.policy.updated' && (event.payload as { git?: string }).git === 'local-only')).toBe(true);
  });

  it('保存计划篇幅并汇总跨章节正文进度', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-target-'));
    roots.push(root);
    const project = new ProjectService('target-session');
    await project.create({ root, title: '百万字测试', kind: 'novel', targetCharacters: 1_100_000 });
    await project.writeFile('manuscript/第二章.md', '# 第二章\n\n一二三四五', undefined, true);
    const state = await project.state();
    expect(state.manifest.targetCharacters).toBe(1_100_000);
    expect(state.manuscriptStats.chapterCount).toBe(2);
    expect(state.manuscriptStats.draftedChapterCount).toBe(1);
    expect(state.manuscriptStats.totalCharacters).toBe(5);
  });

  it('刷新期间正文被移走时用同一份新快照重建目录和字数', async () => {
    const { root, project } = await fixture();
    await project.writeFile('manuscript/第二章.md', '# 第二章\n\n即将被外部移走的正文。', undefined, true);
    const actualFiles = project.files.bind(project);
    vi.spyOn(project, 'files')
      .mockImplementationOnce(async () => {
        const stale = await actualFiles();
        await rm(path.join(root, 'manuscript', '第二章.md'));
        return stale;
      })
      .mockImplementation(actualFiles);

    const state = await project.state();
    expect(state.files.some((file) => file.path === 'manuscript/第二章.md')).toBe(false);
    expect(state.manuscriptStats.chapterCount).toBe(1);
    expect(state.manuscriptStats.totalCharacters).toBe(0);
  });

  it('换一个本机实例后可从 manifest 与事件重建关键状态', async () => {
    const { root, state } = await fixture();
    const otherComputer = new ProjectService('other-session');
    const restored = await otherComputer.open(root);
    expect(restored.manifest.projectId).toBe(state.manifest.projectId);
    expect(restored.tasks.map((item) => item.title)).toContain('完成开书最小准备');
    expect(restored.continueCard.lastFile).toBe('manuscript/第一章.md');
  });

  it('继续创作跟随正在执行的章节任务，不停留在旧焦点或最近打开的研究文件', async () => {
    const { project } = await fixture();
    const before = await project.state();
    const current = before.tasks.find((task) => task.status === 'now')!;
    await project.eventStore.append('project.position', { filePath: 'research/README.md', stage: '开篇和前三章', focus: '旧建议：先审议路线' }, 'system');
    await project.eventStore.append('task.upsert', { ...current, title: '第一章：完成第一次救援', level: 'chapter', assignee: 'writer', links: ['manuscript/第一章.md'], updatedAt: new Date().toISOString() } as never, 'author');
    const updated = await project.state();
    expect(updated.continueCard).toMatchObject({ lastFile: 'manuscript/第一章.md', focus: '第一章：完成第一次救援' });
    expect(updated.continueCard.location).toContain('第一章');
  });

  it('当前任务完成后不继续显示旧章节的审查焦点', async () => {
    const { project } = await fixture();
    const state = await project.state();
    const current = state.tasks.find((task) => task.status === 'now')!;
    await project.eventStore.append('task.upsert', { ...current, status: 'completed', updatedAt: new Date().toISOString() } as never, 'observer');
    await project.eventStore.append('project.position', { filePath: 'manuscript/第一章.md', stage: '逐章创作、观察和修订', focus: '审查第一章并推进下一章' }, 'agent');
    const updated = await project.state();
    expect(updated.continueCard.focus).toBe(updated.continueCard.goal?.title);
  });

  it('作者档案候选与证据随仓库迁移，但状态仍明确区分是否生效', async () => {
    const { root, project } = await fixture();
    const timestamp = new Date().toISOString();
    const profile: AuthorProfile = {
      schemaVersion: 1,
      id: 'author-portable-style',
      name: '迁移测试作者',
      updatedAt: timestamp,
      rules: [
        { id: 'confirmed-rule', category: 'voice', text: '已确认声音', status: 'confirmed', evidence: ['作者决定'], createdAt: timestamp, updatedAt: timestamp },
        { id: 'candidate-rule', category: 'improvement', text: '待确认候选', status: 'candidate', evidence: ['第一条正文证据', '第二条反馈证据'], createdAt: timestamp, updatedAt: timestamp }
      ]
    };
    await project.linkAuthorProfile(profile);
    const manifest = JSON.parse(await readFile(path.join(root, '.novel', 'manifest.json'), 'utf8')) as { authorProfile: { snapshot: string } };
    const snapshot = JSON.parse(manifest.authorProfile.snapshot) as AuthorProfile;
    expect(snapshot.rules.map((rule) => rule.status)).toEqual(['confirmed', 'candidate']);
    expect(snapshot.rules.find((rule) => rule.status === 'candidate')?.evidence).toHaveLength(2);
  });

  it('从“打开其他仓库”接管空Git仓库时也建立可写第一章和最小引导', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-open-empty-'));
    roots.push(root);
    await exec('git', ['init'], root);
    const state = await new ProjectService('open-empty-session').open(root);
    expect(state.files.map((file) => file.path)).toEqual(expect.arrayContaining(['manuscript/第一章.md', 'planning/滚动规划.md', 'canon/故事正典.md']));
    expect(state.continueCard.next.length).toBeGreaterThan(0);
    expect(await readFile(path.join(root, 'manuscript', '第一章.md'), 'utf8')).toContain('# 第一章');
  });

  it('事件行损坏时保留有效历史并显示可恢复诊断', async () => {
    const { root, state } = await fixture();
    const eventFile = path.join(root, '.novel', 'events', new Date().toISOString().slice(0, 7), 'session-test-session.jsonl');
    await appendFile(eventFile, '{损坏的事件行\n', 'utf8');
    const restored = await new ProjectService('diagnostic-session').open(root);
    expect(restored.tasks.map((item) => item.title)).toContain(state.tasks[0].title);
    expect(restored.dataWarnings[0]).toContain('已保留原文件并跳过该行');
  });

  it('不静默改写不兼容的数据版本', async () => {
    const { root } = await fixture();
    const manifestPath = path.join(root, '.novel', 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { schemaVersion: number };
    await writeFile(manifestPath, JSON.stringify({ ...manifest, schemaVersion: 0 }), 'utf8');
    await expect(new ProjectService('old-version').open(root)).rejects.toThrow('先备份仓库');
    await writeFile(manifestPath, JSON.stringify({ ...manifest, schemaVersion: 999 }), 'utf8');
    await expect(new ProjectService('future-version').open(root)).rejects.toThrow('请升级工作台');
  });

  it('期望哈希不一致时返回冲突并保留磁盘内容', async () => {
    const { project } = await fixture();
    const file = await project.readFile('manuscript/第一章.md');
    await project.writeFile(file.path, `${file.content}外部修改`, file.hash);
    const conflicted = await project.writeFile(file.path, `${file.content}作者未保存修改`, file.hash);
    expect('conflict' in conflicted).toBe(true);
    expect((await project.readFile(file.path)).content).toContain('外部修改');
  });

  it('新建文件绝不覆盖同名正文，并能全文搜索', async () => {
    const { project } = await fixture();
    await expect(project.writeFile('manuscript/第一章.md', '不应覆盖', undefined, true)).rejects.toThrow('已经存在');
    const results = await project.search('死者会在雨夜');
    expect(results[0]).toMatchObject({ path: 'planning/滚动规划.md', line: 5 });
    expect(results.some(item => item.path.startsWith('manuscript/'))).toBe(false);
    expect((await project.readFile('manuscript/第一章.md')).content).not.toBe('不应覆盖');
  });

  it('为可读Diff提供HEAD与工作区两个真实版本，并暴露仓库信息', async () => {
    const { root, project } = await fixture();
    await exec('git', ['add', '.'], root);
    await exec('git', ['-c', 'user.name=Novel Test', '-c', 'user.email=novel@test.invalid', 'commit', '-m', '初始版本'], root);
    const before = await project.readFile('manuscript/第一章.md');
    await project.writeFile(before.path, `${before.content}\n作者修改`, before.hash);
    const versions = await project.gitService.versions(before.path);
    expect(versions).toMatchObject({ oldExists: true, newExists: true, binary: false });
    expect(versions.oldContent).not.toContain('作者修改');
    expect(versions.newContent).toContain('作者修改');
    const info = await project.gitService.info();
    expect(info).toMatchObject({ root, clean: false, changedFiles: 1 });
    expect(info.branch).toBeTruthy();
  });

  it('搜索章节号时优先返回文件名命中的章节，而不是前文里的预告', async () => {
    const { project } = await fixture();
    await project.writeFile('manuscript/第531章-预告.md', '# 第531章\n\n下一章进入第532章。', undefined, true);
    await project.writeFile('manuscript/第532章-目标.md', '# 第532章 目标\n\n正文。', undefined, true);
    const results = await project.search('532');
    expect(results[0]).toMatchObject({ path: 'manuscript/第532章-目标.md', line: 1 });
    expect(results.some((result) => result.path === 'manuscript/第531章-预告.md')).toBe(true);
  });

  it('安全移动章节且不覆盖已有文件', async () => {
    const { project } = await fixture();
    const before = await project.readFile('manuscript/第一章.md');
    await project.moveFile('manuscript/第一章.md', 'manuscript/第一卷/第001章.md');
    expect((await project.readFile('manuscript/第一卷/第001章.md')).content).toBe(before.content);
    await project.writeFile('manuscript/目标已存在.md', '已有内容', undefined, true);
    await expect(project.moveFile('manuscript/第一卷/第001章.md', 'manuscript/目标已存在.md')).rejects.toThrow('已经存在');
    expect((await project.readFile('manuscript/目标已存在.md')).content).toBe('已有内容');
  });

  it('以作者看得懂的分卷和章号顺序返回目录', async () => {
    const { project } = await fixture();
    await project.moveFile('manuscript/第一章.md', 'manuscript/第一卷/第001章.md');
    await project.writeFile('manuscript/第十卷/第901章.md', '# 第901章', undefined, true);
    await project.writeFile('manuscript/第七卷/第469章.md', '# 第469章', undefined, true);
    await project.writeFile('manuscript/第二卷/第071章.md', '# 第071章', undefined, true);
    expect((await project.files()).filter((file) => file.category === 'manuscript').map((file) => file.path)).toEqual([
      'manuscript/第一卷/第001章.md',
      'manuscript/第二卷/第071章.md',
      'manuscript/第七卷/第469章.md',
      'manuscript/第十卷/第901章.md'
    ]);
  });

  it('系列作品使用独立正文目录并可切换当前作品', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-series-'));
    roots.push(root);
    const project = new ProjectService('series-session');
    let state = await project.create({ root, title: '雾城系列', kind: 'series', idea: '每本书追查同一场旧案。' });
    expect(state.continueCard.lastFile).toBe('manuscript/work-1/第一章.md');
    await project.writeFile(storyPlanPath(state.manifest), '# 全书路线\n\n## 作品承诺\n第一部专注破解旧案背后的集体记忆谜题。\n');
    state = await project.state();
    expect(state.planningAudit.items.find((item) => item.key === 'promise')?.status).toBe('recorded');
    state = await project.addWork('第二部');
    expect(state.manifest.works).toHaveLength(2);
    expect(state.continueCard.lastFile).toBe('manuscript/work-2/第一章.md');
    expect(state.continueCard.focus).toContain('第二部');
    expect(state.planningAudit.items.find((item) => item.key === 'promise')?.status).toBe('missing');
    state = await project.activateWork('work-1');
    expect(state.manifest.activeWorkId).toBe('work-1');
    expect(state.continueCard.lastFile).toBe('manuscript/work-1/第一章.md');
    expect(state.planningAudit.items.find((item) => item.key === 'promise')?.status).toBe('recorded');
  });

  it('位于另一个 Git 仓库下时仍初始化为独立小说仓库', async () => {
    const outer = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-outer-git-'));
    roots.push(outer);
    await exec('git', ['init'], outer);
    const inner = path.join(outer, 'novels', '独立作品');
    const project = new ProjectService('nested-session');
    await project.create({ root: inner, title: '独立作品', kind: 'novel' });
    expect(await realpath((await exec('git', ['rev-parse', '--show-toplevel'], inner)).stdout.trim())).toBe(await realpath(inner));
  });
});

describe('写作计划和停笔便签',()=>{
  it('兼容旧稿，作者标记的完结只对当时内容有效，后续改动回到修订阶段',async()=>{
    const {project,state}=await fixture();
    const file=state.continueCard.lastFile!;
    const input={projectRoot:state.root,workId:'work-1',expectedPlan:state.manuscriptStats.planVersion!,
      manuscriptVersion:state.manuscriptStats.version!,status:'completed' as const,nextNote:'别忘了车票。',targetCharacters:73800};
    await expect(project.updateWritingPlan(input)).rejects.toThrow('正文');
    const v1=await project.writeFile(file,'# 第一章\n\n测试段');
    await expect(project.updateWritingPlan(input)).rejects.toThrow('正文已变化');
    const version = (await project.state()).manuscriptStats.version!;
    const complete=await project.updateWritingPlan({...input,manuscriptVersion:version});
    expect(complete.manuscriptStats).toMatchObject({phase:'completed',targetCharacters:73800});
    expect(complete.continueCard.stage).toContain('交稿');
    expect(complete.tasks.some(t=>t.authorAcceptedAt)).toBe(false);
    await expect(project.updateWritingPlan({...input,status:'serializing'})).rejects.toThrow('已更新');
    await project.writeFile(file,'# 第一章\n\n改动',v1.hash);
    const reopened=await new ProjectService('return').open(state.root);
    expect(reopened.manuscriptStats.phase).toBe('revision');
    expect(reopened.manifest.works[0].nextNote).toBe(input.nextNote);
  });
  it('便签和字数计划独立，不可用上一部的旧窗口更新本部',async()=>{
    const root=await mkdtemp(path.join(os.tmpdir(),'novel-plan-'));roots.push(root);
    const project=new ProjectService('plan-series');
    const state=await project.create({root,title:'上下',kind:'series',targetCharacters:40327});
    const plan={projectRoot:state.root,workId:'work-1',expectedPlan:state.manuscriptStats.planVersion!,
      manuscriptVersion:state.manuscriptStats.version!,status:'planning' as const,nextNote:'停在站台上。',targetCharacters:36000};
    await project.updateWritingPlan(plan);
    const other=await project.addWork('下');
    expect(other.manuscriptStats.targetCharacters).toBe(0);
    expect(other.manifest.works[1].nextNote).toBeUndefined();
    await expect(project.updateWritingPlan(plan)).rejects.toThrow('作品已切换');
    const original=await project.activateWork('work-1');
    expect(original.manuscriptStats.targetCharacters).toBe(36000);
    expect(original.manifest.works[0].nextNote).toBe(plan.nextNote);
  });
});

it('工作台记住实际保存版本。查看引文和打开资料不改停笔章，切换后原书可恢复，同名替代物不沿用',async()=>{
 const {project,root}=await fixture();
 const first='manuscript/第一章.md',next='manuscript/第二章.md';
 await project.writeFile(first,'已完成的第一章');
 await project.writeFile(next,'续写在这里');
 const {hash}=await project.readFile(next);
 await project.eventStore.append('file.changed',{path:next,hash,origin:'author'},'author');
 await project.eventStore.append('project.position',{filePath:first},'system');
 await project.eventStore.append('project.position',{filePath:'research/README.md'},'system');
 const reopened=new ProjectService('reopened');
 await reopened.open(root);
 expect((await reopened.state()).continueCard).toMatchObject({lastWritten:next,lastViewed:first});
 await reopened.writeFile(next,'另一个版本');
 expect((await reopened.state()).continueCard.lastWritten).toBeUndefined();
});

it('写完便签与撤销都只动本部便签，不重新确认旧稿完结，也不覆盖新便签', async () => {
  const { project, state } = await fixture();
  const projectRoot = state.root,
    workId = 'work-1',
    file = state.continueCard.lastFile!;
  const v1 = await project.writeFile(file, '# 第一章\n\n夹具文字。');
  const plan = {
    projectRoot,
    workId,
    expectedPlan: state.manuscriptStats.planVersion!,
    manuscriptVersion: (await project.state()).manuscriptStats.version!,
    status: 'completed' as const,
    nextNote: '下一次先问门房。',
    targetCharacters: 57753,
  };
  const complete = await project.updateWritingPlan(plan);
  const old = complete.manifest.works[0];
  const finish = {
    projectRoot,
    workId,
    expectedPlan: complete.manuscriptStats.planVersion!,
    action: 'finish-note' as const,
    nextNote: plan.nextNote,
  };
  await project.writeFile(file, '# 第一章\n\n夹具修订。', v1.hash);
  await expect(project.updateWritingPlan({ ...finish, nextNote: '另一张便签' })).rejects.toThrow('便签已变化');
  await expect(project.updateWritingPlan({ ...finish, action: 'restore-note' })).rejects.toThrow('已有新便签');
  const done = await project.updateWritingPlan(finish);
  expect(done.manuscriptStats).toMatchObject({ phase: 'revision', targetCharacters: 57753 });
  expect(done.manifest.works[0].nextNote).toBeUndefined();
  expect(done.manifest.works[0].completedVersion).toBe(old.completedVersion);
  await expect(project.updateWritingPlan(finish)).rejects.toThrow('已更新');
  const restore = {
    ...finish,
    action: 'restore-note' as const,
    expectedPlan: done.manuscriptStats.planVersion!,
  };
  const back = await project.updateWritingPlan(restore);
  expect(back.manifest.works[0]).toEqual(old);
  expect(back.manuscriptStats.phase).toBe('revision');
  const cleared = await project.updateWritingPlan(finish);
  await project.updateWritingPlan({
    ...plan,
    expectedPlan: cleared.manuscriptStats.planVersion!,
    nextNote: '新便签',
    status: 'revision',
  });
  await expect(project.updateWritingPlan(restore)).rejects.toThrow('已更新');
  expect((await project.state()).manifest.works[0].nextNote).toBe('新便签');
});
