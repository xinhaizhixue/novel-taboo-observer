import { readingFixture } from './reading-fixture';
import { expect, it, vi } from 'vitest';
import { ReviewBatch } from '../electron/main/review-batch';
import { LaunchStopped } from '../electron/main/agents/launches';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { BatchInput, ObserverRunRequest } from '../src/shared/types';

function harness() {
  const paths = [1, 2, 3].map((n) => 'manuscript/' + n + '.md');
  const hashes = Object.fromEntries(paths.map((path, i) => [path, 'hash-' + i]));
  const input: BatchInput = {
    projectRoot: 'test',
    workId: 'work-1',
    adapter: 'codex',
    hashes: { ...hashes },
    window: 2,
    groups: [paths.slice(0, 2), paths.slice(1)],
  };
  const state = {
    root: 'test',
    manifest: { activeWorkId: 'work-1' },
    files: paths.map((path) => ({
      path,
      category: 'manuscript',
      hash: hashes[path],
      textLength: 50,
      bodyCharacters: 48,
    })),
    agentTasks: [] as { id: string; state: string }[],
    reviews: [] as { taskId: string; status: string }[],
  };
  const project = {
    state: async () => state,
    hashFiles: async (names: string[]) => Object.fromEntries(names.map((path) => [path, hashes[path]])),
    readFile: async (path: string) => ({ path, hash: hashes[path], content: '隔离夹具' }),
  };
  const hub = {
    hasActiveTasks: false,
    runObserver: vi.fn<(input: ObserverRunRequest) => Promise<{ id: string }>>(),
    cancel: vi.fn(async (_id: string) => {}),
    waitForTask: vi.fn(),
  };
  const batch = new ReviewBatch(
    project as never,
    hub as never,
    { get: async () => DEFAULT_SETTINGS } as never,
    vi.fn(),
    () => false
  );
  return { batch, input, state, hub, hashes, paths };
}

it('在分组审阅准备阶段暂停，通过请求号停止，不算已审或缺口', async () => {
  const { batch, input, hub } = harness();
  let ready!: () => void, stop!: (reason: Error) => void;
  const entered = new Promise<void>((resolve) => {
    ready = resolve;
  });
  hub.runObserver.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        stop = reject;
        ready();
      })
  );
  hub.cancel.mockImplementation(async () => stop(new LaunchStopped()));
  await batch.start(input);
  await entered;
  const first = hub.runObserver.mock.calls[0][0];
  expect(first.requestId).toMatch(/^launch-/);
  await expect(batch.pause('already-ended')).rejects.toThrow(/另一轮/);
  expect(hub.cancel).not.toHaveBeenCalled();
  expect(batch.running).toBe(true);
  const progress = await batch.pause(batch.status!.id);
  expect(hub.cancel).toHaveBeenCalledWith(first.requestId);
  expect(hub.runObserver).toHaveBeenCalledTimes(1);
  expect(hub.waitForTask).not.toHaveBeenCalled();
  expect(progress).toMatchObject({ status: 'paused', done: 0, gaps: 0 });
  expect(progress.error).toBeUndefined();
  expect(batch.running).toBe(false);
});

it('预览后目录相同但文字变化时不启动模型，也不接受缺失的预览版本', async () => {
  const { batch, input, hub, state, paths } = harness();
  state.files[0].hash = 'later';
  await expect(batch.start(input)).rejects.toThrow('预览后稿件有变化');
  state.files[0].hash = input.hashes[paths[0]];
  await expect(batch.start({ ...input, hashes: {} })).rejects.toThrow('预览后稿件有变化');
  expect(hub.runObserver).not.toHaveBeenCalled();
});

it('第一组审阅中途改到下一组，保留已跑记录并暂停后续调用', async () => {
  const { batch, input, hub, state, hashes, paths } = harness();
  const id = 'observer-1';
  hub.runObserver.mockResolvedValue({ id });
  hub.waitForTask.mockImplementation(async () => {
    hashes[paths[2]] = 'changed';
    state.agentTasks.push({ id, state: 'completed' });
    state.reviews.push({ taskId: id, status: 'incomplete' });
  });
  await batch.start(input);
  await vi.waitFor(() => expect(batch.running).toBe(false));
  expect(hub.runObserver).toHaveBeenCalledTimes(1);
  expect(hub.runObserver.mock.calls[0][0].expectedHashes).toEqual({
    [paths[0]]: input.hashes[paths[0]],
    [paths[1]]: input.hashes[paths[1]],
  });
  expect(batch.status).toMatchObject({
    done: 1,
    gaps: 1,
    status: 'paused',
    error: expect.stringContaining('有新改动'),
  });
});

