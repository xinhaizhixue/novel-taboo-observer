import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ProjectService } from '../electron/main/project';
import { ContextAssembler } from '../electron/main/context';
import { taskPrompt } from '../electron/main/agents/prompts';
import { hashText } from '../electron/main/utils';
import type { ContextRequest, CreativeTask, ObserverComment } from '../src/shared/types';

let root: string, project: ProjectService, assembler: ContextAssembler, seed: CreativeTask;
const early = 'manuscript/第一章.md',
  later = 'manuscript/第二章.md';
const text = '# 第一章\n\n云里响起三声钟。';
const request: ContextRequest = {
  task: '写下去，暂时别揭开第二章的秘密',
  filePath: early,
  content: text,
  role: 'writer',
  mode: 'continue',
  writePaths: [early],
};
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'novel-scene-'));
  project = new ProjectService('test-scene-guidance');
  const state = await project.create({ root, title: '隔离资料夹具', kind: 'novel' });
  seed = state.tasks[0];
  await project.writeFile(early, text);
  await project.writeFile(later, '# 第二章\n\n云下埋着一本金册。');
  assembler = new ContextAssembler(project);
});
afterEach(async () => rm(root, { recursive: true, force: true }));
async function task(id: string, title: string, paths: string[], extra: Partial<CreativeTask> = {}) {
  await project.eventStore.append(
    'task.upsert',
    {
      ...seed,
      id,
      starter: false,
      level: 'chapter',
      title,
      known: [title + '的依据'],
      status: 'now',
      links: paths,
      writePaths: paths,
      ...extra,
    } as never,
    'author'
  );
}
async function prompt(input: ContextRequest = request) {
  const contextPack = await assembler.build(input);
  return taskPrompt({
    role: 'writer',
    adapterId: 'codex',
    mode: input.mode,
    objective: input.task,
    scope: [early],
    writePaths: [early],
    completionCriteria: [],
    contextPack,
  });
}
it('无额外资料的空白作品不把系统初始化和空列表冒充一份素材', async () => {
  const ctx = await assembler.build(request);
  expect(ctx.items.filter((item) => item.included).map((item) => item.kind)).toEqual(['current-buffer']);
  expect(ctx.characters).toBe(text.length);
  expect(await prompt()).not.toContain('自由创作');
});
it('续写早章时不让后章任务、跨章计划和阻塞摘要绕开后文限制', async () => {
  await task('next-1', '城主藏着假印', [later]);
  await task('next-2', '之后用水浸开册页', [early], { readPaths: [later] });
  await task('next-3', '雨夜揭开密室', [later], { status: 'blocked' });
  await task('relevant', '志愿者等钟声落下', [early]);
  const s = await prompt();
  expect(s).not.toMatch(/金册|假印|浸开册页|揭开密室/);
  expect(s).toContain('等钟声落下');
  const withRead = await prompt({ ...request, readPaths: [later] });
  expect(withRead).toContain('金册');
  expect(withRead).not.toContain('假印');
});
it('作者确认的目标即使和系统默认同名也必须保留，明确的描述可见', async () => {
  await project.eventStore.append(
    'goal.upsert',
    {
      id: 'named',
      title: '自由创作',
      description: '山谷里不出现钟楼',
      level: 'work',
      authority: 'author-pinned',
      status: 'active',
      updatedAt: '2026',
    } as never,
    'author'
  );
  expect(await prompt()).toContain('山谷里不出现钟楼');
});
async function comment(id: string, status: ObserverComment['status'], body: string) {
  const quote = '三声钟';
  const start = text.indexOf(quote),
    when = '2026-12-01T00:00:00Z';
  const row: ObserverComment = {
    id,
    status,
    issueType: '语义',
    severity: 'suggestion',
    summary: '建议' + id,
    evidence: '听见三声钟',
    suggestedAction: '改成' + id,
    reviewCount: 0,
    createdAt: when,
    updatedAt: when,
    anchor: {
      filePath: early,
      start,
      end: start + quote.length,
      prefix: text.slice(0, start),
      suffix: '。',
      quote,
      snapshotHash: hashText(text),
      snapshotId: 'test',
    },
    messages:
      status === 'open'
        ? []
        : [{ source: 'author', id: 'decision-' + id, body, hasReason: true, createdAt: when }],
  };
  await project.eventStore.append('comment.created', row as never, 'author');
}
it('尚未采纳的意见和暂缓事项不劫持接写，作者明确保留的原句仍可传达', async () => {
  await comment('加一声鼓', 'open', '');
  await comment('加一只猫', 'deferred', '猫的颜色等下次再想');
  await comment('写出庙名', 'intentional', '想留下回声的方向');
  const s = await prompt();
  expect(s).not.toMatch(/一声鼓|一只猫|猫的颜色/);
  expect(s).toContain('回声的方向');
});

