import { expect, it, vi } from 'vitest';
import { DeliveryReviews } from '../electron/main/delivery-review';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { deliveryReview } from '../src/shared/review-policy';
import type { AgentTaskRecord, ObserverRunRequest } from '../src/shared/types';
import { setTimeout as turn } from 'node:timers/promises';

const paths = ['一', '二', '三', '四', '五'].map((i) => 'manuscript/第' + i + '章.md');
const [a, b, c, d] = paths;
const files = paths.map((path) => ({
  path,
  category: 'manuscript',
  bodyCharacters: 30,
  size: 90,
  hash: 'v-' + path,
}));
const versions = Object.fromEntries(files.map((f) => [f.path, f.hash]));
const full = deliveryReview(DEFAULT_SETTINGS, 'full');
const record = (files: string[], id: string, extra: Partial<AgentTaskRecord> = {}) =>
  ({
    id,
    role: 'writer',
    state: 'completed',
    workId: 'one',
    mode: 'continue',
    startedAt: id,
    endedAt: id,
    changedFiles: files,
    reviewAfter: full,
    deliveryHashes: Object.fromEntries(files.map((f) => [f, versions[f]])),
    ...extra,
  } as AgentTaskRecord);
async function inspectDelivery(current: AgentTaskRecord, history: AgentTaskRecord[], defaults = DEFAULT_SETTINGS, dirty = '') {
  const seen: ObserverRunRequest[] = [];
  const eventStore = { append: vi.fn() };
  const project = {
    activeManifest: { activeWorkId: 'one' },
    eventStore,
    state: async () => ({ files, agentTasks: [current, ...history] }),
    hashFiles: async (paths: string[]) => Object.fromEntries(paths.map(p => [p, versions[p]])),
    readFile: async (path: string) => ({ path, content: '测试'.repeat(15), hash: versions[path] }),
  };
  const hub = {
    waitForReviews: async () => {},
    runObserver: async (input: ObserverRunRequest) => {
      seen.push(input);
      return { id: 'ok', state: 'completed' };
    },
    waitForTask: async () => {},
  };
  const queued = new DeliveryReviews(
    project as never,
    hub as never,
    { get: async () => defaults } as never,
    (path) => path === dirty,
    () => {}
  );
  queued.enqueue(current);
  for (let i = 0; queued.pending && i < 20; i++) await turn(1);
  expect(queued.pending).toBe(false);
  return { seen, eventStore };
}
async function deliver(current: AgentTaskRecord, history: AgentTaskRecord[], defaults = DEFAULT_SETTINGS) {
  const { seen, eventStore } = await inspectDelivery(current, history, defaults);
  expect(eventStore.append).not.toHaveBeenCalled();
  return seen.map((t) => t.reviewPaths);
}
const paired = (extra: Partial<AgentTaskRecord> = {}, path = a) => record([c], '3', {
  reviewAfter: { ...full, referenceHash: versions[path] },
  readPaths: [path], writePaths: [c],
  materialSummary: [{source: path, title: '选定正文', characters: 30, truncated: false, hash: versions[path]}],
  ...extra,
});
it('单章精读明确选了前文才跟着核对，只加一份只读正文，保留邻章和原次数', async () => {
  const { seen, eventStore } = await inspectDelivery(paired(), []);
  expect(eventStore.append).not.toHaveBeenCalled();
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({
    mode: 'manual', reviewScope: 'chapter', reviewPaths: [c], sourceWriterTaskId: '3',
    expectedHashes: { [c]: versions[c] }, earlierReference: a,
    referenceHashes: { [a]: versions[a], [b]: versions[b], [d]: versions[d] },
  });
  expect(Object.keys(seen[0].expectedHashes!)).toEqual([c]);
  expect((await inspectDelivery(paired({ reviewAfter: full }), [])).seen[0].earlierReference).toBeUndefined();
});
it('多份只读稿中第二遍只额外看点名的一份，即使它不在第一位', async () => {
  const [,,,,e]=paths;
  const task=record([e],'3',{
    readPaths:[a,b,c],writePaths:[e],
    materialSummary:[a,b,c].map(source=>({source,title:'前文',hash:versions[source],characters:30,truncated:false})),
    reviewAfter:{...full,referencePath:b,referenceHash:versions[b]},
  });
  const {seen,eventStore}=await inspectDelivery(task,[]);
  expect(eventStore.append).not.toHaveBeenCalled();
  expect(seen).toHaveLength(1);
  expect(seen[0].earlierReference).toBe(b);
  expect(seen[0].referenceHashes).toEqual({[b]:versions[b],[d]:versions[d]});
  expect(seen[0].reviewPaths).toEqual([e]);
});
it.each([
  ['只指定路径没有版本', paired({reviewAfter:{...full,referencePath:a}})],
  ['路径和版本错开', paired({readPaths:[a,b],reviewAfter:{...full,referencePath:b,referenceHash:versions[a]}})],
  ['点了未勾的一份', paired({readPaths:[b,d],reviewAfter:{...full,referencePath:a,referenceHash:versions[a]}})],
  ['一份参考的指定路径也要核对', paired({reviewAfter:{...full,referencePath:b,referenceHash:versions[a]}})],
  ['写手没拿到', paired({materialSummary: []})],
  ['只带了一部分', paired({materialSummary: [{...paired().materialSummary![0], truncated: true}]})],
  ['另选了别的版本', paired({reviewAfter: {...full, referenceHash: '旧版'}})],
  ['写手拿到旧版', paired({materialSummary: [{...paired().materialSummary![0], hash: '旧版'}]})],
  ['排除了该章', paired({materialChoices: [{source: a, kind: 'manuscript', included: false}] as never})],
  ['变成邻章', paired({}, b)],
  ['有未保存的内容', paired(), a],
  ['多份参考', paired({readPaths: [a,b]})],
  ['切换为试读', paired({reviewAfter: {...full, check: 'reader', referenceHash: versions[a]}})],
  ['连读轮次发生变化', paired(), '', [record([a],'1'), record([b],'2')]],
] as const)('前章对照失效时明确报告，不能默默退成普通审阅 · %s', async (_, task, dirty, prior) => {
  const {seen, eventStore} = await inspectDelivery(task, [...(prior ?? [])], DEFAULT_SETTINGS, dirty);
  expect(seen).toEqual([]);
  expect(eventStore.append).toHaveBeenCalledWith('review.report', expect.objectContaining({
    status: 'failed', primaryFile: c, sourceWriterTaskId: '3', summary: expect.stringContaining('对照'),
  }), 'observer', 'one');
});
it('同一章反复续写、合改、退回，第三次交付不自动扩大为两章连读', async () => {
  expect(
    await deliver(record([b], '3', { mode: 'revise' }), [
      record([b], '1'),
      record([b], '2', { mode: 'revise' }),
    ])
  ).toEqual([[b]]);
});
it('不同章节越过连读间隔才会加入前章。忽略跨书、局部、自读、失败、空交付和更晚的记录', async () => {
  const history = [
    record([a], '1'),
    record([a], '2'),
    record([b], '3'),
    record([c], '9'),
    record([c], '3', { workId: 'two' }),
    record([c], '3', { state: 'failed' }),
    record([], '3'),
    record([c], '3', { mode: 'baseline' }),
    record([c], '3', { reviewAfter: { ...full, check: 'changes' } }),
    record([c], '3', { reviewAfter: { ...full, check: 'manual' } }),
  ];
  expect(await deliver(record([c], '5'), history)).toEqual([[a, b, c]]);
  expect(
    await deliver(
      record([c], '5', { materialChoices: [{ source: b, kind: 'manuscript', included: false }] }),
      history
    )
  ).toEqual([[c]]);
  expect(await deliver(record([b, c, d], '5'), [record([a], '1')])).toEqual([[a, b, c, d]]);
});
it('允许关闭自动扩章。任务已启动则采用提交时设置，不因后来的开关变更而扩大范围', async () => {
  const off = { ...DEFAULT_SETTINGS, review: { ...DEFAULT_SETTINGS.review, autoSequence: false } };
  const policy = deliveryReview(off, 'full');
  expect(policy.interval).toBe(0);
  expect(
    await deliver(record([c], '3', { reviewAfter: policy }), [record([a], '1'), record([b], '2')])
  ).toEqual([[c]]);
  expect(await deliver(record([c], '3'), [record([a], '1'), record([b], '2')], off)).toEqual([[a, b, c]]);
});
