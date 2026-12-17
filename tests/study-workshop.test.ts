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
  expect(result.book?.items[1].attempts).toHaveLength(0);
  await expect(service.start(order)).rejects.toThrow();
  await expect(service.start({ ...order, retry: true, numbers: ['01'], model: 'another' })).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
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
  await service.start(order);
  await expect(service.prepareClose()).rejects.toThrow();
  await expect(service.start(order)).rejects.toThrow();
  await service.stop(true);
  proceed();
  await service.idle();
  expect((await service.state()).book?.items[0].attempts[0].state).toBe('completed');
  await expect(service.start({ ...order, retry: true, numbers: ['01'] })).rejects.toThrow();
  await service.start({ ...order, numbers: ['02'] });
  await service.idle();
  await service.prepareClose();
});