it('服务端重算依据更新的组，未经明确勾选不扩大本轮，重读只执行一次', async () => {
  const { batch, state, hub, input, hashes } = harness();
  state.reviews = input.groups.map((paths, i) => {
    const report = readingFixture(paths);
    report.taskId = 'reader-' + i;
    report.sources.forEach((row) => {
      row.hash = hashes[row.filePath];
    });
    if (!i) report.changedMaterials = ['canon/时序.md'];
    return report;
  });
  const selected = { ...input, groups: input.groups.slice(0, 1) };
  await expect(batch.start(selected)).rejects.toThrow('核对范围');
  await expect(batch.start({ ...input, includeChanged: true })).rejects.toThrow('核对范围');
  expect(hub.runObserver).not.toHaveBeenCalled();
  hub.runObserver.mockImplementation(async () => {
    const id = 'new-run';
    const next = readingFixture(input.groups[0]);
    next.sources.forEach((row) => {
      row.hash = hashes[row.filePath];
    });
    state.reviews.push({ ...next, taskId: id, createdAt: '4' });
    state.agentTasks.push({ id, state: 'completed' });
    return { id };
  });
  await batch.start({ ...selected, includeChanged: true });
  await vi.waitFor(() => expect(batch.status?.status).toBe('finished'));
  expect(batch.status).toMatchObject({ total: 1, done: 1, gaps: 0 });
  expect(hub.runObserver).toHaveBeenCalledOnce();
  await expect(batch.start({ ...selected, includeChanged: true })).rejects.toThrow('核对范围');
});

function holdFirst() {
  const data = harness();
  const { batch, hub, input, hashes, state } = data;
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let count = 0;
  hub.runObserver.mockImplementation(async (request) => {
    const taskId = 'new-read-' + ++count;
    const report = readingFixture(request.reviewPaths!);
    report.sources.forEach((source) => {
      source.hash = hashes[source.filePath];
    });
    state.reviews.push({ ...report, taskId });
    state.agentTasks.push({ id: taskId, state: 'completed' });
    return { id: taskId };
  });
  hub.waitForTask.mockImplementation(async (id: string) => {
    if (id === 'new-read-1') {
      started.resolve();
      await finish.promise;
    }
  });
  hub.cancel.mockImplementation(async () => finish.resolve());
  return {
    ...data,
    started,
    finish,
    begin: async () => {
      const result = await batch.start(input);
      await started.promise;
      return result.id;
    },
  };
}

it('读完本组暂停不打断复核，继续只读尚未处理的一组并保留交界章', async () => {
  const { batch, hub, input, begin, finish } = holdFirst();
  const id = await begin();
  expect(hub.runObserver.mock.calls[0][0].batchPlan).toMatchObject({ ordinal: 1, total: 2, window: 2 });
  expect(batch.setBoundary(id, 0, true)).toMatchObject({ status: 'running', pauseAtBoundary: true, window: 2 });
  expect(hub.cancel).not.toHaveBeenCalled();
  expect(batch.running).toBe(true);
  finish.resolve();
  await vi.waitFor(() => expect(batch.running).toBe(false));
  expect(batch.status).toMatchObject({ status: 'paused', afterGroup: true, done: 1, gaps: 0 });
  expect(batch.status?.current).toBeUndefined();
  expect(batch.status?.pauseAtBoundary).toBeUndefined();
  await batch.start({ ...input, groups: input.groups.slice(1) });
  await vi.waitFor(() => expect(batch.status?.status).toBe('finished'));
  expect(hub.runObserver.mock.calls.map(([request]) => request.reviewPaths)).toEqual(input.groups);
  expect(hub.cancel).not.toHaveBeenCalled();
});
it('预约暂停能撤销。旧批号、迟到的进度和最后一组不能误停', async () => {
  const { batch, hub, begin, finish } = holdFirst();
  const id = await begin();
  expect(() => batch.setBoundary('old', 0, true)).toThrow(/另一轮/);
  expect(() => batch.setBoundary(id, 1, true)).toThrow(/已切换/);
  batch.setBoundary(id, 0, true);
  expect(batch.setBoundary(id, 0, false).pauseAtBoundary).toBeUndefined();
  const last = Promise.withResolvers<void>();
  hub.waitForTask.mockImplementationOnce(() => last.promise);
  finish.resolve();
  await vi.waitFor(() => expect(hub.waitForTask).toHaveBeenCalledTimes(2));
  expect(() => batch.setBoundary(id, 0, true)).toThrow(/已切换/);
  await expect(batch.pause(id, 0)).rejects.toThrow(/已切换/);
  expect(() => batch.setBoundary(id, 1, true)).toThrow(/最后一组/);
  last.resolve();
  await vi.waitFor(() => expect(batch.status?.status).toBe('finished'));
  expect(batch.status?.done).toBe(2);
  expect(() => batch.setBoundary(id, 2, false)).toThrow();
  expect(hub.cancel).not.toHaveBeenCalled();
});
it('读完本组暂停期间仍能立刻停止。等待中止和执行失败都不能标作本组完成', async () => {
  const active = holdFirst();
  const id = await active.begin();
  active.batch.setBoundary(id, 0, true);
  const stopped = await active.batch.pause(id);
  expect(active.hub.cancel).toHaveBeenCalledWith('new-read-1');
  expect(stopped).toMatchObject({ status: 'paused', done: 0 });
  expect(stopped.afterGroup).toBeUndefined();
  expect(stopped.pauseAtBoundary).toBeUndefined();
  const failed = holdFirst();
  failed.batch.setBoundary(await failed.begin(), 0, true);
  failed.finish.reject(new Error('取材中断'));
  await vi.waitFor(() => expect(failed.batch.running).toBe(false));
  expect(failed.batch.status).toMatchObject({ status: 'paused', done: 0, error: '取材中断' });
  expect(failed.batch.status?.afterGroup).toBeUndefined();
  expect(failed.batch.status?.pauseAtBoundary).toBeUndefined();
});

