import { it, expect } from 'vitest';
import { currentLocations } from '../electron/main/relocation.js';
import { eventBelongsToWork } from '../src/shared/work-scope.js';
import type { NovelEvent, ProjectManifest } from '../src/shared/types.js';

const works = ['work-1', 'work-2'].map((id) => ({
  id,
  title: id,
  manuscriptRoot: 'manuscript/' + id,
  status: 'serializing' as const,
}));
const book = (activeWorkId = 'work-1') =>
  ({ kind: 'series', projectId: 'a', works, activeWorkId } as ProjectManifest);
const a = 'manuscript/work-1/一.md',
  b = 'manuscript/work-2/二.md';
const row = (payload: unknown, workId?: string, type = 'task.upsert') =>
  ({ id: 'evt', createdAt: '2026', workId, type, payload, source: 'author' } as NovelEvent);

it('分部标记不能覆盖正文、只读资料、证据和任务材料中的实际边界', () => {
  for (const payload of [
    { links: [a], readPaths: ['planning/work-2/提纲.md'] },
    { writePaths: [b] },
    { scope: [a, b] },
    { primaryFile: a, sources: [{ filePath: a }, { filePath: b, referenceOnly: true }] },
    { anchor: { filePath: b } },
    { passage: { filePath: b } },
    { followUp: { links: [a, b] } },
    { change: { sourcePaths: ['research/work-2/证据.txt'] } },
    { chapterReadings: [{ filePath: a, evidence: [{ filePath: b }] }] },
    { links: [a], materialSummary: [{ source: b }] },
    { contextSources: [b] },
    { links: [a], workId: 'work-2' },
    { links: ['manuscript/work-1/../work-2/二.md'] },
  ]) {
    expect(eventBelongsToWork(book(), row(payload, 'work-1')), JSON.stringify(payload)).toBe(false);
  }
  expect(
    eventBelongsToWork(book(), row({ writePaths: [a], readPaths: ['canon/共享.md'], objective: b }, 'work-1'))
  ).toBe(true);
  expect(eventBelongsToWork(book(), row({ scope: [a], startHashes: { [a]: 'x', [b]: 'y' } }, 'work-1'))).toBe(
    true
  );
});

it('旧记录按来源识别，纯共享或无来源历史不复制到每一部', () => {
  const other = book('work-2');
  expect(eventBelongsToWork(other, row({ readPaths: [b] }))).toBe(true);
  expect(eventBelongsToWork(other, row({ links: ['planning/work-2/卷纲.md'] }))).toBe(true);
  expect(eventBelongsToWork(other, row({ links: ['canon/共享.md'] }))).toBe(false);
  expect(eventBelongsToWork(other, row({ level: 'series', links: ['canon/共享.md'] }))).toBe(true);
  expect(eventBelongsToWork(other, row({ level: 'series', evidence: [{ filePath: a }] }))).toBe(false);
  expect(eventBelongsToWork(other, row({ links: [b] }, 'work-1'))).toBe(false);
});

it('同一只读日志的投影可复用，换部、改名、追加及复用旧名时各自失效', () => {
  const target = 'manuscript/work-1/换名.md';
  const history = Object.freeze([
    row({ links: [a] }, 'work-1'),
    row({ links: [b] }, 'work-2'),
    row({ from: a, to: target }, 'work-1', 'file.moved'),
  ]);
  const projected = currentLocations(history, book());
  expect(projected[0].payload).toEqual({ links: [target] });
  expect(currentLocations(history, book())).toBe(projected);
  expect(currentLocations(history, book('work-2')).map((e) => e.payload)).toEqual([{ links: [b] }]);
  const appended = Object.freeze([...history, row({ links: [a] }, 'work-1')]);
  expect(currentLocations(appended, book()).at(-1)?.payload).toEqual({ links: [a] });
  expect(history[0].payload).toEqual({ links: [a] });
});

it('不相关章节保持共享，改名再恢复原名后仍需重选授权和重新核对篇序', () => {
  const other = 'manuscript/work-1/不动.md';
  const target = 'manuscript/work-1/移稿.md';
  const untouched = row({ anchor: { filePath: other, quote: a } }, 'work-1', 'comment.created');
  const task = row(
    { scope: [a], readPaths: [other], writePaths: [a], changedFiles: [a], startHashes: { [a]: 'before' } },
    'work-1',
    'agent.task'
  );
  const report = row(
    { scope: 'sequence', sources: [{ filePath: other }, { filePath: a }] },
    'work-1',
    'review.report'
  );
  const moved = row({ from: a, to: target }, 'work-1', 'file.moved');
  const history = Object.freeze([untouched, task, report, moved]);
  const changed = currentLocations(history, book());
  expect(changed[0]).toBe(untouched);
  expect(Object.isFrozen(changed[2].payload)).toBe(true);
  expect(changed[1].payload).toMatchObject({
    writePaths: [],
    retiredScope: { writePaths: [a] },
    startHashes: { [target]: 'before' },
  });
  expect(changed[2].payload).toEqual({
    scope: 'sequence',
    sources: [{ filePath: other }, { filePath: target }],
    orderChanged: true,
  });
  const back = currentLocations([...history, row({ from: target, to: a }, 'work-1', 'file.moved')], book());
  expect(back[1].payload).toMatchObject({
    writePaths: [],
    retiredScope: { writePaths: [a] },
    startHashes: { [a]: 'before' },
  });
  expect(back[2].payload).toMatchObject({ orderChanged: true });
  expect(task.payload).toMatchObject({ writePaths: [a] });
  expect(report.payload).not.toHaveProperty('orderChanged');
});

