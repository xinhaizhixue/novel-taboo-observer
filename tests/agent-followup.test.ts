import { it, expect } from 'vitest';
import { attemptIndex } from '../src/shared/attempts';
import { followupPlan, retryPreferences } from '../src/lib/agent-followup';
import type { AgentTaskRecord, ProjectState } from '../src/shared/types';

const path = 'manuscript/第二章.md';
const state = () =>
  ({
    manifest: { activeWorkId: 'work-1' },
    tasks: [{ id: 'task', latestRunId: 'retry' }],
    files: [{ path, hash: 'changed' }],
    comments: [
      {
        id: 'one',
        anchor: { filePath: path, quote: '新版本的原句' },
        summary: '现在的意见',
        messages: [{ id: 'forward', source: 'author', intent: 'workflow' }],
        version: 'current',
        status: 'accepted',
      },
    ],
  } as unknown as ProjectState);
const failed = {
  id: 'retry',
  workId: 'work-1',
  creativeTaskId: 'task',
  role: 'writer',
  adapterId: 'codex',
  state: 'failed',
  objective: '旧指令',
  scope: [path],
  mode: 'revise',
  writePaths: [path],
  startHashes: { [path]: 'original' },
  authorNotes: ['仅这次保留'],
  reviewAfter: { check: 'manual' },
  materialChoices: [{ kind: 'planning', source: 'planning/甲.md', included: false }],
  commentIds: ['one'],
  revisionNote: '原来的附加要求',
} as AgentTaskRecord;

it('全书推演中断后保留原问题和只读参考，重试不沿用旧模型会话或写入授权', () => {
  const ref = 'manuscript/第一章.md';
  const project=state();
  project.files=[...project.files,{...project.files[0],path:ref}];
  const {target,preset}=followupPlan(project,{
    ...failed, role:'architect', navigationScope:'work', primaryFile:path,
    objective:'推演全书方向。\n最初想试的场面。', writePaths:[], readPaths:[ref],
    sessionId:'old', mode:undefined, commentIds:undefined, startHashes:{},
    materialChoices:[], authorNotes:[], reviewAfter:undefined,
  },true);
  expect(target).toBe(path);
  expect(preset).toMatchObject({role:'architect',navigationScope:'work',
    objective:'推演全书方向。\n最初想试的场面。',readPaths:[ref],writePaths:[],
    creativeTaskId:'task',parentRunId:'retry'});
  expect(preset).not.toHaveProperty('sessionId');
});

it('同秒或时间逆序的重试以任务指定的尝试为准，历史和当前尝试不能同时重试', () => {
  const first = { ...failed, id: 'old', startedAt: '2026-02-02' };
  const last = { ...failed, startedAt: '2026-01-01' };
  const index = attemptIndex([last, first], state().tasks);
  expect(index.current(first)).toBe(false);
  expect(index.current(last)).toBe(true);
  expect(() => followupPlan(state(), first, true)).toThrow('最新');
});

it('同一任务的重试恢复交付选择和排除，按当前原句及作者最新操作版本重组修订', () => {
  const { target, preset } = followupPlan(state(), failed, true);
  expect(target).toBe(path);
  expect(preset).toMatchObject({
    creativeTaskId: 'task',
    parentRunId: 'retry',
    mode: 'revise',
    checkAfter: 'manual',
    originalAdapter: 'codex',
    objective: '原来的附加要求',
    commentVersions: { one: 'forward' },
    retrySelection: { changed: true },
  });
  expect(preset.revisionBasis).toContain('新版本的原句');
  expect(preset.revisionBasis).not.toContain('旧指令');
  const previous = retryPreferences(
    { projectId: 'a', workId: 'work-1', filePath: path, role: 'writer', mode: 'revise', task: '本次' },
    preset.retrySelection
  );
  expect(previous?.items).toMatchObject([
    { source: 'planning/甲.md', manual: true, included: false, content: '' },
    { kind: 'author-note', included: true, content: '仅这次保留' },
  ]);
  expect(JSON.stringify(previous)).not.toMatch(/原句|旧指令/);
  expect(followupPlan(state(), { ...failed, state: 'completed' }, false).preset.retrySelection).toBeUndefined();
});

it.each(['rejected', 'intentional', 'deferred', 'resolved'] as const)(
  '已处理的意见不跟随旧任务进入修订 %s',
  (status) => {
    const project = state();
    project.comments[0].status = status;
    expect(() => followupPlan(project, failed, true)).toThrow('原意见');
  }
);
it('不允许把过期选段回退到整章，也不允许静默切换分部', () => {
  expect(() =>
    followupPlan(
      state(),
      { ...failed, passage: { filePath: path, hash: 'original', start: 1, end: 2, quote: '样' } },
      true
    )
  ).toThrow('重新选段');
  expect(() => followupPlan(state(), { ...failed, workId: 'work-2' }, true)).toThrow('原作品');
});
it('公开检索重试只预填问题，剥离材料与写入授权', () => {
  const { preset, target } = followupPlan(state(), { ...failed, role: 'researcher', allowNetwork: true }, true);
  expect(target).toBeUndefined();
  expect(preset).toEqual({
    role: 'researcher',
    originalAdapter: 'codex',
    objective: '',
    publicLookup: { id: 'retry', question: '旧指令' },
  });
});