import { reviewResume } from '../src/lib/review-resume';
import { pendingReview } from '../electron/main/literary-review';
import type { ProjectFile } from '../src/shared/types';

it('报告只提示上一次的分组尺度。完成、缺卷、乱序、旧协议和损坏信息均不恢复范围', () => {
  const paths = ['manuscript/甲/01.md', 'manuscript/甲/02.md'];
  const files = paths.map((path) => ({ path, category: 'manuscript' } as ProjectFile));
  const batchPlan = { volume: 'manuscript/甲', ordinal: 1, total: 2, window: 3 };
  const input = {
    batchId: 'batch',
    batchPlan,
    reviewWindow: 2,
    bundle: { sources: [], requestedPaths: paths, omittedPaths: [], gaps: [] },
    snapshot: { filePath: paths[1] },
  } as unknown as ObserverRunRequest;
  expect(pendingReview(input, 'run')).toMatchObject({ batchId: 'batch', batchPlan, reviewWindow: 2 });
  const reading = { ...readingFixture(paths), batchId: 'batch', batchPlan };
  expect(reviewResume(files, [reading])).toEqual({ volume: 'manuscript/甲', window: 3, first: paths[0] });
  for (const patch of [
    { ordinal: 0 },
    { window: 33 },
    { ordinal: 2 },
    { ordinal: 3 },
    { total: 0 },
    { volume: 'manuscript/乙' },
    { volume: '' },
  ])
    expect(reviewResume(files, [{ ...reading, batchPlan: { ...batchPlan, ...patch } }])).toBeUndefined();
  expect(reviewResume(files, [{ ...reading, sourceRemoved: true }])).toBeUndefined();
  expect(reviewResume(files, [{ ...reading, orderChanged: true }])).toBeUndefined();
  expect(reviewResume(files, [{ ...reading, batchPlan: undefined }, reading])).toBeUndefined();
  expect(reviewResume([], [reading])).toBeUndefined();
  expect(
    reviewResume(files, [{ ...reading, batchPlan: { ...batchPlan, ordinal: 2 }, status: 'cancelled' }])
  ).toBeDefined();
});

it('续读前主进程按实际缺口精确核对两套选择，不能省略勾选多发一组', async () => {
  const { state, hub, input, paths, batch, hashes } = harness();
  const report = readingFixture(paths.slice(0, 2));
  report.sources.forEach((s) => (s.hash = hashes[s.filePath]));
  state.reviews.push({
    ...report,
    batchId: 'read',
    status: 'incomplete',
    gaps: ['证据不清'],
  } as (typeof state.reviews)[number]);
  await expect(batch.start(input)).rejects.toThrow('待检查章节已经变化');
  await expect(
    batch.start({ ...input, groups: input.groups.slice(1), includeIncomplete: true })
  ).rejects.toThrow('待检查章节已经变化');
  expect(hub.runObserver).not.toHaveBeenCalled();
  hub.runObserver.mockRejectedValue(new Error('结束夹具'));
  await expect(batch.start({ ...input, groups: input.groups.slice(1) })).resolves.toMatchObject({ total: 1 });
  await vi.waitFor(() => expect(batch.running).toBe(false));
  expect(hub.runObserver.mock.calls[0][0].reviewPaths).toEqual(paths.slice(1));
});
