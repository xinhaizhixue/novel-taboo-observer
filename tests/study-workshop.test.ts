import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { WritingWorkshop, availableMethods } from '../electron/main/study/workshop';
import { Notebooks } from '../electron/main/study/notebooks';
import type { StudyContext } from '../electron/main/study/copies';
import { hashText } from '../electron/main/utils';

const roots: string[] = [];
async function setup(run: (context: StudyContext) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'study-gates-'));
  roots.push(root);
  const base = path.join(root, 'samples');
  await mkdir(base);
  const service = new WritingWorkshop(new Notebooks(base), undefined, run);
  const { book } = await service.register('试写', '【试写】01 甲\n【要求】测试\n【试写】02 乙\n【要求】测试');
  const order = {
    id: book!.id,
    numbers: ['01', '02'],
    method: availableMethods[0],
    model: 'test',
    effort: 'medium' as const,
    observer: true,
  };
  return { order, service };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
function deliver({ attempt }: StudyContext) {
  attempt.steps.push({
    stage: 'first',
    task: { id: 'test', role: 'writer', state: 'completed', startedAt: 'time' },
    text: 'demo',
    hash: hashText('demo'),
  });
}
it('关闭、重复点击与额度不足不会继续发出请求', async () => {
  const run = vi.fn(async () => {
    throw new Error('额度已用完');
  });
  const { service, order } = await setup(run);
  await expect(service.start({ ...order, observer: false })).rejects.toThrow();
  await expect(service.start({ ...order, numbers: ['01', '01'] })).rejects.toThrow();
  await expect(service.start({ ...order, model: '--help' })).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  await service.start(order);
  await service.idle();
  const result = await service.state();
  expect(result.book?.items[0].attempts[0].state).toBe('failed');
  expect(result.finishedBatch).toBeUndefined();
  expect(result.book?.items[1].attempts).toHaveLength(0);
  await expect(service.start(order)).rejects.toThrow();
  await expect(service.start({ ...order, retry: true, numbers: ['01'], model: 'another' })).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});
it('中断位置跟随落盘的那篇，只给原试写集，下一批清除', async () => {
  const { service, order } = await setup(async (ctx) => {
    if (ctx.item.brief.number === '02' && ctx.item.attempts.length === 1) throw Error('等待超时');
    deliver(ctx);
  });
  await service.start(order);
  await service.idle();
  const state = await service.state(order.id);
  expect(state.stoppedWriting).toEqual({ number: '02', method: order.method });
  const other = await service.register('别篇', '【试写】02 同编号\n【要求】核对');
  expect(other.stoppedWriting).toBeUndefined();
  expect((await service.state(order.id)).stoppedWriting).toEqual(state.stoppedWriting);
  await service.start({ ...order, numbers: ['02'], retry: true });
  await service.idle();
  expect((await service.state(order.id)).stoppedWriting).toBeUndefined();
});
it('本篇后停，完成稿不可重抽，未开始的题可继续', async () => {
  let proceed!: () => void;
  const wait = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const { service, order } = await setup(async (ctx) => {
    await wait;
    deliver(ctx);
  });
  const first = await service.start(order);
  await expect(service.prepareClose()).rejects.toThrow();
  await expect(service.start(order)).rejects.toThrow();
  await service.stop(true);
  proceed();
  await service.idle();
  expect((await service.state()).finishedBatch).toBeUndefined();
  expect((await service.state()).book?.items[0].attempts[0].state).toBe('completed');
  await expect(service.start({ ...order, retry: true, numbers: ['01'] })).rejects.toThrow();
  const next = await service.start({ ...order, numbers: ['02'] });
  expect(next.work?.batchId).toBeTruthy();
  expect(next.work?.batchId).not.toBe(first.work?.batchId);
  await service.idle();
  expect((await service.state()).finishedBatch).toBe(next.work?.batchId);
  await service.prepareClose();
});

it('多法对照的额度故障停止后续题，暂停只处理已开始的项目，恢复时重算余量', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  let resume!: () => void;
  const pending = new Promise<void>((r) => (resume = r));
  const run = vi.fn(async (ctx: StudyContext) => {
    if (ctx.attempt.method !== 'A') throw Error('额度已用完');
    await pending;
    deliver(ctx);
  });
  const { service, order } = await setup(run);
  const preview = async () => {
    const { maximum, manifest } = batchPlan(
      (await service.state(order.id)).book!,
      'full',
      order.model,
      order.effort
    );
    return {
      id: order.id,
      model: order.model,
      effort: order.effort,
      observer: true,
      name: 'full' as const,
      maximum,
      manifest,
    };
  };
  const p = await preview();
  expect(p.maximum).toBe(18);
  expect(p.manifest.map((s) => s.split('/').at(-1))).toEqual(['A', 'B', 'D', 'E', 'A', 'D', 'E', 'B']);
  await service.combine(p);
  await service.stop(true);
  resume();
  await service.idle();
  expect(run).toHaveBeenCalledTimes(1);
  const next = await preview();
  expect(next.maximum).toBe(17);
  await service.combine(next);
  await service.idle();
  const state = await service.state(order.id);
  expect(run).toHaveBeenCalledTimes(2);
  expect(state.warning).toContain('额度已用完');
  expect(state.book?.items[1].attempts).toHaveLength(0);
  await expect(preview()).rejects.toThrow('单独核对');
});
