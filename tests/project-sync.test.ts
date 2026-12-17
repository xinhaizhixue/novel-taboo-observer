import { it, expect } from 'vitest';
import { applyProjectUpdate, ProjectUpdates } from '../src/shared/project-sync.js';
import type { ProjectState } from '../src/shared/types.js';

function state() {
  return {
    root: '/test',
    manifest: { projectId: 'book', kind: 'series', activeWorkId: 'work-1' },
    files: [
      { path: '甲', hash: '1' },
      { path: '乙', hash: '2' },
    ],
    tasks: [],
    dataWarnings: [],
    reviewProgress: { status: 'running' },
    comments: Array.from({ length: 1000 }, (_, i) => ({
      id: String(i),
      anchor: { filePath: '甲', start: i },
      summary: '待核对',
      messages: [{ body: '原文' }],
    })),
  } as unknown as ProjectState;
}
it('稳定刷新不会替换编辑器依赖，千条意见里只发送位置有改动的一条，空白和移除均可同步', () => {
  const sender = new ProjectUpdates('a');
  const first = applyProjectUpdate(undefined, structuredClone(sender.next(state())));
  const stable = applyProjectUpdate(first, structuredClone(sender.next(state(), first.version)));
  expect(first.state).toBe(stable.state);
  const edited = state();
  edited.comments[515].anchor.start = 11;
  edited.comments[515].messages[0].body = '';
  edited.files.reverse();
  edited.dataWarnings.push('外部写入');
  edited.reviewProgress = undefined;
  const patch = structuredClone(sender.next(edited, stable.version));
  expect(JSON.stringify(patch).length).toBeLessThan(600);
  const next = applyProjectUpdate(stable, patch);
  expect(next.state).toEqual(edited);
  expect(next.state.comments[516]).toBe(first.state.comments[516]);
  expect(first.state.comments[515].anchor.start).toBe(515);
  expect(next.state.tasks).toBe(first.state.tasks);
  const cleared = { ...edited, comments: [], files: edited.files.slice(0, 1), dataWarnings: [] };
  expect(applyProjectUpdate(next, structuredClone(sender.next(cleared, next.version))).state).toEqual(cleared);
});
it('错过刷新、切换根目录或分部、重启时只允许完整重建，旧响应不能覆盖新进度', () => {
  const sender = new ProjectUpdates('b');
  const first = applyProjectUpdate(undefined, sender.next(state()));
  const ignored = sender.next(state(), first.version);
  const later = sender.next(state(), first.version);
  expect(later).toHaveProperty('state');
  expect(() => applyProjectUpdate(applyProjectUpdate(first, later), ignored)).toThrow(/版本/);
  const other = state();
  other.manifest.activeWorkId = 'work-2';
  const changed = sender.next(other, later.version);
  expect(changed).toHaveProperty('state');
  const moved = sender.next({ ...other, root: '/another' }, changed.version);
  expect(moved).toHaveProperty('state');
  sender.clear();
  expect(sender.next({ ...other, root: '/another' }, moved.version)).toHaveProperty('state');
  expect(new ProjectUpdates('c').next(state(), first.version)).toHaveProperty('state');
});
it('删除、新增和排序连续变化时可由任意最近完整版本重建', () => {
  const sender = new ProjectUpdates('c');
  const original = state();
  let prior = applyProjectUpdate(undefined, structuredClone(sender.next(original)));
  for (let i = 0; i < 12; i++) {
    const updated = { ...original, comments: original.comments.slice(i * 6, 750 + i).reverse(), reviews: [] };
    if (i % 3 === 0) updated.comments.unshift(original.comments[920]);
    const fresh = applyProjectUpdate(prior, structuredClone(sender.next(updated, prior.version)));
    expect(fresh.state).toEqual(updated);
    prior = fresh;
  }
});
