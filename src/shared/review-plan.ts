import type { ProjectFile, ReviewReport, AgentTaskRecord } from './types.js';
import { sameReadingScope } from './reused-reading.js';
import { compareNaturalPath } from './natural-sort.js';
import { readingCoverage, primarySources, readingPaths } from './review-state.js';

export const REVIEW_BUDGET = 48_000;

export function reviewLength(file: ProjectFile) {
  if (file.unreadable) return Infinity;
  return file.textLength ?? Math.max(file.bodyCharacters ?? 0, Math.ceil(file.size / 2));
}

export function volumeOf(file: string) {
  return file.slice(0, file.lastIndexOf('/'));
}

export function fitWindow(value: number) {
  return Number.isFinite(value) ? Math.max(2, Math.min(5, Math.floor(value))) : 3;
}

export function reviewGroup(files: ProjectFile[], selected: string, size: number) {
  const prose = files
    .filter((file) => file.category === 'manuscript' && (file.bodyCharacters || file.unreadable))
    .sort((a, b) => compareNaturalPath(a.path, b.path));
  const index = prose.findIndex((file) => file.path === selected);
  if (index < 0) return [];
  let start = index,
    used = reviewLength(prose[index]);
  if (used > REVIEW_BUDGET) return [];
  while (start > 0 && index - start + 1 < size && used + reviewLength(prose[start - 1]) <= REVIEW_BUDGET) {
    start--;
    used += reviewLength(prose[start]);
  }
  return prose.slice(start, index + 1).map((file) => file.path);
}

export function excludedChapters(writer: Pick<AgentTaskRecord, 'materialChoices'>) {
  return new Set(
    writer.materialChoices?.filter((row) => row.kind === 'manuscript' && !row.included).map((row) => row.source)
  );
}

// Count the book's distinct existing chapters delivered for full reading.
// This measures cadence only. It says nothing about whether any review succeeded.
export function priorFullDeliveries(
  files: ProjectFile[],
  tasks: AgentTaskRecord[],
  workId: string | undefined,
  current?: AgentTaskRecord
) {
  const active = new Set(
    files
      .filter((file) => file.category === 'manuscript' && file.bodyCharacters && !file.unreadable)
      .map((file) => file.path)
  );
  const result = new Set<string>();
  const before = current?.endedAt ?? current?.startedAt;
  for (const task of tasks) {
    if (
      task.role !== 'writer' ||
      task.state !== 'completed' ||
      task.mode === 'baseline' ||
      (task.reviewAfter?.check ?? 'full') !== 'full' ||
      (workId && task.workId && task.workId !== workId)
    )
      continue;
    if (current && before) {
      const at = task.endedAt ?? task.startedAt;
      if (task.id === current.id || at > before || (at === before && task.id > current.id)) continue;
    }
    for (const path of task.changedFiles) if (active.has(path)) result.add(path);
  }
  return result;
}

export function shouldReadPreceding(prior: ReadonlySet<string>, paths: string[], interval: number) {
  if (!Number.isInteger(interval) || interval <= 0) return false;
  const fresh = new Set(paths.filter((path) => !prior.has(path)));
  return Math.floor((prior.size + fresh.size) / interval) > Math.floor(prior.size / interval);
}

// Adjacent changed chapters share a reading. An ordinary edit never turns an
// unselected chapter into a main target. Scheduled cross-chapter reading can
// include preceding chapters, within the displayed count and character budget.
export function deliveryGroups(
  files: ProjectFile[],
  changed: string[],
  sequence: boolean,
  requestedWindow = 5,
  excluded: ReadonlySet<string> = new Set()
) {
  const size = fitWindow(requestedWindow);
  const ordered = files
    .filter((file) => file.category === 'manuscript' && (file.bodyCharacters || file.unreadable))
    .sort((a, b) => compareNaturalPath(a.path, b.path));
  const targets = new Set(changed);
  const groups: string[][] = [];
  const tooLarge: string[] = [];
  let previousEnd = -1;
  for (let i = 0; i < ordered.length; i++) {
    const file = ordered[i];
    if (!targets.has(file.path)) continue;
    let begin = i,
      end = i,
      used = reviewLength(file);
    if (used > REVIEW_BUDGET) {
      tooLarge.push(file.path);
      continue;
    }
    while (end + 1 < ordered.length && end - i + 1 < size) {
      const next = ordered[end + 1];
      if (
        !targets.has(next.path) ||
        volumeOf(next.path) !== volumeOf(file.path) ||
        used + reviewLength(next) > REVIEW_BUDGET
      )
        break;
      end++;
      used += reviewLength(next);
    }
    if (sequence) {
      while (
        begin > previousEnd + 1 &&
        !excluded.has(ordered[begin - 1].path) &&
        end - begin + 1 < size &&
        used + reviewLength(ordered[begin - 1]) <= REVIEW_BUDGET
      ) {
        begin--;
        used += reviewLength(ordered[begin]);
      }
    }
    groups.push(ordered.slice(begin, end + 1).map((item) => item.path));
    i = previousEnd = end;
  }
  return { groups, tooLarge };
}

