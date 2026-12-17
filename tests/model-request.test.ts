import { expect, it, vi } from 'vitest';
import { ModelRequest } from '../src/lib/model-request';
import type { AgentTaskRecord } from '../src/shared/types';
function harness() {
  const cancelAgent = vi.fn(async (_id: string) => {});
  const request = new ModelRequest({ cancelAgent });
  return { request, cancelAgent };
}

it('本地准备被停止后不能进入模型提交', async () => {
  const { request, cancelAgent } = harness();
  const submit = vi.fn();
  await request.cancel();
  await expect(request.run(submit)).rejects.toThrow('已停止准备');
  expect(submit).not.toHaveBeenCalled();
  expect(cancelAgent).not.toHaveBeenCalled();
});
it('请求已经发出，任务记录尚未到达时，发送请求号且不重复取消', async () => {
  const { request, cancelAgent } = harness();
  let resolve!: (task: AgentTaskRecord) => void;
  const submit = vi.fn(
    (_id: string) =>
      new Promise<AgentTaskRecord>((done) => {
        resolve = done;
      })
  );
  const run = request.run(submit);
  await Promise.all([request.cancel(), request.cancel()]);
  expect(submit).toHaveBeenCalledWith(request.id);
  expect(cancelAgent).toHaveBeenCalledTimes(1);
  expect(cancelAgent).toHaveBeenCalledWith(request.id);
  resolve({ state: 'cancelled', id: 'durable' } as AgentTaskRecord);
  await run;
  expect(request.cancelled).toBe(true);
});
it.each([
  ['running', false, 1],
  ['queued', false, 1],
  ['completed', false, 0],
  ['running', true, 0],
] as const)('记录已返回时按运行号停止，只停止本轮运行 %s %s', async (state, reused, count) => {
  const { request, cancelAgent } = harness();
  await request.run(async () => ({ state, id: 'run-1', reused } as AgentTaskRecord));
  await expect(request.run(vi.fn())).rejects.toThrow('已经发起');
  await request.cancel();
  expect(cancelAgent).toHaveBeenCalledTimes(count);
  if (count) expect(cancelAgent).toHaveBeenCalledWith('run-1');
});
it('取消通信失败不会显示已停止，仍然可以重试', async () => {
  const { request, cancelAgent } = harness();
  await request.run(async () => ({ state: 'running', id: 'run-2' } as AgentTaskRecord));
  cancelAgent.mockRejectedValueOnce(new Error('未连接'));
  await expect(request.cancel()).rejects.toThrow('未连接');
  expect(request.cancelled).toBe(false);
  await request.cancel();
  expect(cancelAgent).toHaveBeenCalledTimes(2);
  expect(request.cancelled).toBe(true);
});