it('只有单条故事记录排除也要求重试前重新确认，不继承到新任务', () => {
  const run = {
    ...failed,
    materialChoices: [],
    authorNotes: [],
    omittedFactIds: ['one-story-id'],
    startHashes: { [path]: 'changed' },
    materialSummary: [],
  };
  const preset = followupPlan(state(), run, true).preset;
  expect(preset.retrySelection).toMatchObject({ omittedFactIds: ['one-story-id'], changed: false });
  const preferences = retryPreferences(
    { role: 'writer', task: '继续', filePath: path, projectId: 'a', workId: 'work-1' },
    preset.retrySelection
  );
  expect(preferences?.omittedFactIds).toEqual(['one-story-id']);
  expect(preferences?.items).toEqual([]);
  expect(followupPlan(state(), { ...run, state: 'completed' }, false).preset.retrySelection).toBeUndefined();
});

it('重试只读咨询延续阅读深度。开启新咨询、重试写作都不沿用', () => {
  const old = {
    ...failed,
    role: 'canon-keeper' as const,
    reasoningEffort: 'low' as const,
    commentIds: undefined,
    mode: undefined,
    writePaths: [],
    reviewAfter: undefined,
  };
  expect(followupPlan(state(), old, true).preset.readingDepth).toBe('low');
  expect(followupPlan(state(), old, false).preset.readingDepth).toBeUndefined();
  expect(
    followupPlan(state(), { ...failed, reasoningEffort: 'high' }, true).preset.readingDepth
  ).toBeUndefined();
});

it('接着讨论、合并不同审阅来源、作者退回只带原来的排除。独立新任务不受影响', async () => {
  const { linkedExclusions } = await import('../src/shared/linked-materials');
  const project = state();
  const first = {
    ...failed,
    id: 'A',
    state: 'completed' as const,
    materialChoices: [
      { kind: 'canon', source: 'canon/一', included: true },
      { kind: 'planning', source: '计划', included: false, hash: 'old' },
    ],
    omittedFactIds: ['n1'],
  };
  project.agentTasks = [
    first,
    { ...first, id: 'B', omittedFactIds: ['n2'] },
    { ...first, id: 'skip', workId: 'other', omittedFactIds: ['secret'] },
  ];
  project.reviews = [
    { id: 'ra', commentIds: ['c1'], sourceWriterTaskId: 'A' },
    { id: 'rb', commentIds: ['c2'], sourceWriterTaskId: 'B' },
    { id: 'rc', commentIds: ['c3'], sourceWriterTaskId: 'skip' },
  ] as never;
  const res = linkedExclusions(project, { commentIds: ['c1', 'c2', 'c3'] });
  expect(res?.choices).toEqual([{ kind: 'planning', source: '计划', included: false }]);
  expect(res?.omittedFactIds).toEqual(['n1', 'n2']);
  expect(res?.notes).toEqual([]);
  expect(linkedExclusions(project, { authorReviewId: 'rb' })?.omittedFactIds).toEqual(['n2']);
  expect(linkedExclusions(project, { parentRunId: 'A' })?.omittedFactIds).toEqual(['n1']);
  expect(linkedExclusions(project, { parentRunId: 'skip' })).toBeUndefined();
  expect(linkedExclusions(project, {})).toBeUndefined();
});

it.each([false, true])(
  '原文件移动后重新选择，只带提问、限制和档位，不复用会话、摘要、范围和取舍（重试 %s）',
  (retry) => {
    const old: AgentTaskRecord = {
      ...failed,
      role: 'editor',
      state: retry ? 'failed' : 'completed',
      mode: undefined,
      reasoningEffort: 'low',
      onlyChapter: true,
      chapterReplyId: 'old',
      writePaths: [],
      readPaths: [],
      retiredScope: { scope: [path], removedInputs: [path] },
      commentIds: undefined,
      finalMessage: '原答复',
    };
    const { target, preset } = followupPlan(state(), old, retry);
    expect(target).toBeUndefined();
    expect(preset).toMatchObject({
      role: 'editor',
      objective: old.objective,
      onlyChapter: true,
      readingDepth: 'low',
      originalAdapter: 'codex',
      reselectScope: true,
      writePaths: [],
      readPaths: [],
    });
    for (const k of [
      'parentRunId',
      'chapterReplyId',
      'creativeTaskId',
      'retrySelection',
      'commentIds',
      'passage',
      'keepPassages',
    ] as const)
      expect(preset[k]).toBeUndefined();
    const writing = followupPlan(
      state(),
      { ...failed, retiredScope: { scope: [path], writePaths: [path] } },
      retry
    );
    expect(writing.target).toBeUndefined();
    expect(writing.preset).toMatchObject({
      reselectScope: true,
      writePaths: [],
      readPaths: [],
      checkAfter: 'manual',
    });
    expect(writing.preset.onlyChapter).toBeUndefined();
  }
);
