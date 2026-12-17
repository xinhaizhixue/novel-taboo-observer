import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProjectService } from '../electron/main/project.js';
import { AgentHub } from '../electron/main/agents/hub.js';
import { readFindings } from '../electron/main/agents/reading.js';
import { ContextAssembler } from '../electron/main/context.js';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter.js';
import { decideStory } from '../electron/main/story.js';
import { storyNotes } from '../src/shared/story.js';
import type { AgentRunRequest, StoryDraft } from '../src/shared/types.js';

const file = 'manuscript/work-1/第一章.md',
  next = 'manuscript/work-1/第二章.md';
const a = '甲方收回样品。',
  b = '乙方未见编号。';
const body = '# 第一章\n\n' + a + '\n\n重复。重复。';
let base: string, project: ProjectService, hub: AgentHub, call: AdapterRunOptions[], answer: unknown;
const check: AgentRunRequest = {
  adapterId: 'codex',
  role: 'canon-keeper',
  objective: '样品与知情范围',
  scope: [file],
  readPaths: [file, next],
  writePaths: [],
  completionCriteria: [],
};
const fact = {
  category: 'knowledge',
  subject: '样品',
  when: '会前',
  observation: '甲方收回样品，乙方未见编号。',
  basis: 'explicit',
  preserve: '',
  advice: '',
  sources: [
    { filePath: file, quote: a },
    { filePath: next, quote: b },
  ],
};
const response = (...items: unknown[]) => ({ summary: '测试意见', items, limits: [] });

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'reading-contract-'));
  project = new ProjectService('reading');
  await project.create({ root: path.join(base, 'novel'), kind: 'series', title: '测试隐私字段' });
  await project.writeFile(file, body);
  await project.writeFile(next, '# 第二章\n\n' + b, undefined, true);
  call = [];
  answer = response(fact);
  const adapter: AgentAdapter = {
    id: 'codex',
    info: async () => ({
      id: 'codex',
      name: '模拟结构输出',
      command: 'unit',
      available: true,
      capabilities: {} as never,
    }),
    run: (options) => {
      call.push(options);
      return {
        process: {} as never,
        completed: Promise.resolve({ exitCode: 0, finalMessage: JSON.stringify(answer), raw: [] }),
      };
    },
  };
  hub = new AgentHub(path.join(base, 'data'), project, [adapter]);
});

afterEach(async () => {
  await hub.cancelAll();
  await rm(base, { recursive: true, force: true });
});

async function execute(request = check) {
  const result = await hub.runTask(request);
  await hub.waitForTask(result.id);
  return (await project.state()).agentTasks.find((row) => row.id === result.id)!;
}

it('旧稿核对只发送只读任务，明示、推断和冲突不会混入正文事实，确认后保留所有来源', async () => {
  answer = response(
    fact,
    { ...fact, observation: '仅可能', basis: 'inference' },
    { ...fact, basis: 'conflict', observation: '疑点' },
    { ...fact, basis: 'unknown', observation: '无从判断' },
    { ...fact, basis: 'conflict', sources: fact.sources.slice(0, 1) },
    { ...fact, sources: [{ filePath: next, quote: a }] },
    fact
  );
  const record = await execute();
  expect(call[0].readOnly).toBe(true);
  expect(call[0].isolateTools).toBe(true);
  expect(call[0].prompt).toContain('不能把角色的误解');
  expect(call[0].reasoningEffort).toBe('medium');
  expect(call[0].prompt).toContain('对照上下文');
  expect(call[0].prompt).toContain('称谓和暗示不能单独证实');
  expect(call[0].prompt).toContain(b);
  const schema = JSON.parse(await readFile(call[0].schemaPath!, 'utf8'));
  expect(schema.properties.items.items.properties.basis.enum).toEqual([
    'explicit',
    'inference',
    'conflict',
    'unknown',
  ]);
  expect(record).toMatchObject({
    state: 'completed',
    changedFiles: [],
    writePaths: [],
    finalMessage: '测试意见',
  });
  expect(record.findings?.map((x) => x.basis)).toEqual(['explicit', 'inference', 'conflict', 'unknown']);
  expect(record.readingLimits?.join('')).toContain('3 项');
  const state = await project.state();
  const notes = storyNotes(state);
  expect(notes).toHaveLength(1);
  expect(state.facts).toEqual([]);
  const note = notes[0];
  const draft: StoryDraft = {
    category: 'knowledge',
    subject: note.subject!,
    statement: note.observation,
    when: note.when,
    note: note.id,
    sourceHash: note.hash,
    quote: note.quote,
    filePath: note.path,
  };
  const scope = { projectRoot: project.activeRoot, workId: state.manifest.activeWorkId };
  await expect(
    decideStory(project, { ...scope, action: 'add', draft }, (path) => {
      if (path === next) throw Error('未保存');
    })
  ).rejects.toThrow('未保存');
  await decideStory(project, { ...scope, action: 'add', draft });
  const stored = await project.state();
  expect(stored.facts).toMatchObject([
    {
      evidence: [
        { filePath: file, quote: a },
        { filePath: next, quote: b },
      ],
      // The evidence is verbatim. The interpretation belongs to the author who confirmed it.
      status: 'author-confirmed',
    },
  ]);
  expect(storyNotes(stored)).toEqual([]);
  await project.writeFile(next, '修改后一章。');
  expect((await project.state()).facts[0].needsCheck).toBe(true);
  expect((await project.readFile(file)).content).toBe(body);
});

