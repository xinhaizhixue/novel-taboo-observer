import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { confirmEditorForClose, ShutdownCoordinator, withDeadline } from '../electron/main/shutdown.js';

afterEach(() => vi.useRealTimers());
describe('退出协调', () => {
  it('连续关闭与 Command-Q 只清理一次，完成之前不销毁窗口', async () => {
    let saved!: () => void;
    const prepare = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          saved = resolve;
        })
    );
    const finish = vi.fn();
    const report = vi.fn();
    const shutdown = new ShutdownCoordinator(prepare, finish, report);
    const first = shutdown.request();
    expect(shutdown.request()).toBe(first);
    await Promise.resolve();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
    saved();
    await first;
    await shutdown.request();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });
  it('恢复副本失败时保留窗口并允许重试，不产生未处理拒绝', async () => {
    const prepare = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);
    const finish = vi.fn();
    const report = vi.fn();
    const shutdown = new ShutdownCoordinator(prepare, finish, report);
    await expect(shutdown.request()).resolves.toBeUndefined();
    expect(finish).not.toHaveBeenCalled();
    expect(shutdown.finished).toBe(false);
    expect(report).toHaveBeenCalledTimes(1);
    await shutdown.request();
    expect(finish).toHaveBeenCalledTimes(1);
  });
  it('挂起清理按时返回；迟到的拒绝仍被处理且计时器被清除', async () => {
    vi.useFakeTimers();
    let reject!: (error: Error) => void;
    const hung = new Promise<void>((_resolve, fail) => {
      reject = fail;
    });
    const outcome = expect(withDeadline(hung, 100, 'timeout')).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(100);
    await outcome;
    reject(new Error('late rejection'));
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });
});

function renderer() {
  const ipc = new EventEmitter();
  const mainFrame = {};
  const send = vi.fn();
  const target = { ipc, send, mainFrame, isDestroyed: () => false, isCrashed: () => false };
  const check = () => confirmEditorForClose(target as never, 500);
  const respond = (result: string, id = send.mock.calls.at(-1)![1], sender = target, frame = mainFrame) =>
    ipc.emit('workbench:close-result', { sender, senderFrame: frame }, id, result);
  return { ipc, send, target, check, respond };
}
it('关闭前等待本窗口本次请求的应答，忽略其他窗口、子页面与之前的回执', async () => {
  const { ipc, send, check, respond, target } = renderer();
  const ready = check();
  const [name, id] = send.mock.calls[0];
  expect(name).toBe('workbench:prepare-close');
  expect(typeof id).toBe('string');
  respond('failed', id, renderer().target);
  respond('failed', id, target, {});
  respond('failed', 'earlier');
  respond('ready');
  await expect(ready).resolves.toBeUndefined();
  expect(ipc.listenerCount('workbench:close-result')).toBe(0);
  const retry = check();
  expect(send.mock.calls[1][1]).not.toBe(id);
  respond('ready', id);
  respond('changed');
  await expect(retry).rejects.toThrow('变化');
  expect(ipc.listenerCount('workbench:close-result')).toBe(0);
});
it('输入法未结束、未收到交接、回复无效或发送失败就保留窗口。已崩溃窗口由主进程备份', async () => {
  const { ipc, send, check, respond, target } = renderer();
  for (const [code, reason] of [
    ['composing', '选字'],
    ['failed', '确认'],
    ['other', '确认'],
  ]) {
    const result = check();
    respond(code);
    await expect(result).rejects.toThrow(reason);
    expect(ipc.listenerCount('workbench:close-result')).toBe(0);
  }
  await expect(confirmEditorForClose(target as never, 5)).rejects.toThrow('等待');
  expect(ipc.listenerCount('workbench:close-result')).toBe(0);
  send.mockImplementationOnce(() => {
    throw new Error('发送中断');
  });
  await expect(check()).rejects.toThrow('发送中断');
  expect(ipc.listenerCount('workbench:close-result')).toBe(0);
  target.isCrashed = () => true;
  send.mockClear();
  await expect(check()).resolves.toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});

it('关闭遇到未发送输入时先脱离握手计时，按作者选择再次确认，拒绝过期回应', async () => {
  const { target, send, ipc, respond } = renderer();
  const choice = Promise.withResolvers<'keep'>();
  const ask = vi.fn(() => choice.promise);
  const result = confirmEditorForClose(target as never, 500, ask);
  const first = send.mock.calls[0][1];
  respond('unsent');
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(ipc.listenerCount('workbench:close-result')).toBe(0);
  choice.resolve('keep');
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls.at(-1)?.[2]).toBe('keep');
  respond('ready', first);
  respond('changed');
  await expect(result).rejects.toThrow(/变化/);
});
it('选择取消时不再尝试退出，也不会下发写盘命令', async () => {
  const { target, send, respond } = renderer();
  const result = confirmEditorForClose(target as never, 500, async () => 'cancel');
  respond('unsent');
  await expect(result).resolves.toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});
