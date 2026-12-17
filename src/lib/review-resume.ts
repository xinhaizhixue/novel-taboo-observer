import { fitWindow, volumeOf } from '../shared/review-plan';
import { isFullReading, primarySources, revisedBasis } from '../shared/review-state';
import type { BatchProgress, ProjectFile, ReviewReport } from '../shared/types';

export function batchControl(progress: BatchProgress, boundary: boolean) {
  const group = { batchId: progress.id, done: progress.done };
  return boundary
    ? { ...group, action: 'boundary' as const, enabled: !progress.pauseAtBoundary }
    : { ...group, action: 'pause' as const };
}

// Restore only the last grouping, never a list of authorised chapters or a choice
// to spend more on changed materials. The live plan is rebuilt on the review page.
export function reviewResume(files: ProjectFile[], newestFirst: ReviewReport[], progress?: BatchProgress) {
  if (progress && (progress.status === 'running' || (progress.status === 'finished' && !progress.gaps))) return;
  const report = newestFirst.find((row) => row.batchId);
  const grouping = progress ?? report?.batchPlan;
  if (!grouping || !grouping.window || grouping.window !== fitWindow(grouping.window)) return;
  if (!progress) {
    const plan = report?.batchPlan;
    if (
      !report ||
      !plan ||
      report.sourceRemoved ||
      report.orderChanged ||
      !Number.isSafeInteger(plan.total) ||
      !Number.isSafeInteger(plan.ordinal) ||
      plan.ordinal < 1 ||
      plan.ordinal > plan.total
    )
      return;
    if (plan.ordinal === plan.total && isFullReading(report) && !revisedBasis(report)) return;
    if (plan.volume && primarySources(report).some((s) => volumeOf(s.filePath) !== plan.volume)) return;
  }
  const volume = grouping.volume;
  if (volume !== undefined && (!volume || typeof volume !== 'string')) return;
  const first = files.find(
    (f) => f.category === 'manuscript' && (volume === undefined || volumeOf(f.path) === volume)
  );
  if (!first) return;
  return { volume, first: first.path, window: grouping.window };
}
