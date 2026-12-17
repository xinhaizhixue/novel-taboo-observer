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
async function deliver(current: AgentTaskRecord, history: AgentTaskRecord[], defaults = DEFAULT_SETTINGS) {
  const seen: ObserverRunRequest[] = [];
  const eventStore = { append: vi.fn() };
  const project = {
    activeManifest: { activeWorkId: 'one' },
    eventStore,
    state: async () => ({ files, agentTasks: [current, ...history] }),
    hashFiles: async () => versions,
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
    () => false,
    () => {}
  );
  queued.enqueue(current);
  for (let i = 0; queued.pending && i < 20; i++) await turn(1);
  expect(queued.pending).toBe(false);
  expect(eventStore.append).not.toHaveBeenCalled();
  return seen.map((t) => t.reviewPaths);
}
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
