import { expect, it } from 'vitest';
import { readabilityRewriteTask } from '../src/lib/readability-task';
import { followupPlan } from '../src/lib/agent-followup';
import { checkIntent } from '../electron/main/agents/intent';
import { checkAuthorRevision } from '../src/shared/author-revision';
import type { AgentRunRequest, AgentTaskRecord, ProjectState, ReviewReport } from '../src/shared/types';

const report: ReviewReport = {
  id: 'review-current',
  taskId: 'observer',
  scope: 'sequence',
  status: 'clear',
  primaryFile: 'manuscript/第二章.md',
  createdAt: 'now',
  summary: '模型未发现问题',
  sources: [
    { filePath: 'manuscript/第一章.md', hash: 'a' },
    { filePath: 'manuscript/第二章.md', hash: 'b' },
    { filePath: 'canon/说明.md', hash: 'c', referenceOnly: true },
  ],
  omittedPaths: [],
  gaps: [],
  assessments: [],
  commentIds: [],
  unanchored: [],
};

it('作者明确选择两个章节重写时覆盖报告的主读正文，保留作者验收门槛', () => {
  const task = readabilityRewriteTask(
    report,
    '人物位置与场景转接读不清',
    ['manuscript/第一章.md', 'manuscript/第二章.md'],
    'rewrite'
  );
  expect(task).toMatchObject({
    status: 'now',
    kind: 'revision',
    assignee: 'writer',
    requiresAuthorReadability: true,
    links: ['manuscript/第一章.md', 'manuscript/第二章.md'],
  });
  expect(task.description).toContain('人物位置与场景转接读不清');
  expect(task.completionCriteria?.at(-1)).toContain('作者亲自顺读确认');
  expect(() => readabilityRewriteTask({ ...report, sources: [] }, '读不懂')).toThrow('没有可修订的正文范围');
});

const state = () =>
  ({
    manifest: { activeWorkId: 'one' },
    files: report.sources.map((item) => ({ path: item.filePath, hash: item.hash })),
    reviews: [report],
    agentTasks: [],
    comments: [],
    tasks: [],
  } as unknown as ProjectState);
const revise = {
  authorReviewId: report.id,
  role: 'writer',
  mode: 'revise',
  objective: '只改一句',
  scope: [report.primaryFile],
  writePaths: [report.primaryFile],
} as AgentRunRequest;
it('未选章节时只退回主章做指定修改，明确的空选择和只读参考均不能扩大范围', () => {
  const task = readabilityRewriteTask(report, ' 只改一句 ');
  expect(task).toMatchObject({
    mode: 'revise',
    description: '只改一句',
    writePaths: [report.primaryFile],
    authorReviewId: report.id,
  });
  for (const chosen of [[], ['canon/说明.md'], ['不在报告内'], [report.primaryFile, report.primaryFile]])
    expect(() => readabilityRewriteTask(report, '检查', chosen)).toThrow('主读');
  expect(() => readabilityRewriteTask(report, '   ')).toThrow('想改');
  expect(() => readabilityRewriteTask({ ...report, stale: true }, '检查')).toThrow('当前稿');
});
it('主进程核对报告、正文版本、目标范围，不接受拿只读引用来退改或把退改变为续写', () => {
  const book = state();
  expect(() => checkIntent(book, revise, [report.primaryFile])).not.toThrow();
  for (const files of [
    [],
    ['canon/说明.md'],
    ['manuscript/第三章.md'],
    [report.primaryFile, report.primaryFile],
  ])
    expect(() => checkIntent(book, revise, files)).toThrow('主读');
  for (const req of [
    { role: 'editor' as const },
    { mode: 'continue' as const },
    { commentIds: ['unrelated'] },
    { authorReviewId: 'no-report' },
  ])
    expect(() => checkIntent(book, { ...revise, ...req }, [report.primaryFile])).toThrow('审阅报告');
  book.files[1].hash = 'new';
  expect(() => checkIntent(book, revise, [report.primaryFile])).toThrow('有变化');
  book.files[1].hash = 'b';
  book.reviews?.push({ ...report, id: 'new', createdAt: 'zzz' });
  expect(() => checkAuthorRevision(book, revise, [report.primaryFile])).toThrow('审阅结果');
});
it('退改重试受原报告约束，不能通过续接绕过失效，交稿后新意图独立', () => {
  const book = state();
  const run = {
    ...revise,
    startHashes: { [report.primaryFile]: 'b' },
    workId: 'one',
    id: 'run',
    adapterId: 'codex',
    state: 'failed',
  } as unknown as AgentTaskRecord;
  book.agentTasks.push(run);
  expect(followupPlan(book, run, true).preset.authorReviewId).toBe(report.id);
  expect(() =>
    checkIntent(book, { ...revise, parentRunId: run.id, authorReviewId: undefined }, [report.primaryFile])
  ).toThrow('原报告');
  book.reviews = [{ ...report, stale: true }];
  expect(() => followupPlan(book, run, true)).toThrow('审阅报告');
  expect(followupPlan(book, { ...run, state: 'completed' }, false).preset.authorReviewId).toBeUndefined();
});
