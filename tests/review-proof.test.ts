import { expect, it } from 'vitest';
import { readingFixture } from './reading-fixture';
import { isFullReading, latestReadingByChapter, currentReport, readingCoverage, previousReadings } from '../src/shared/review-state';
import type { ReviewReport } from '../src/shared/types';
const file = 'manuscript/1.md';
const next = 'manuscript/2.md';
const report = () => ({ ...readingFixture([file, next]), sourceWriterTaskId: 'writer' });
const changes: [string, (row: ReviewReport) => void][] = [
  ['前代协议', (row) => (row.protocolVersion = 3)],
  ['少了完成时间', (row) => delete row.completedAt],
  ['完全没有初读', (row) => (row.coldReading = { readings: [] })],
  ['缺一章初读', (row) => row.coldReading!.readings.pop()],
  ['缺场景记录', (row) => delete row.coldReading!.readings[0].sceneTrace],
  ['两章重复', (row) => (row.sources[1].filePath = file)],
  ['只剩参考资料', (row) => row.sources.forEach((s) => (s.referenceOnly = true))],
  ['主读章节不在范围', (row) => (row.primaryFile = 'manuscript/3.md')],
  ['跨章顺序已变', (row) => (row.orderChanged = true)],
  ['推想字段不能混入任意对象', (row) => Object.assign(row.coldReading!.readings[0].sceneTrace![0], { readerInference: {} })],
  ['缺逐章证据', (row) => row.chapterReadings!.pop()],
  ['缺对话判断', (row) => row.assessments.splice(1, 1)],
  ['重复判断同一维度', (row) => (row.assessments[1] = row.assessments[0])],
  [
    '跨章没有对照',
    (row) =>
      (row.assessments.find((a) => a.dimension === 'pacing')!.evidence = [{ filePath: file, quote: '开门' }]),
  ],
  ['资料不足', (row) => (row.assessments[1].status = 'insufficient')],
  ['问题与无意见相矛盾', (row) => (row.assessments[1].status = 'issues')],
  ['交付要求缺少判断', (row) => delete row.taskAlignment],
  [
    '没有核对另一交付',
    (row) => {
      row.alignmentPaths = [file, next];
      row.taskAlignment!.evidence = [{ filePath: file, quote: '开门' }];
    },
  ],
  [
    '复查只给旧意见没有结论',
    (row) =>
      (row.recheckTargets = [
        { filePath: file, version: '1', commentId: 'c', quote: '门', summary: '原意', suggestion: '保留' },
      ]),
  ],
  [
    '遗漏未定位意见',
    (row) => (row.unanchored = [{ filePath: file, quote: '开门', summary: '质疑', reason: '重复' }]),
  ],
];
it('完整报告有意见也能证明已经读过，作者仍需决定', () => {
  expect(isFullReading(report())).toBe(true);
  expect(isFullReading({ ...report(), commentIds: ['c'], status: 'findings' })).toBe(true);
});
it.each(changes)('%s 不能算作完整阅读', (_, change) => {
  const row = report();
  change(row);
  expect(isFullReading(row)).toBe(false);
});
it('无正文引文的失败也有明确范围，重试有结果时该失败进入历史', () => {
  const failed = { ...report(), id: 'gap', status: 'failed', sources: [], createdAt: '4' } as ReviewReport;
  expect(latestReadingByChapter([report(), failed]).get(file)?.id).toBe('gap');
  expect(currentReport([report(), failed], next, 'writer')?.id).toBe('gap');
  const later = { ...report(), id: 'new', createdAt: '5' };
  expect(latestReadingByChapter([failed, later]).get(file)?.id).toBe('new');
});
it('连读中断只回看可核实的同版主读，不把旧读证挪给新一轮', () => {
  const gap = { ...report(), id: 'gap', status: 'failed' as const, createdAt: '8' };
  const old = readingFixture([file]);
  old.sources.unshift({ filePath: next, hash: 'current', referenceOnly: true });
  const later = { ...old, id: 'recent', createdAt: '5' };
  const versions = [file, next].map(path => ({ path, hash: 'current' }));
  function back(rows: ReviewReport[]) {
    const latest = latestReadingByChapter(rows);
    const map = previousReadings(rows, latest, readingCoverage(versions));
    expect(latest.get(file)).toBe(gap);
    return map;
  }
  expect([...back([later, gap, old])]).toEqual([[file, later]]);
  for (const update of [
    { stale: true }, { sourceRemoved: true }, { orderChanged: true }, { assessments: [] },
    { changedMaterials: ['canon/family.md'] }, { createdAt: '8' }
  ]) expect(back([{ ...old, ...update }, gap]).size).toBe(0);
  versions[1].hash = 'moved';
  expect(back([old, gap]).size).toBe(0);
  const fresh = { ...old, id: 'new', createdAt: '9' };
  const data = [old, gap, fresh];
  expect(previousReadings(data, latestReadingByChapter(data), readingCoverage(versions)).size).toBe(0);
});