import { EventChanges } from '../electron/main/events';
import { recordGoal, recordProposal } from '../electron/main/decisions';
import { prepareAuthorMaterials } from '../electron/main/agents/author-materials';
import { previewMaterial } from '../src/shared/context-preview';
import { goalsAt } from '../src/shared/creative-goals';
import type { WorkbenchApi } from '../src/shared/types';

async function setGoal(input: Parameters<WorkbenchApi['updateGoal']>[0]) {
  const changes = new EventChanges();
  const goal = recordGoal(changes, await project.state(), input);
  await changes.commit(project.eventStore);
  return goal;
}
it('卷、章和书分别保存，前文与手选参考的目标不跟进来。改名后章节目标仍跟着原件', async () => {
  const a = 'manuscript/春/一.md',
    b = 'manuscript/春/二.md',
    c = 'manuscript/冬/一.md';
  await project.moveFile(early, a, hashText(text));
  await project.writeFile(b, '春潮。');
  await setGoal({ level: 'work', title: '寻找渡口' });
  await setGoal({ level: 'volume', filePath: 'manuscript/春', title: '春汛落下' });
  await setGoal({ level: 'chapter', filePath: a, title: '先到桥上' });
  await setGoal({ level: 'chapter', filePath: b, title: '次日才得知' });
  async function material(name: string, ref?: string) {
    const ctx = await assembler.build({
      ...request,
      filePath: name,
      content: (await project.readFile(name)).content,
      writePaths: [name],
      readPaths: ref ? [ref] : [],
    });
    return previewMaterial(ctx.items.find((item) => item.included && item.kind === 'workbench-state')!);
  }
  const head = await material(a, b);
  expect(head).toContain('寻找渡口');
  expect(head).toContain('春汛落下');
  expect(head).toContain('春 · 一 · 先到桥上');
  expect(head).not.toContain('次日才得知');
  const tail = await material(b);
  expect(tail).toContain('次日才得知');
  expect(tail).not.toContain('先到桥上');
  await project.moveFile(a, c, hashText(text));
  await project.writeFile(a, '名字被重新使用。');
  expect(await material(c)).toContain('冬 · 一 · 先到桥上');
  expect(await material(c)).not.toContain('春汛落下');
  expect(await material(a)).not.toContain('先到桥上');
});
it('相同毫秒内再次修改也有新版本，旧表单和已移动章节不能覆盖或重建目标', async () => {
  const first = await setGoal({ level: 'chapter', filePath: early, title: '开门' });
  const original = {
    id: first.id,
    level: 'chapter' as const,
    filePath: early,
    expectedUpdatedAt: first.updatedAt,
  };
  const next = await setGoal({ ...original, title: '开窗' });
  expect(next.updatedAt > first.updatedAt).toBe(true);
  await expect(setGoal({ ...original, title: '关门' })).rejects.toThrow('变化');
  await expect(
    setGoal({ level: 'chapter', filePath: early, title: '旧稿新目标', expectedUpdatedAt: '' })
  ).rejects.toThrow('变化');
  await project.moveFile(early, 'manuscript/移走.md', hashText(text));
  await project.writeFile(early, '占用原名');
  await expect(setGoal({ ...original, expectedUpdatedAt: next.updatedAt, title: '换掉' })).rejects.toThrow(
    '变化'
  );
  expect(goalsAt((await project.state()).goals, 'manuscript/移走.md').chapter?.title).toBe('开窗');
});
it('旧版剧情决定只按当时明确可写的章节找回目标，不能拿后续重试地址或相关链接代替', async () => {
  for (const [id, paths] of [
    ['bound', [later]],
    ['unbound', []],
  ] as const) {
    await project.eventStore.append(
      'goal.upsert',
      {
        id,
        title: '旧目标' + id,
        description: '旧方案',
        level: 'chapter',
        status: 'active',
        authority: 'author-pinned',
        updatedAt: '2026',
      } as never,
      'author'
    );
    await task('t-' + id, '另一个任务', [early], { status: 'completed', writePaths: [...paths] });
    await project.eventStore.append('decision.recorded', { goalId: id, taskId: 't-' + id }, 'author');
    await task('t-' + id, '换章重试', [early], { status: 'completed' });
  }
  const state = await project.state();
  expect(goalsAt(state.goals, early).chapter).toBeUndefined();
  expect(goalsAt(state.goals, later).chapter?.id).toBe('bound');
  expect(await prompt()).not.toContain('旧目标');
  expect(state.goals.filter((row) => row.title.startsWith('旧目标'))).toHaveLength(2);
});
it('确认剧情时绑定实际目标，明确稍后选章不借当前章节。两条路线都能回看', async () => {
  for (const file of [later, '']) {
    const proposalId = file ? 'bound' : 'later';
    const route = {
      id: 'route',
      title: file ? '保管员的证词' : '床下的旧账',
      pitch: '待选择',
      effect: '条件',
      causalChain: ['落雨'],
      tradeoffs: [],
      risks: [],
      followUpImpact: '',
      requiredSetup: [],
      firstChapterGoal: '选择上路',
    };
    await project.eventStore.append(
      'proposal.created',
      {
        id: proposalId,
        kind: 'routes',
        status: 'pending',
        title: '一段',
        diagnosis: '',
        highImpactQuestions: [],
        recommendedGoal: '',
        routes: [route],
        sourceTaskId: 'draft',
        createdAt: '1',
        updatedAt: '2',
      } as never,
      'navigator'
    );
    const state = await project.state();
    const changes = new EventChanges();
    const proposal = recordProposal(changes, state, {
      proposalId,
      decision: 'confirm',
      routeId: route.id,
      chapterPath: file,
    });
    await changes.commit(project.eventStore);
    const created = (await project.state()).tasks.find((row) => row.id === proposal.resultTaskId);
    expect(created?.writePaths).toEqual(file ? [later] : []);
    expect(created?.links).toEqual(file ? [later] : []);
  }
  expect(await prompt()).not.toMatch(/保管员的证词|床下的旧账/);
  const second = await project.readFile(later);
  const s = await prompt({ ...request, filePath: later, writePaths: [later], content: second.content });
  expect(s).toContain('保管员的证词');
  expect(s).not.toContain('床下的旧账');
});
it('写作中调整其他章目标不打断，改动实际用到的书级目标即使当前有章目标也拦下', async () => {
  const book = await setGoal({ level: 'work', title: '慢慢找到钥匙' });
  await setGoal({ level: 'chapter', filePath: early, title: '先走近门' });
  const { checkMaterials } = await prepareAuthorMaterials(project, request);
  await setGoal({ level: 'chapter', filePath: later, title: '先离开门' });
  await expect(checkMaterials!()).resolves.toBeUndefined();
  await setGoal({ id: book.id, expectedUpdatedAt: book.updatedAt, title: '不要找到钥匙' });
  await expect(checkMaterials!()).rejects.toThrow('变化');
});

