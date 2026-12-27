import { readingGap } from './review-proof.js';
import type { ReviewReport } from './types.js';

export function primarySources(report: ReviewReport) {
  return report.sources.filter((item) => !item.referenceOnly);
}

// A failed launch can have an intended scope without any actual reading.
// Keep the failure visible until a new attempt supersedes it, never use it as evidence.
export function readingPaths(report: ReviewReport) {
  // A local check can fail before invoking an assistant. It never replaces
  // an existing full reading on the same draft.
  if (report.attemptedCheck === 'changes' || report.attemptedCheck === 'reader') return [];
  const paths = primarySources(report).map((source) => source.filePath);
  if (paths.length) return paths;
  if (report.scope === 'sequence' && report.requestedPaths?.length) return report.requestedPaths;
  return report.primaryFile ? [report.primaryFile] : [];
}

/** Latest attempt wins. A newer gap or objection must not inherit a green result. */
export function currentReport(reports: ReviewReport[], file: string, writerId?: string) {
  return reports.reduce<ReviewReport | undefined>((chosen, report) => {
    if (
      report.stale ||
      (writerId && writerId !== report.sourceWriterTaskId) ||
      !readingPaths(report).includes(file)
    )
      return chosen;
    return !chosen || chosen.createdAt <= report.createdAt ? report : chosen;
  }, undefined);
}

// Working notes can change while the author drafts. Canon and confirmed
// directions affect how to interpret the text and need a fresh decision.
// Adjusting the plan does not invalidate an existing reading of the same text.
export const DIRECTIONS_MATERIAL = 'story://directions';
export const STORY_FACTS_MATERIAL = 'story://facts';
export const bindingMaterial = (source: string) =>
  /^(?:canon|decisions)\//.test(source) || source === '.novel/manifest.json' || source === STORY_FACTS_MATERIAL;
export function revisedBasis(report?: ReviewReport) {
  return !!report?.changedMaterials?.some(bindingMaterial);
}

export function isFullReading(report?: ReviewReport) {
  return Boolean(
    report && !report.stale && ['clear', 'findings'].includes(report.status) && !readingGap(report)
  );
}

export function writerReviewOutcome(writerId: string, changedFiles: string[], reports: ReviewReport[]) {
  const missing = changedFiles.filter((file) => {
    const report = currentReport(reports, file, writerId);
    return (
      !isFullReading(report) ||
      revisedBasis(report) ||
      report?.status !== 'clear' ||
      report.taskAlignment?.status !== 'met'
    );
  });
  return { complete: changedFiles.length > 0 && !missing.length, missing };
}

export function latestReadingByChapter(reports: ReviewReport[]) {
  const index = new Map<string, ReviewReport>();
  for (const report of reports) {
    if (report.stale) continue;
    for (const file of readingPaths(report)) {
      const latest = index.get(file);
      if (!latest || latest.createdAt <= report.createdAt) index.set(file, report);
    }
  }
  return index;
}

// Reading history only. Never substitute it for a later failed or in-flight
// attempt when checking delivery, planning a retry or deciding on a draft.
export function previousReadings(
  reports: ReviewReport[],
  latest: ReadonlyMap<string, ReviewReport>,
  evidence: ReturnType<typeof readingCoverage>
) {
  const behind = new Map<string, ReviewReport>();
  const gaps = new Set<string>();
  for (const [file, report] of latest)
    if (evidence(report) === 'missing') gaps.add(file);
  if (!gaps.size) return behind;
  for (const report of reports) {
    if (report.stale || report.orderChanged || report.sourceRemoved ||
        (report.status !== 'clear' && report.status !== 'findings')) continue;
    for (const source of report.sources) {
      const file = source.filePath;
      if (source.referenceOnly || !gaps.has(file) || latest.get(file)!.createdAt <= report.createdAt ||
          (behind.get(file)?.createdAt ?? '') >= report.createdAt) continue;
      if (evidence(report) === 'current') behind.set(file, report);
    }
  }
  return behind;
}

/** Author-facing coverage is versioned independently from the fact that an
 * assistant once read a draft. Resolve long joint readings only once. */
export function readingCoverage(
  files: ReadonlyArray<Pick<import('./types.js').ProjectFile, 'path' | 'hash' | 'unreadable'>>
) {
  const versions = new Map(files.filter((file) => !file.unreadable).map((file) => [file.path, file.hash]));
  const checked = new Map<ReviewReport, 'current' | 'changed' | 'missing'>();
  return (report?: ReviewReport) => {
    if (!report) return 'missing' as const;
    const known = checked.get(report);
    if (known) return known;
    const status =
      !isFullReading(report) ||
      report.sources.some((row) => !row.hash || versions.get(row.filePath) !== row.hash)
        ? 'missing'
        : revisedBasis(report)
        ? 'changed'
        : 'current';
    checked.set(report, status);
    return status;
  };
}
