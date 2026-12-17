import type { AgentTaskRecord, ReviewReport } from './types.js';
import { primarySources } from './review-state.js';

// Only the independent, manuscript-only pass is portable to a fresh review.
// Failed calls, synthetic results, and chains of prior reuses are excluded.
export function reusableReading(
  report: ReviewReport | undefined,
  reader: AgentTaskRecord | undefined,
  workId?: string
) {
  if (
    !report ||
    report.status !== 'incomplete' ||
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
    reader.state !== 'completed' ||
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
  after: Pick<ReviewReport, 'scope' | 'primaryFile' | 'sources' | 'sourceWriterTaskId'>
) {
  const sources = after.sources.filter((row) => !row.referenceOnly);
  const origin = primarySources(before);
  return (
    before.scope === after.scope &&
    before.primaryFile === after.primaryFile &&
    before.sourceWriterTaskId === after.sourceWriterTaskId &&
    sources.length === origin.length &&
    origin.every((source, i) => source.filePath === sources[i].filePath && source.hash === sources[i].hash)
  );
}