it('预览时没有任何目标，等待交稿期间新增本章要求也会拦截，不能暗中向旧预览追加', async () => {
  const preview = { ...(await assembler.build(request)), previewed: true };
  expect(preview.items.some((row) => row.kind === 'workbench-state')).toBe(false);
  const { checkMaterials } = await prepareAuthorMaterials(project, request, preview);
  await setGoal({ level: 'chapter', filePath: later, title: '次日才看见钟楼' });
  await expect(checkMaterials!()).resolves.toBeUndefined();
  await setGoal({ level: 'chapter', filePath: early, title: '保留三声但不写钟楼' });
  await expect(checkMaterials!()).rejects.toThrow('变化');
  const unchanged = await assembler.build(request, preview);
  expect(unchanged.items.filter((row) => row.included).some((row) => row.content.includes('保留三声'))).toBe(
    false
  );
});

it('明确不参考工作台目标时，作者改目标不打断当前写作', async () => {
  const goal = await setGoal({ level: 'chapter', filePath: early, title: '山顶的钟' });
  const preview = { ...(await assembler.build(request)), previewed: true };
  Object.assign(preview.items.find((row) => row.kind === 'workbench-state')!, {
    manual: true,
    included: false,
  });
  const { pack, checkMaterials } = await prepareAuthorMaterials(project, request, preview);
  expect(pack.items.some((row) => row.included && row.content.includes('山顶的钟'))).toBe(false);
  await setGoal({ id: goal.id, title: '山下的钟' });
  await expect(checkMaterials!()).resolves.toBeUndefined();
});

it('连写的每一章都能有独立目标，不把首章要求当作全书意图', async () => {
  await setGoal({ level: 'work', title: '回到山上' });
  await setGoal({ level: 'chapter', filePath: early, title: '不能说破' });
  const goal = await setGoal({ level: 'chapter', filePath: later, title: '此时才发现' });
  const { pack, checkMaterials } = await prepareAuthorMaterials(project, {
    ...request,
    writePaths: [early, later],
  });
  const info = pack.items.find((row) => row.included && row.kind === 'workbench-state')!;
  expect(previewMaterial(info)).toContain('第二章 · 此时才发现');
  expect(previewMaterial(info)).toContain('第一章 · 不能说破');
  expect(JSON.parse(info.content).currentGoal.title).toBe('回到山上');
  await setGoal({ id: goal.id, title: '改到次日发现' });
  await expect(checkMaterials!()).rejects.toThrow('变化');
});