it('拒绝重复、未看到、不同章、不同版本的证据，不能把空回答当作没有问题', async () => {
  const pack = await new ContextAssembler(project).build({
    role: check.role,
    task: check.objective,
    filePath: file,
    content: body,
    readPaths: [next],
  });
  const input = { ...check, contextPack: pack };
  await expect(
    readFindings(project, input, response({ ...fact, sources: [{ filePath: file, quote: '重复。' }] }))
  ).rejects.toThrow('没有一处');
  const prior = pack.items.find((item) => item.source === next)!;
  prior.included = false;
  await expect(readFindings(project, input, answer)).rejects.toThrow('没有一处');
  prior.included = true;
  const original = prior.content;
  prior.content = '露出的节选';
  await expect(readFindings(project, input, answer)).rejects.toThrow('没有一处');
  prior.content = original;
  await project.writeFile(next, '作者已另写。');
  await expect(readFindings(project, input, answer)).rejects.toThrow('原稿已变化');
  await expect(readFindings(project, input, response())).rejects.toThrow('没有收到');
  await expect(
    readFindings(project, input, { summary: '不够', limits: ['资料有限'], items: [] })
  ).resolves.toMatchObject({ findings: [], readingLimits: ['资料有限'] });
});

it.each([
  ['style-coach', 'voice'],
  ['editor', 'structure'],
] as const)('%s 要求明确要保留的效果，给出可定位的改稿建议', async (role, category) => {
  const proposal = {
    ...fact,
    category,
    basis: 'reading',
    preserve: '保留简短的口气',
    advice: '试着换一个词',
    sources: [fact.sources[0]],
  };
  const request = { ...check, role };
  answer = response({ ...proposal, preserve: '' });
  expect(await execute(request)).toMatchObject({ state: 'failed', changedFiles: [] });
  answer = response(proposal);
  const row = await execute(request);
  expect(row).toMatchObject({
    state: 'completed',
    findings: [{ ...proposal, sources: [{ filePath: file, quote: a, start: body.indexOf(a) }] }],
  });
  expect(storyNotes(await project.state())).toEqual([]);
});

it('缺正文、跨部分、未纳入指定的参考章时提前停止', async () => {
  await project.writeFile(next, '# 空章');
  await project.writeFile(file, '# 第一章');
  await expect(execute()).rejects.toThrow(/第一章.*没有正文.*没有调用模型/);
  await project.writeFile(file, body);
  await expect(execute()).rejects.toThrow(/第二章.*没有正文.*没有调用模型/);
  await expect(execute({ ...check, readPaths: [file, 'manuscript/work-1/第三章.md'] })).rejects.toThrow(
    /找不到.*第三章.*没有调用模型/
  );
  await expect(execute({ ...check, readPaths: ['manuscript/work-2/第一章.md'] })).rejects.toThrow('当前作品');
  await project.writeFile(next, '重复。'.repeat(15000));
  await expect(execute()).rejects.toThrow('指定的参考材料');
  expect(call).toHaveLength(0);
});

it('公开检索只发送独立问题，运行时双重拒绝书稿、旧轮和写入权限', async () => {
  const request: AgentRunRequest = {
    role: 'researcher',
    adapterId: 'codex',
    allowNetwork: true,
    scope: [],
    objective: '仅用于单元测试的公开问题',
    completionCriteria: ['私有条件'],
    priorRound: { objective: '上次作品', summary: '内部私稿' },
  };
  for (const extra of [
    { readPaths: [file] },
    { scope: [file] },
    { writePaths: ['research/资料.md'] },
    { parentRunId: 'stale' },
    { contextPack: {} as never },
  ])
    await expect(execute({ ...request, ...extra })).rejects.toThrow('独立问题');
  expect(call).toHaveLength(0);
  const record = await execute(request);
  expect(record).toMatchObject({ state: 'completed', writePaths: [], scope: [], allowNetwork: true });
  expect(call).toHaveLength(1);
  expect(call[0]).toMatchObject({ readOnly: true, isolateTools: true, networkAccess: true });
  expect(record.appliedSkills).toEqual(['独立公开检索']);
  expect(call[0].prompt).toContain('只查阅可公开读取的来源');
  expect(call[0].prompt).toContain(request.objective);
  for (const privateText of [file, a, b, '测试隐私字段', '私有条件', '内部私稿', '上次作品', '.novel/'])
    expect(call[0].prompt).not.toContain(privateText);
});

