import { readingFixture } from './reading-fixture';
import { it, expect } from 'vitest';
import { planReview, reviewGroup } from '../src/shared/review-plan';
import type { ProjectFile, ReviewReport } from '../src/shared/types';
const files = Array.from(
  { length: 11 },
  (_, i) =>
    ({
      path: 'manuscript/' + (i < 6 ? '一' : '二') + '卷/第' + (i + 1) + '章.md',
      category: 'manuscript',
      hash: 'x',
      bodyCharacters: i === 1 ? 0 : 3000,
      size: 9000,
    } as ProjectFile)
);
it('分卷不会带上其他卷，空章不冒充已读，全书检查跨卷首尾有重叠', () => {
  const one = planReview(files, [], 3, 'manuscript/一卷');
  expect(one.chapters).toBe(5);
  expect(one.empty).toEqual([files[1].path]);
  expect(one.groups.length).toBe(2);
  const all = planReview(files, [], 3);
  for (let i = 1; i < all.groups.length; i++) expect(all.groups[i][0]).toBe(all.groups[i - 1].at(-1));
  expect(new Set(all.groups.flat()).size).toBe(10);
  expect(reviewGroup(files, files[2].path, 2)).toEqual([files[0].path, files[2].path]);
});
it('继续检查跳过完整且相同的组，有新意见也算读过，过期、少读、失败及新缺口均须再次检查', () => {
  const one = planReview(files, [], 4);
  const report: ReviewReport = {
    ...readingFixture(one.groups[0], 'x'),
    status: 'findings',
    commentIds: ['pending'],
    createdAt: '1',
  };
  expect(planReview(files, [report], 4).remaining).toEqual(one.groups.slice(1));
  for (const patch of [{ stale: true }, { status: 'failed' as const }, { sources: report.sources.slice(1) }])
    expect(planReview(files, [{ ...report, ...patch }], 4).remaining).toEqual(one.groups);
  expect(planReview(files, [report, { ...report, createdAt: '2', status: 'incomplete' }], 4).remaining).toEqual(
    one.groups
  );
});
it('特长章节不会让批次滞留原地', () => {
  const result = planReview(
    files.map((file) => ({ ...file, bodyCharacters: 30000, size: 90000 })),
    [],
    3
  );
  expect(result.groups.length).toBe(files.length);
  expect(result.overBudget).toHaveLength(files.length - 1);
});

it('按正文快照的实际字符数规划，两章中文长稿可合读，不能按字节拆开', () => {
  const cn = files.slice(2, 4).map((f) => ({ ...f, bodyCharacters: 16_000, textLength: 17_000, size: 51_000 }));
  expect(planReview(cn, [], 5).groups).toEqual([cn.map((f) => f.path)]);
  expect(planReview(cn, [], 5).overBudget).toEqual([]);
  const big = cn.map((f) => ({ ...f, textLength: 26_000 }));
  expect(reviewGroup(big, big[1].path, 3)).toEqual([big[1].path]);
  expect(planReview(big, [], 5).groups).toEqual(big.map((f) => [f.path]));
});

it('分卷与全书区分缺少有效审阅、更新设定和普通笔记，不因选择复查打乱原章序或重复收费', () => {
  const first = 'manuscript/一卷';
  const { groups } = planReview(files, [], 3, first);
  const reports = groups.map((group, i) => ({
    ...readingFixture(group, 'x'),
    changedMaterials: [i ? 'planning/工作记录.md' : 'story://facts'],
  }));
  const plan = planReview(files, reports, 3, first);
  expect(plan.changed).toEqual([groups[0]]);
  expect(plan.remaining).toEqual([]);
  expect(planReview(files, reports, 3, first, true).remaining).toEqual([groups[0]]);
  const stale = files.map((file, i) => (i ? file : { ...file, hash: 'changed' }));
  expect(planReview(stale, reports, 3, first)).toMatchObject({ remaining: [groups[0]], changed: [] });
  const old = readingFixture(groups[1], 'x');
  old.sources.push({ filePath: files[0].path, hash: 'too-old', referenceOnly: true });
  expect(planReview(files, [reports[0], old], 3, first, true).remaining).toEqual(groups);
});

it('已完成两遍仍有缺口的分组单独列出，继续先读未读组，勾选才重读，不计入完整覆盖', () => {
  const groups = planReview(files, [], 3).groups;
  expect(groups[0][0]).toBe(files[0].path);
  const report: ReviewReport = {
    ...readingFixture(groups[0], 'x'),
    batchId: 'r',
    status: 'incomplete',
    gaps: ['依据仍有歧义'],
  };
  const plan = planReview(files, [report], 3);
  const retry = {
    ...report,
    id: 'retry',
    batchId: undefined,
    reusedReadingId: report.id,
    createdAt: report.createdAt + '1',
  };
  expect(planReview(files, [report, retry], 3).incomplete).toEqual([groups[0]]);
  expect(planReview(files, [retry], 3).incomplete).toEqual([]);
  expect(planReview(files, [{ ...report, sources: [] }, retry], 3).incomplete).toEqual([]);
  expect(plan.incomplete).toEqual([groups[0]]);
  expect(plan.remaining).toEqual(groups.slice(1));
  expect(plan.changed).toEqual([]);
  expect(planReview(files, [report], 3, undefined, true).remaining).toEqual(groups.slice(1));
  expect(planReview(files, [report], 3, undefined, false, true).remaining).toEqual(groups);
  for (const patch of [
    { status: 'cancelled' as const },
    { status: 'failed' as const },
    { coldReading: undefined },
    { stale: true },
    { batchId: undefined },
    { assessments: [] },
    { completedAt: undefined },
  ])
    expect(planReview(files, [{ ...report, ...patch }], 3)).toMatchObject({
      remaining: groups,
      incomplete: [],
    });
  const revised = files.map((file, i) => (i ? file : { ...file, hash: 'new' }));
  expect(planReview(revised, [report], 3)).toMatchObject({ remaining: groups, incomplete: [] });
});