it('旧任务只投影本部文件改动和核对版本，改名跟随，保留原始日志', () => {
  const target = 'manuscript/work-1/新名.md';
  const hashes = { [a]: 'current', [b]: 'other', 'AGENTS.md': 'system' };
  const run = row(
    {
      scope: [a],
      startHashes: hashes,
      deliveryHashes: hashes,
      inspectedVersions: hashes,
      changedFiles: [a, b],
      concurrentAgentFiles: [b],
      concurrentAuthorFiles: ['AGENTS.md'],
      verifiedTextFiles: [{ path: a }, { path: b }],
    },
    'work-1',
    'agent.task'
  );
  for (const rename of [false, true]) {
    const current = rename ? target : a;
    const events = rename ? [run, row({ from: a, to: target }, 'work-1', 'file.moved')] : [run];
    const view = currentLocations(events, book());
    expect(view[0].payload).toMatchObject({
      startHashes: { [current]: 'current' },
      deliveryHashes: { [current]: 'current' },
      inspectedVersions: { [current]: 'current' },
      changedFiles: [current],
      verifiedTextFiles: [{ path: current }],
      concurrentAgentFiles: [],
      concurrentAuthorFiles: [],
    });
    expect(JSON.stringify(view)).not.toContain('work-2/');
    expect(JSON.stringify(view)).not.toContain('AGENTS.md');
    expect(run.payload).toMatchObject({ changedFiles: [a, b], inspectedVersions: hashes });
  }
});

it('跨章主引文、旁证与初读复核依据同源校验，移动后保留原句，跨部失效', () => {
  const renamed = 'manuscript/work-1/卷一/窗.md';
  const other = 'manuscript/work-1/门.md';
  const oldEvidence = { filePath: a, quote: a };
  for (const field of ['commentSources', 'coldResolutions', 'unanchored']) {
    const payload = { primaryFile: other, [field]: [{ filePath: a, quote: '原句', evidence: [oldEvidence] }] };
    const history = Object.freeze([
      row(payload, 'work-1', 'review.report'),
      row({ from: a, to: renamed }, 'work-1', 'file.moved'),
    ]);
    expect(currentLocations(history, book())[0].payload, field).toMatchObject({
      [field]: [{ filePath: renamed, quote: '原句', evidence: [{ filePath: renamed, quote: a }] }],
    });
    expect(oldEvidence.filePath).toBe(a);
    const invalid = { primaryFile: other, [field]: [{ filePath: a, evidence: [{ filePath: b }] }] };
    expect(eventBelongsToWork(book(), row(invalid, 'work-1', 'review.report')), field).toBe(false);
  }
});

it('同名新稿改名不会劫持回收站的原稿和状态标记，恢复后跟随原稿的后续移动', () => {
  const move = (from: string, to: string) => row({ from, to }, 'work-1', 'file.moved');
  const note = (id: string) =>
    row({ id, status: 'stale', anchor: { filePath: a } }, 'work-1', 'comment.updated');
  const first = { id: 'a', filePaths: [a], originalPath: a };
  const tx = (index: number) => ({ id: 'trash', size: 2, index });
  const b1 = 'manuscript/work-1/另起一章.md',
    c = 'manuscript/work-1/恢复再改.md';
  const changes = [
    row(
      { scope: 'chapter', primaryFile: a, sources: [{ filePath: a, hash: 'same' }] },
      'work-1',
      'review.report'
    ),
    { ...row(first, 'work-1', 'file.trashed'), transaction: tx(0) },
    { ...note('original'), transaction: tx(1) },
    note('new'),
    move(a, b1),
  ];
  const removed = currentLocations(changes, book());
  expect(removed[0].payload).toMatchObject({ primaryFile: a, sourceRemoved: true });
  expect(removed[2].payload).toMatchObject({ anchor: { filePath: a } });
  expect(removed[3].payload).toMatchObject({ anchor: { filePath: b1 } });
  const after = currentLocations([...changes, row(first, 'work-1', 'file.restored'), move(a, c)], book());
  expect(after[0].payload).toMatchObject({ primaryFile: c });
  expect(after[0].payload).not.toHaveProperty('sourceRemoved');
  expect(after[2].payload).toMatchObject({ anchor: { filePath: c } });
  expect(after[3].payload).toMatchObject({ anchor: { filePath: b1 } });
});