it('核对跨章旧线索逐一重查所有原句，新版不可漏掉后一章的证据', async () => {
  await execute();
  const before = storyNotes(await project.state())[0];
  await project.writeFile(next, '# 第二章\n\n编号变化\n' + b);
  const state = await project.state();
  expect(storyNotes(state)[0].current).toBe(false);
  const sources = before.sources!.map(({ filePath, quote, hash: originalHash }) => ({
    filePath,
    quote,
    originalHash,
    hash: state.files.find((f) => f.path === filePath)!.hash!,
  }));
  const draft: StoryDraft = {
    category: 'knowledge',
    subject: before.subject!,
    statement: before.observation,
    note: before.id,
    sourceHash: sources[0].hash,
    quote: before.quote,
    filePath: file,
    recheckedSources: sources,
  };
  const send = (rows: typeof sources) =>
    decideStory(project, {
      projectRoot: project.activeRoot,
      workId: state.manifest.activeWorkId,
      action: 'add',
      draft: { ...draft, recheckedSources: rows },
    });
  await expect(send(sources.slice(0, 1))).rejects.toThrow('所有出处');
  await expect(send([sources[0], sources[0]])).rejects.toThrow('出处');
  await expect(send([sources[0], { ...sources[1], hash: sources[1].originalHash }])).rejects.toThrow('改动');
  await send(sources);
  expect((await project.state()).facts[0]).toMatchObject({
    sourceNote: before.id,
    status: 'author-confirmed',
    evidence: sources.map(({ filePath, hash, quote }) => ({ filePath, hash, quote })),
  });
});

it('结构与文风不能引用作者隐藏批注作为可改动原句', async () => {
  await project.writeFile(file, body + '\n<!--内部批注-->\n');
  answer = response({
    ...fact,
    category: 'structure',
    basis: 'reading',
    preserve: '保留动作',
    advice: '删去这一句',
    sources: [{ filePath: file, quote: '内部批注' }],
  });
  expect(await execute({ ...check, role: 'editor' })).toMatchObject({ state: 'failed', changedFiles: [] });
});

it('旧续接入口不能越过排除项。预览后能接着问，重新加入须按新选择预览', async () => {
  const { previewFor } = await import('../electron/main/agents/invocation.js');
  const { DEFAULT_SETTINGS } = await import('../src/shared/constants.js');
  const { linkedExclusions } = await import('../src/shared/linked-materials');
  const { retryPreferences } = await import('../src/lib/agent-followup');
  const context = new ContextAssembler(project);
  const request = { ...check, readPaths: [next], task: check.objective, filePath: file, content: body };
  const initial = await context.build(request);
  const row = initial.items.find((row) => row.source === next)!;
  row.manual = true;
  row.included = false;
  answer = response({ ...fact, sources: [{ filePath: file, quote: a }], observation: a });
  const first = await execute({ ...request, contextPack: initial });
  expect(first.state).toBe('completed');
  expect(call[0].prompt).not.toContain(b);
  await expect(hub.sendMessage(first.id, '问第二遍')).rejects.toThrow('本轮材料');
  expect(call).toHaveLength(1);
  const state = await project.state();
  const again = {
    ...request,
    objective: '问第二遍',
    task: '问第二遍',
    parentRunId: first.id,
    workId: state.manifest.activeWorkId,
    projectId: state.manifest.projectId,
  };
  const prior = linkedExclusions(state, again);
  const pack = await context.build(again, retryPreferences(again, prior));
  pack.previewed = true;
  pack.plan = previewFor(pack, again, DEFAULT_SETTINGS, first);
  expect(pack.plan.previous).toBeUndefined();
  await expect(hub.runTask({ ...again, contextPack: pack, reasoningEffort: 'low' })).rejects.toThrow(
    '本轮材料'
  );
  expect(call).toHaveLength(1);
  const followup = await execute({ ...again, contextPack: pack });
  expect(followup.state).toBe('completed');
  expect(call[1].prompt).not.toContain(b);
  expect(followup.materialChoices).toContainEqual(expect.objectContaining({ source: next, included: false }));
  const reopened = { ...again, parentRunId: followup.id };
  pack.items.find((row) => row.source === next)!.included = true;
  const reselected = await context.build(reopened, pack);
  reselected.previewed = true;
  reselected.plan = previewFor(reselected, reopened, DEFAULT_SETTINGS, followup);
  await execute({ ...reopened, contextPack: reselected });
  expect(call[2].prompt).toContain(b);
});

