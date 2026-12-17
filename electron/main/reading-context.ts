import { isFullReading, latestReadingByChapter } from '../../src/shared/review-state.js';
import type { ProjectState } from '../../src/shared/types.js';

/** Only the most recent verified reading can advise the next task. A
 * conclusion mixing future events with today's scene must not leak forward
 * through either a summary or an individual finding. */
export function readingObservations(
  state: Pick<ProjectState, 'reviews' | 'comments'>,
  targets: Set<string>,
  future: (path: string) => boolean
) {
  const current = latestReadingByChapter(state.reviews ?? []);
  const declined = new Set(
    state.comments.filter((c) => ['rejected', 'intentional', 'deferred'].includes(c.status)).map((c) => c.id)
  );
  const available = [...new Set(current.values())].filter(
    (report) =>
      (!targets.size || report.sources.some((row) => !row.referenceOnly && targets.has(row.filePath))) &&
      report.sources.every(
        (row) => !future(row.filePath) && (row.referenceOnly || current.get(row.filePath) === report)
      ) &&
      !report.commentIds.some((id) => declined.has(id)) &&
      !report.changedMaterials?.length && isFullReading(report)
  );
  return available
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3)
    .map((report) => ({
      sourceId: report.id,
      authority: 'review-observation',
      status: report.status,
      summary: report.summary.slice(0, 240),
      chapterReadings: report.chapterReadings?.map((reading) => ({
        filePath: reading.filePath,
        change: reading.change.slice(0, 180),
        evidence: reading.evidence.slice(0, 1),
      })),
      findings: report.assessments
        .filter((row) => row.status === 'issues')
        .map((row) => ({
          dimension: row.dimension,
          finding: row.finding.slice(0, 220),
          evidence: row.evidence.slice(0, 2),
        })),
    }));
}
