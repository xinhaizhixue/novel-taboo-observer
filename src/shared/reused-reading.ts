import type { AgentTaskRecord, ObserverComment, ReviewReport } from './types.js';
import { primarySources } from './review-state.js';
import { commentNeedsAction } from './comments.js';

// A completed reply with gaps can still contain valid, located objections.
// Only carry its own outstanding notes. A reference or a different task is
// never a source of additional requests. Decisions stay with the author.
export function sameDraftQuestions(report: ReviewReport, comments: ObserverComment[]) {
  if (report.status !== 'incomplete' || report.stale || report.orderChanged || report.sourceRemoved) return [];
  const ids = new Set(report.commentIds);
  const versions = new Map(primarySources(report).map((row) => [row.filePath, row.hash]));
  return comments.filter((row) =>
    ids.has(row.id) && row.taskId === report.taskId && row.status !== 'stale' &&
    !!row.anchor.snapshotHash && row.anchor.snapshotHash === versions.get(row.anchor.filePath) &&
    commentNeedsAction(row)
  );
}

// Only the independent, manuscript-only pass is portable to a fresh review.
// A no-output timeout in pass two can only carry its proven first pass.
// Never reuse a failed first call, a synthetic result or a previous reuse.
export function reusableReading(
  report: ReviewReport | undefined,
  reader: AgentTaskRecord | undefined,
  workId?: string
) {
  const timeout = report?.status === 'failed' && reader?.state === 'failed' &&
    !!reader.coldReadAfterTimeout && !reader.changedFiles?.length &&
    !report.recheckTargets?.length && !reader.finalMessage?.trim();
  if (
    !report ||
    (!timeout && report.status !== 'incomplete') ||
    report.protocolVersion !== 4 ||
    report.windowing !== 'prose-v1' ||
    !report.completedAt ||
    report.stale ||
    report.orderChanged ||
    report.sourceRemoved ||
    report.omittedPaths.length ||
    report.reusedReadingId ||
    report.reuseBlocked ||
    !report.coldReading ||
    !reader ||
    reader.id !== report.taskId ||
    reader.role !== 'observer' ||
    (!timeout && reader.state !== 'completed') ||
    !reader.endedAt ||
    !workId ||
    reader.workId !== workId ||
    reader.reusedReadingId ||
    reader.retiredScope ||
    reader.removedFiles?.length ||
    !reader.promptVersion ||
    reader.calls?.length !== 2 ||
    reader.calls[0].phase !== '独立阅读' ||
    reader.calls[1].phase !== '依据复核' ||
    reader.calls.some((c) => !c.endedAt || !c.startedAt || !c.promptCharacters)
  )
    return false;
  const primaries = primarySources(report);
  if (
    !primaries.length ||
    primaries.length !== report.coldReading.readings.length ||
    !primaries.some((row) => row.filePath === report.primaryFile && row.hash === reader.snapshotHash)
  )
    return false;
  return primaries.every(
    (row) =>
      row.hash &&
      reader.scope?.includes(row.filePath) &&
      report.coldReading!.readings.some((r) => r.filePath === row.filePath) &&
      reader.materialSummary?.some((m) => m.source === row.filePath && m.hash === row.hash && !m.truncated)
  );
}

export function sameReadingScope(
  before: ReviewReport,
  after: Pick<ReviewReport, 'scope' | 'primaryFile' | 'sources' | 'sourceWriterTaskId' | 'earlierReference'>
) {
  const sources = after.sources.filter((row) => !row.referenceOnly);
  const origin = primarySources(before);
  return (
    before.scope === after.scope &&
    before.primaryFile === after.primaryFile &&
    before.earlierReference === after.earlierReference &&
    (!before.earlierReference || before.sources.some((ref) => ref.referenceOnly && ref.hash &&
      ref.filePath === before.earlierReference && after.sources.some((row) =>
        row.referenceOnly && row.filePath === ref.filePath && row.hash === ref.hash))) &&
    before.sourceWriterTaskId === after.sourceWriterTaskId &&
    sources.length === origin.length &&
    origin.every((source, i) => source.filePath === sources[i].filePath && source.hash === sources[i].hash)
  );
}