it('暂停本章目标后恢复到大方向，过期的恢复操作不能替换新目标', async () => {
  await setGoal({ level: 'work', title: '回到山上' });
  const first = await setGoal({ level: 'chapter', filePath: early, title: '去取钟' });
  const paused = await setGoal({ id: first.id, expectedUpdatedAt: first.updatedAt, status: 'paused' });
  expect(await prompt()).not.toContain('去取钟');
  expect(await prompt()).toContain('回到山上');
  await setGoal({ level: 'chapter', filePath: early, title: '沉默' });
  await expect(
    setGoal({ id: paused.id, expectedUpdatedAt: paused.updatedAt, status: 'active' })
  ).rejects.toThrow('变化');
  expect(await prompt()).toContain('沉默');
});

it('本机时间回拨时按上一个版本递增，不会让刚提交的表单再次有效', async () => {
  const state = await project.state();
  const goal = { ...state.goals[0], updatedAt: '2099-01-01T00:00:00.000Z' };
  const updated = recordGoal(
    new EventChanges(),
    { ...state, goals: [goal] },
    {
      id: goal.id,
      title: '改动',
      expectedUpdatedAt: goal.updatedAt,
    }
  );
  expect(updated.updatedAt).toBe('2099-01-01T00:00:00.001Z');
});

it('联合精读只携带实际要读的章节目标，参考章不会获得同等待遇', async () => {
  const third = 'manuscript/三.md';
  await project.writeFile(third, '只做参考。');
  for (const [filePath, title] of [
    [early, '先避开晨钟'],
    [later, '发现旧账本'],
    [third, '迟到的转折'],
  ])
    await setGoal({ level: 'chapter', filePath, title });
  const { pack } = await prepareAuthorMaterials(
    project,
    { ...request, role: 'observer', mode: undefined, writePaths: [], readPaths: [third] },
    undefined,
    { chapters: [early, later] }
  );
  const material = pack.items.find((row) => row.included && row.kind === 'workbench-state')!;
  expect(previewMaterial(material)).toContain('先避开晨钟');
  expect(previewMaterial(material)).toContain('发现旧账本');
  expect(previewMaterial(material)).not.toContain('迟到的转折');
  expect(JSON.parse(material.content).currentGoal).toBeUndefined();
});

it('资料装不下时保住简短的本章约定和完整事实，太长的目标单独提示', async () => {
  const goal = await setGoal({ level: 'chapter', filePath: early, title: '保留停顿，不交代钟声来源' });
  for (let n = 0; n < 8; n++)
    await project.eventStore.append('fact.upsert', {
      id: 'rule' + n,
      category: 'decision',
      subject: '钟声',
      status: 'author-confirmed',
      statement: '约定' + n + '。' + '远山'.repeat(190) + '收尾。',
      evidence: [],
    });
  const pack = () => assembler.build({ ...request, content: text + '风'.repeat(3100), budget: 4000 });
  const first = await pack();
  const info = first.items.find((row) => row.included && row.kind === 'workbench-state')!;
  expect(previewMaterial(info)).toContain(goal.title);
  expect(info.truncated).toBe(true);
  expect(JSON.parse(info.content).relevantFacts.length).toBeGreaterThan(0);
  expect(JSON.parse(info.content).relevantFacts[0].statement).toMatch(/收尾。$/);
  expect(first.characters).toBeLessThanOrEqual(4000);
  await setGoal({ id: goal.id, description: '非常长的约定'.repeat(250) });
  const second = await pack();
  expect(second.gaps.join('')).toContain('目标未能完整带入');
  const sent = second.items
    .filter((row) => row.included)
    .map((row) => row.content)
    .join('');
  expect(sent).not.toContain('非常长的约定');
  expect(sent).toContain('收尾。');
});

it('先处理手头的事，再按优先级显示接下来三件事，纯定位链接不直接写入写作要求', async () => {
  await task('link', '作者私下备忘', [early], { writePaths: undefined, status: 'now', priority: 'low' });
  await task('normal', '普通', [early], { status: 'next', priority: 'normal' });
  await task('not-now', '以后再想', [early], { status: 'next', priority: 'low' });
  await task('high', '尽早找船', [early], { status: 'next', priority: 'high' });
  await task('critical', '今晚必须动身', [early], { status: 'next', priority: 'critical' });
  const state = await project.state();
  expect(state.continueCard.next.map((row) => row.id)).toEqual(['link', 'critical', 'high']);
  const sent = await prompt();
  expect(sent).toContain('今晚必须动身');
  expect(sent).not.toContain('作者私下备忘');
  expect(sent).not.toContain('以后再想');
});
