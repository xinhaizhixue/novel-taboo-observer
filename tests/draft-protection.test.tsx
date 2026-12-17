// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { DocumentSession, DraftProtectionError, type BufferState } from '../src/lib/document-session';
import { useDraftProtection } from '../src/lib/use-draft-protection';
import type { WorkbenchApi } from '../src/shared/types';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const scope = { projectRoot: '/fixture', projectId: 'id', workId: 'work', localCopyId: 'copy' };
const file = (path: string, content: string) => ({
  path,
  content,
  hash: content + '-hash',
  size: 1,
  modifiedAt: '',
});
async function setup(enabled = true) {
  const settings = {
    autosave: { enabled, saveOnBlur: enabled, delayMs: 1000 },
    recovery: { ...DEFAULT_SETTINGS.recovery, intervalMs: 10000 },
  };
  const write = vi.fn<WorkbenchApi['writeFile']>(async (input) => file(input.path, input.content));
  const backup = vi.fn<WorkbenchApi['createRecovery']>(async () => {});
  const error = vi.fn();
  let doc!: DocumentSession;
  function Root() {
    const [buffer, setBuffer] = useState<BufferState | null>(null);
    [doc] = useState(
      () =>
        new DocumentSession(
          {
            writeFile: write,
            createRecovery: backup,
            updateBufferState: async () => {},
            readFile: async (path) => file(path, 'base'),
          },
          setBuffer,
          error
        )
    );
    useDraftProtection(doc, buffer, settings);
    return <p>{buffer?.state}</p>;
  }
  await act(async () => root.render(<Root />));
  await act(async () => {
    await doc.open(scope, 'a.md', true);
    doc.edit('v1');
  });
  return { doc, write, backup, error };
}
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
it('保存失败先备份，连续重试退让，不会打断按时备份。手动保存成功就结束重试', async () => {
  const { doc, write, backup, error } = await setup();
  write.mockRejectedValueOnce(Error('EROFS')).mockRejectedValueOnce(Error('EROFS'));
  await advance(1000);
  expect(error.mock.calls[0][0]).toBeInstanceOf(DraftProtectionError);
  expect(error.mock.calls[0][0].message).toContain('只可读取');
  expect(doc.current).toMatchObject({ failedSaves: 1, state: 'dirty', content: 'v1' });
  expect(backup).toHaveBeenCalledWith({ ...scope, path: 'a.md', reason: 'save-failed', content: 'v1' });
  await advance(8999);
  expect(backup).toHaveBeenCalledOnce();
  await advance(1);
  expect(backup).toHaveBeenLastCalledWith({
    ...scope,
    path: 'a.md',
    reason: 'periodic-dirty-buffer',
    content: 'v1',
  });
  await advance(5999);
  expect(write).toHaveBeenCalledOnce();
  await advance(1);
  expect(write).toHaveBeenCalledTimes(2);
  expect(doc.current?.failedSaves).toBe(2);
  await advance(14000);
  expect(backup).toHaveBeenCalledTimes(4);
  expect(write).toHaveBeenCalledTimes(2);
  await act(async () => {
    expect(await doc.save()).toBe(true);
  });
  expect(doc.current?.failedSaves).toBeUndefined();
  await advance(120000);
  expect(write).toHaveBeenCalledTimes(3);
  expect(backup).toHaveBeenCalledTimes(4);
});
it('失败之后继续写，按新的停笔时间保存。选字中的临时文字不进入定时备份和失焦保存', async () => {
  const { doc, backup, write } = await setup();
  write.mockRejectedValueOnce(Error('EACCES'));
  await advance(1000);
  await act(async () => {
    doc.composition(doc.current!, true);
    doc.edit('v1ban');
    window.dispatchEvent(new Event('blur'));
  });
  await advance(30000);
  expect(backup).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
  await act(async () => {
    doc.edit('v1半');
    doc.composition(doc.current!, false);
  });
  await advance(1000);
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'v1半' }));
  expect(doc.current?.state).toBe('saved');
});
it('保存尚无回音时按时保留后续输入，失焦和定时备份的同版在途请求只发一遍', async () => {
  const { doc, write, backup } = await setup();
  let done!: () => void, finish!: () => void;
  write.mockImplementationOnce(
    ({ path, content }) =>
      new Promise((resolve) => {
        done = () => resolve(file(path, content));
      })
  );
  backup.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await advance(1000);
  await act(async () => {
    doc.edit('v2');
  });
  await advance(9000);
  expect(backup).toHaveBeenCalledWith(
    expect.objectContaining({ reason: 'periodic-dirty-buffer', content: 'v2' })
  );
  await act(async () => {
    window.dispatchEvent(new Event('blur'));
  });
  expect(backup).toHaveBeenCalledOnce();
  await act(async () => {
    finish();
    done();
  });
  expect(doc.current).toMatchObject({ content: 'v2', state: 'saved' });
  expect(write).toHaveBeenCalledTimes(2);
});
it('保存和备份都不可用时保留文字，显示补救提示。作者关闭自动保存后仍定时备份', async () => {
  const { doc, write, backup, error } = await setup(false);
  write.mockRejectedValueOnce(Error('EROFS'));
  backup.mockRejectedValueOnce(Error('ENOSPC'));
  await act(async () => {
    expect(await doc.save()).toBe(false);
  });
  expect(error.mock.calls.at(-1)?.[0].message).toContain('先复制');
  await advance(30000);
  expect(write).toHaveBeenCalledOnce();
  expect(backup).toHaveBeenCalledTimes(4);
  expect(doc.current).toMatchObject({ state: 'dirty', content: 'v1', savedContent: 'base' });
});
it('后到的备份失败消息不能干扰已经落盘的稿件或下一章', async () => {
  const { doc, backup, error } = await setup(false);
  let reject!: (reason: unknown) => void;
  backup.mockImplementationOnce(
    () =>
      new Promise((_resolve, no) => {
        reject = no;
      })
  );
  await advance(10000);
  await act(async () => {
    await doc.save();
    await doc.open(scope, 'b.md', true);
    doc.edit('v2');
    reject(Error('ENOSPC'));
  });
  expect(error).not.toHaveBeenCalled();
  expect(doc.current).toMatchObject({ state: 'dirty', content: 'v2', path: 'b.md' });
});
