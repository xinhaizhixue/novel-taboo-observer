import type { AgentTaskRecord, ReviewReport } from '../../src/shared/types.js';
import { hashText } from './utils.js';

/** A timeout is a failure even if we can prove that the first pass finished.
 * Bind the validated text to its report, source versions and writer. Never
 * recover a first pass from a summary or a partial stream. */
export function firstReadingDigest(report: ReviewReport) {
  return hashText(JSON.stringify([
    report.id, report.taskId, report.sourceWriterTaskId, report.scope, report.primaryFile,
    report.sources.map(x => [x.filePath, x.hash, !!x.referenceOnly]), report.coldReading,
  ]));
}

export function matchesSavedReading(report: ReviewReport, task?: AgentTaskRecord) {
  return report.status !== 'failed' ||
    (!!report.coldReading && !!task?.coldReadAfterTimeout &&
      task.coldReadAfterTimeout === firstReadingDigest(report));
}