it('单章追问仅带同一稿所选的上次摘要，旧入口不能扩到邻章。失败重试仍核对原摘要', async () => {
  const { previewFor } = await import('../electron/main/agents/invocation');
  const { DEFAULT_SETTINGS } = await import('../src/shared/constants');
  const { followupPlan } = await import('../src/lib/agent-followup');
  const context = new ContextAssembler(project);
  const options = {
    ...check,
    onlyChapter: true,
    reasoningEffort: 'low' as const,
    readPaths: [],
    task: '谁拿着样品',
    objective: '谁拿着样品',
    filePath: file,
    content: body,
  };
  const firstPack = await context.build(options);
  answer = {
    ...response({ ...fact, sources: [{ filePath: file, quote: a }], observation: a }),
    summary: '前一答仅查出甲方收回样品',
  };
  const first = await execute({ ...options, contextPack: firstPack });
  expect(first.state).toBe('completed');
  const preset = followupPlan(await project.state(), first, false).preset;
  expect(preset).toMatchObject({ chapterReplyId: first.id, onlyChapter: true, readingDepth: 'low' });
  await expect(hub.sendMessage(first.id, '旧入口继续')).rejects.toThrow(/只读本章|单章/);
  const nextQuestion = {
    ...options,
    parentRunId: first.id,
    chapterReplyId: first.id,
    objective: '哪个字写明的',
    task: '哪个字写明的',
  };
  const current = await context.build(nextQuestion);
  const plan = previewFor(current, nextQuestion, DEFAULT_SETTINGS, first);
  expect(plan.previous).toEqual({ objective: first.objective, summary: first.finalMessage });
  expect(
    previewFor(current, { ...nextQuestion, chapterReplyId: undefined }, DEFAULT_SETTINGS, first).previous
  ).toBeUndefined();
  expect(() =>
    previewFor(current, nextQuestion, DEFAULT_SETTINGS, { ...first, onlyChapter: undefined })
  ).toThrow();
  expect(() => previewFor(current, nextQuestion, DEFAULT_SETTINGS, { ...first, scope: [next] })).toThrow();
  expect(() => previewFor(current, nextQuestion, DEFAULT_SETTINGS, { ...first, workId: 'foreign' })).toThrow();
  expect(() =>
    previewFor(current, nextQuestion, DEFAULT_SETTINGS, { ...first, materialSummary: [] })
  ).toThrow();
  expect(() =>
    previewFor(current, nextQuestion, DEFAULT_SETTINGS, {
      ...first,
      materialSummary: first.materialSummary!.map((row) => ({ ...row, hash: 'old' })),
    })
  ).toThrow();
  await expect(hub.runTask({ ...nextQuestion, parentRunId: undefined, contextPack: current })).rejects.toThrow(
    /上轮|摘要/
  );
  await expect(hub.runTask({ ...nextQuestion, chapterReplyId: 'other', contextPack: current })).rejects.toThrow(
    /摘要|上轮/
  );
  await expect(
    hub.runTask({ ...nextQuestion, chapterReplyId: undefined, onlyChapter: undefined, contextPack: undefined })
  ).rejects.toThrow(/单章|本章/);
  expect(call).toHaveLength(1);
  const good = answer;
  answer = {};
  const failed = await execute({
    ...nextQuestion,
    contextPack: { ...current, plan, previewed: true },
    priorRound: { objective: '伪造', summary: b },
  });
  expect(failed.state).toBe('failed');
  expect(call[1].prompt).toContain(first.finalMessage);
  expect(call[1].prompt).not.toContain(b);
  expect(failed.chapterReplyId).toBe(first.id);
  expect(followupPlan(await project.state(), failed, true).preset.chapterReplyId).toBe(first.id);
  answer = good;
  const again = await execute({ ...nextQuestion, parentRunId: failed.id, contextPack: current });
  expect(again.state).toBe('completed');
  expect(call[2].prompt).toContain(first.finalMessage);
  expect(call[2].prompt).not.toContain(b);
  await project.writeFile(file, body + '变了', (await project.readFile(file)).hash);
  const newer = await context.build({ ...options, content: body + '变了' });
  await expect(
    hub.runTask({ ...nextQuestion, parentRunId: again.id, chapterReplyId: again.id, contextPack: newer })
  ).rejects.toThrow(/变化|换稿|原稿|已改/);
  expect(call).toHaveLength(3);
});
