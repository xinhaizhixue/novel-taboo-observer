import { afterEach, expect, it, vi } from 'vitest';
import { UnsentText } from '../src/lib/unsent-text';
import type { ProjectFile, UnsentRecord, ViewScope, WorkbenchApi } from '../src/shared/types';

const scope: ViewScope = { localCopyId: 'here', projectRoot: '/book', projectId: 'book' };
const path = 'manuscript/1.md';
const brief = { path, kind: 'intent', mode: 'dialogue', role: 'writer', text: '只改称呼' } as const;
const row = { kind: brief.kind, target: path, role: brief.role, mode: brief.mode, text: brief.text };
const files = [{ path }] as ProjectFile[];
function setup(record: UnsentRecord = { revision: null, rows: [] }) {
  const api = {
    readUnsent: vi.fn<WorkbenchApi['readUnsent']>(async () => record),
    saveUnsent: vi.fn<WorkbenchApi['saveUnsent']>(async ({ rows }) => (rows ? 'next' : null)),
    askUnsent: vi.fn<WorkbenchApi['askUnsent']>(async () => 'cancel'),
  };
  const store = new UnsentText(api, scope);
  store.retain(files);
  const retention = store.retention!;
  return { store, api, retention };
}
afterEach(() => vi.useRealTimers());

it('首次填写不落盘，真正离开时允许取消、丢弃或开启本机暂存。过期选择不能放行', async () => {
  const { store, api, retention } = setup();
  await retention.start();
  const first = store.edit(undefined, brief);
  expect(await retention.beforeSwitch()).toBe(false);
  expect(api.askUnsent).toHaveBeenCalledWith(scope);
  expect(await retention.prepareClose()).toBe('unsent');
  store.edit(first, { ...brief, text: '新输入' });
  expect(await retention.prepareClose('discard')).toBe('changed');
  expect(await retention.prepareClose()).toBe('unsent');
  expect(await retention.prepareClose('discard')).toBe('ready');
  expect(api.saveUnsent).not.toHaveBeenCalled();
  expect(store.snapshot()[0].text).toBe('新输入');
  expect(await retention.prepareClose()).toBe('unsent');
  expect(await retention.prepareClose('keep')).toBe('ready');
  expect(api.saveUnsent).toHaveBeenCalledWith({ revision: null, rows: [{ ...row, text: '新输入' }] }, scope);
  expect(await retention.beforeSwitch()).toBe(true);
  expect(api.askUnsent).toHaveBeenCalledTimes(1);
});

it('缓慢加载不覆盖当前输入，原文改名后按身份恢复，删除后同名新建不重现', async () => {
  const { store, api, retention } = setup();
  const next = 'manuscript/2.md';
  const replacement = 'replacement:' + '1'.repeat(64);
  const pending = Promise.withResolvers<UnsentRecord>();
  api.readUnsent.mockImplementation(() => pending.promise);
  const loading = retention.start();
  store.retain([...files, { path: next } as ProjectFile], { [path]: replacement, [next]: path });
  store.edit(undefined, { ...brief, text: '当前输入' });
  pending.resolve({ revision: 'local', rows: [row] });
  await loading;
  expect(store.snapshot().map(({ path, text }) => [path, text])).toEqual([
    [path, '当前输入'],
    [next, brief.text],
  ]);
  expect(await retention.prepareClose()).toBe('ready');
  expect(api.saveUnsent).toHaveBeenCalledWith(
    { revision: 'local', rows: [{ ...row, target: replacement, text: '当前输入' }, row] },
    scope
  );
  const other = setup({ revision: 'local', rows: [row] });
  other.store.retain(files, { [path]: replacement });
  await other.retention.start();
  expect(other.store.snapshot()).toEqual([]);
});

it('启用后合并连续输入，提交和关闭暂存都清理旧副本，不保留选段、权限、补充标识', async () => {
  vi.useFakeTimers();
  const { store, api, retention } = setup({ revision: 'yes', rows: [] });
  await retention.start();
  const intent = store.edit(undefined, brief);
  const note = store.edit(undefined, { ...brief, kind: 'note' });
  store.stage(note!, 'never-serialize');
  store.onSubmission(path, 'writer', intent)();
  expect(api.saveUnsent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1500);
  expect(api.saveUnsent).toHaveBeenCalledTimes(1);
  expect(api.saveUnsent).toHaveBeenCalledWith({ revision: 'yes', rows: [{ ...row, kind: 'note' }] }, scope);
  store.drop(store.snapshot()[0]);
  expect(await retention.beforeSwitch()).toBe(true);
  expect(api.saveUnsent).toHaveBeenLastCalledWith({ revision: 'next', rows: [] }, scope);
  store.edit(undefined, brief);
  await retention.setLocal(false);
  expect(api.saveUnsent).toHaveBeenLastCalledWith({ revision: 'next', rows: null }, scope);
  expect(await retention.prepareClose()).toBe('unsent');
  await vi.advanceTimersByTimeAsync(1500);
  expect(api.saveUnsent).toHaveBeenCalledTimes(3);
});

it('写盘失败不能放行；重试过程中仍在输入，按新版本重试且不能误放行', async () => {
  const { store, api, retention } = setup({ revision: 'yes', rows: [] });
  await retention.start();
  const first = store.edit(undefined, brief);
  api.saveUnsent.mockRejectedValueOnce(new Error('磁盘已满'));
  expect(await retention.prepareClose()).toBe('unsent-error');
  expect(retention.status().error).toMatch(/未|失败/);
  const reply = Promise.withResolvers<string>();
  api.saveUnsent.mockReturnValueOnce(reply.promise);
  const closing = retention.prepareClose();
  await vi.waitFor(() => expect(api.saveUnsent).toHaveBeenCalledTimes(2));
  store.edit(first, { ...brief, text: '更晚的输入' });
  reply.resolve('v2');
  expect(await closing).toBe('changed');
  expect(await retention.prepareClose()).toBe('ready');
  expect(api.saveUnsent).toHaveBeenLastCalledWith(
    { revision: 'v2', rows: [{ ...row, text: '更晚的输入' }] },
    scope
  );
  expect(retention.status().error).toBeFalsy();
});
it('读不到暂存不覆盖原档，也不妨碍不含新文字的退出', async () => {
  const { store, api, retention } = setup();
  api.readUnsent.mockRejectedValue(new Error('损坏'));
  await retention.start();
  expect(retention.status().error).toBeTruthy();
  expect(await retention.prepareClose()).toBe('ready');
  store.edit(undefined, brief);
  expect(await retention.prepareClose()).toBe('unsent');
  expect(await retention.prepareClose('keep')).toBe('unsent-error');
  expect(api.saveUnsent).not.toHaveBeenCalled();
  expect(await retention.prepareClose()).toBe('unsent');
  expect(await retention.prepareClose('discard')).toBe('ready');
});