export function chapterPositions(files: ProjectFile[]) {
  return new Map(
    files
      .filter((f) => f.category === 'manuscript' && (f.bodyCharacters || f.unreadable))
      .sort((a, b) => compareNaturalPath(a.path, b.path))
      .flatMap((f, index) => (f.unreadable ? [] : [[f.path, index] as const]))
  );
}

export function continuousGroup(paths: string[], positions: Map<string, number>) {
  const first = positions.get(paths[0]);
  return first !== undefined && paths.every((file, i) => positions.get(file) === first + i);
}

export function sameGroup(report: ReviewReport, group: string[]) {
  const sources = primarySources(report);
  return sources.length === group.length && group.every((file, index) => sources[index]?.filePath === file);
}

/** Share one boundary chapter so each transition is read at least once. */
export function planReview(
  files: ProjectFile[],
  reports: ReviewReport[],
  requestedWindow: number,
  volume?: string,
  includeChanged = false,
  includeIncomplete = false
) {
  const chapters = files
    .filter((file) => file.category === 'manuscript' && (!volume || volumeOf(file.path) === volume))
    .sort((a, b) => compareNaturalPath(a.path, b.path));
  const unreadable = chapters.filter((file) => file.unreadable).map((file) => file.path);
  const empty = chapters.filter((file) => !file.bodyCharacters && !file.unreadable).map((file) => file.path);
  // An unreadable chapter breaks adjacency, unlike a heading without prose.
  const prose = chapters.filter((file) => file.bodyCharacters || file.unreadable);
  const window = fitWindow(requestedWindow);
  const groups: string[][] = [];
  const overBudget: string[] = [];
  const tooLarge: string[] = [];
  let position = 0;
  while (position < prose.length) {
    if (reviewLength(prose[position]) > REVIEW_BUDGET) {
      if (!prose[position].unreadable) tooLarge.push(prose[position].path);
      position++;
      continue;
    }
    let end = position;
    let used = 0;
    while (end < prose.length && end - position < window) {
      const file = prose[end];
      const size = reviewLength(file);
      if (size + used > REVIEW_BUDGET) break;
      used += size;
      end++;
    }
    const names = prose.slice(position, end).map((file) => file.path);
    if (end < prose.length && end - position === 1 && !prose[end].unreadable) overBudget.push(names[0]);
    groups.push(names);
    if (end === prose.length) break;
    // When the boundary chapter cannot fit beside the next chapter, revisiting
    // it alone would charge twice without reading a single new transition.
    if (end - position > 1 && reviewLength(prose[end - 1]) + reviewLength(prose[end]) > REVIEW_BUDGET) {
      if (!prose[end].unreadable) overBudget.push(prose[end - 1].path);
      position = end;
    } else position = Math.max(position + 1, end - 1);
  }
  const byId = new Map(reports.map((r) => [r.id, r]));
  const latest = new Map<string, ReviewReport>();
  for (const report of reports) {
    if (report.stale) continue;
    const key = JSON.stringify(readingPaths(report));
    const current = latest.get(key);
    if (!current || current.createdAt <= report.createdAt) latest.set(key, report);
  }
  const coverage = readingCoverage(files);
  const incomplete: string[][] = [];
  const versions = new Map(files.filter((row) => !row.unreadable).map((row) => [row.path, row.hash]));
  const changed: string[][] = [];
  const remaining = groups.filter((group) => {
    const report = latest.get(JSON.stringify(group));
    const status = coverage(report);
    // A completed attempt with unresolved evidence is neither coverage nor
    // an unstarted group. Don't charge for it again just to reach the next group.
    const origin = report?.reusedReadingId ? byId.get(report.reusedReadingId) : undefined;
    if (
      report &&
      (report.batchId || (origin?.batchId && !origin.stale && sameReadingScope(origin, report))) &&
      report.status === 'incomplete' &&
      report.completedAt &&
      report.coldReading &&
      report.assessments.length &&
      !report.orderChanged &&
      !report.sourceRemoved &&
      sameGroup(report, group) &&
      report.sources.every((row) => row.hash && versions.get(row.filePath) === row.hash)
    ) {
      incomplete.push(group);
      return includeIncomplete;
    }
    if (status === 'changed') {
      changed.push(group);
      return includeChanged;
    }
    return status === 'missing';
  });
  return {
    groups,
    remaining,
    incomplete,
    changed,
    empty,
    unreadable,
    overBudget,
    tooLarge,
    chapters: prose.length - unreadable.length,
  };
}
