import { revisedPlan } from './attempts.js';
import type { MaterialChoice, PreviewIntent, ProjectState } from './types.js';

type Origin = Pick<
  PreviewIntent,
  'parentRunId' | 'creativeTaskId' | 'readingRef' | 'authorReviewId' | 'commentIds'
>;

/** Only exclusions pass to a related task. A retry uses the latest actual
 * selection, not an older report that the author has already reconsidered. */
export function linkedExclusions(
  state: Pick<ProjectState, 'manifest' | 'agentTasks' | 'tasks' | 'reviews'>,
  origin: Origin
) {
  const ids = new Set<string>();
  const task = origin.creativeTaskId && state.tasks.find((row) => row.id === origin.creativeTaskId);
  if (origin.parentRunId) ids.add(origin.parentRunId);
  else if (task && task.latestRunId && !revisedPlan(task)) ids.add(task.latestRunId);
  else if (origin.readingRef) ids.add(origin.readingRef.runId);
  else if (origin.authorReviewId || origin.commentIds?.length) {
    const comments = new Set(origin.commentIds);
    for (const report of state.reviews ?? []) {
      if (!report.sourceWriterTaskId || report.stale) continue;
      if (
        origin.authorReviewId === report.id ||
        report.commentIds.some((id) => comments.has(id)) ||
        report.rechecks?.some((check) => comments.has(check.commentId))
      )
        ids.add(report.sourceWriterTaskId);
    }
  }
  if (!ids.size) return;
  const excluded = new Map<string, MaterialChoice>();
  const facts = new Set<string>();
  for (const run of state.agentTasks) {
    if (!ids.has(run.id) || run.workId !== state.manifest.activeWorkId || run.retiredScope || run.allowNetwork)
      continue;
    for (const { kind, source, included } of run.materialChoices ?? []) {
      if (!included && kind !== 'author-note' && kind !== 'reading-advice')
        excluded.set(kind + ':' + source, { kind, source, included: false });
    }
    for (const id of run.omittedFactIds ?? []) facts.add(id);
  }
  if (excluded.size || facts.size)
    return {
      choices: [...excluded.values()],
      omittedFactIds: facts.size ? [...facts] : undefined,
      notes: [],
      changed: false,
    };
}
