import { afterEach, it, expect, vi } from 'vitest';
import type { ProjectState, WorkbenchApi } from '../src/shared/types';
import { ProjectUpdates, type ProjectUpdate } from '../src/shared/project-sync';
import { ProjectSession } from '../src/lib/project-session';
import { viewScope } from '../src/shared/work-scope';
import { createBrowserWorkbench } from '../src/browser-workbench';

afterEach(() => vi.useRealTimers());
async function fixture() {
  const state = await createBrowserWorkbench().openProject('demo');
  const syncProject = vi.fn<WorkbenchApi['syncProject']>();
  const publish = vi.fn(),
    warn = vi.fn(),
    reconcile = vi.fn();
  const beforeCatalogue = vi.fn(() => reconcile);
  const session = new ProjectSession({ syncProject }, { beforeCatalogue }, publish, warn);
  session.setProject(state);
  publish.mockClear();
  warn.mockClear();
  return { session, state, syncProject, publish, warn, reconcile, beforeCatalogue };
}
type Deferred = ReturnType<typeof Promise.withResolvers<ProjectUpdate>>;
const respond = (reply: Deferred, state: ProjectState, version = 'v') => reply.resolve({ state, version });

it('首轮和同批操作都等待已发布的内容，密集通知只多读一次，不让后来的变更拖住前面的回执', async () => {
  vi.useFakeTimers();
  const { session, state, syncProject, publish, reconcile } = await fixture();
  const sender = new ProjectUpdates('book');
  const one = Promise.withResolvers<ProjectUpdate>(),
    two = Promise.withResolvers<ProjectUpdate>(),
    three = Promise.withResolvers<ProjectUpdate>();
  syncProject
    .mockReturnValueOnce(one.promise)
    .mockReturnValueOnce(two.promise)
    .mockReturnValueOnce(three.promise);
  const done = vi.fn(),
    more = vi.fn(),
    last = vi.fn();
  const saved = session.refresh().then(done);
  const after = session.refresh();
  for (let i = 0; i < 200; i++) expect(session.refresh()).toBe(after);
  void after.then(more);
  expect(syncProject).toHaveBeenCalledOnce();
  const older = sender.next(state);
  one.resolve(older);
  await vi.advanceTimersByTimeAsync(0);
  expect(syncProject).toHaveBeenCalledTimes(2);
  expect(syncProject).toHaveBeenLastCalledWith(older.version, viewScope(state));
  expect(done).not.toHaveBeenCalled();
  expect(more).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  expect(reconcile).not.toHaveBeenCalled();
  const final = session.refresh().then(last);
  const next = sender.next({ ...state, dataWarnings: ['提交后可见'] }, older.version);
  two.resolve(next);
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalledOnce();
  expect(more).toHaveBeenCalledOnce();
  expect(last).not.toHaveBeenCalled();
  expect(syncProject).toHaveBeenCalledTimes(3);
  expect(reconcile).toHaveBeenCalledOnce();
  expect(publish.mock.calls[0][0].dataWarnings).toEqual(['提交后可见']);
  three.resolve(sender.next({ ...state, dataWarnings: ['第三次阅读'] }, next.version));
  await Promise.all([saved, after, final]);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls[1][0].dataWarnings).toEqual(['第三次阅读']);
});
it.each(['replaced', 'moved', 'failed'])(
  '换书或同本改名不等旧读取，页面、错误和增量基线不受迟到的旧结果影响 %s',
  async (kind) => {
    const { session, state, syncProject, publish, warn, reconcile } = await fixture();
    const pending = Promise.withResolvers<ProjectUpdate>();
    const next = { ...state, root: kind === 'moved' ? state.root : '/another', dataWarnings: ['新位置'] };
    syncProject.mockReturnValueOnce(pending.promise).mockResolvedValue({ state: next, version: 'new' });
    const first = session.refresh(),
      more = session.refresh();
    session.setProject(next);
    await session.refresh();
    expect(syncProject).toHaveBeenLastCalledWith(undefined, viewScope(next));
    if (kind === 'failed') pending.reject(new Error('旧错误'));
    else respond(pending, state, 'late');
    await Promise.all([first, more]);
    expect(syncProject).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls.map(([item]) => item)).toEqual([next, next]);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(warn.mock.calls.every(([error]) => !error)).toBe(true);
    await session.refresh();
    expect(syncProject).toHaveBeenLastCalledWith('new', viewScope(next));
  }
);
it('重试不使用错误差量，手动读取取消重复通知，切换失败时恢复遗漏的同步', async () => {
  vi.useFakeTimers();
  const { session, state, syncProject, publish, warn } = await fixture();
  syncProject
    .mockResolvedValueOnce({ state, version: 'base' })
    .mockResolvedValueOnce({ base: 'old', version: 'stale', fields: {}, rows: [] })
    .mockResolvedValue({ state, version: 'ready' });
  await session.refresh();
  await session.refresh();
  expect(warn.mock.calls.at(-1)?.[0]).toContain('版本');
  expect(publish).toHaveBeenCalledOnce();
  for (let i = 0; i < 250; i++) session.changed();
  expect(vi.getTimerCount()).toBe(1);
  await session.refresh();
  expect(syncProject).toHaveBeenLastCalledWith(undefined, viewScope(state));
  expect(warn).toHaveBeenLastCalledWith('');
  await vi.advanceTimersByTimeAsync(500);
  expect(syncProject).toHaveBeenCalledTimes(3);
  session.beginSwitch();
  expect(session.owns(state)).toBe(false);
  session.changed();
  await session.refresh();
  await vi.advanceTimersByTimeAsync(130);
  expect(syncProject).toHaveBeenCalledTimes(3);
  session.endSwitch();
  expect(session.owns(state)).toBe(true);
  await vi.advanceTimersByTimeAsync(120);
  expect(syncProject).toHaveBeenCalledTimes(4);
  expect(syncProject).toHaveBeenLastCalledWith(undefined, viewScope(state));
  session.changed();
  session.invalidate();
  expect(vi.getTimerCount()).toBe(0);
});
it('没有作品与关书后不读取，不会让前一本的提示出现在欢迎页', async () => {
  const { session, syncProject, state, publish, warn } = await fixture();
  const older = Promise.withResolvers<ProjectUpdate>();
  syncProject.mockReturnValueOnce(older.promise);
  const pending = session.refresh();
  session.setProject(null);
  expect(session.owns(state)).toBe(false);
  session.changed();
  await session.refresh();
  older.reject(new Error('已关闭'));
  await pending;
  expect(publish).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenLastCalledWith(null);
  expect(warn.mock.calls.map(([message]) => message)).toEqual(['']);
  expect(syncProject).toHaveBeenCalledOnce();
});
