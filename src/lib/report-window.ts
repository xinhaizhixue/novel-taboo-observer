import { readingPaths } from '../shared/review-state';
import type {
  ReviewReport,
  ReviewEvidence,
  ReviewScope,
  AgentTaskRecord,
  ObserverComment,
  ProjectState,
} from '../shared/types';
import { matchesSpot } from './passage-inquiry';
import { chapterLabel } from './format';

export type ReadingFilter = 'all' | 'report' | 'passage';
type ReadingEntry =
  | { kind: 'report'; id: string; when: string; report: ReviewReport }
  | { kind: 'passage'; id: string; when: string; run: AgentTaskRecord };
export interface ReviewBrowser {
  kind?: ReadingFilter;
  file: string;
  chapterOnly: boolean;
  scope: ReviewScope | 'book' | 'volume';
  size: number;
  query: string;
}
export function includesChapter(report: ReviewReport, file: string) {
  if (report.sourceRemoved && (!report.removedSources?.length || report.removedSources.includes(file)))
    return false;
  return report.primaryFile === file || readingPaths(report).includes(file);
}

// Search saved evidence only. Opening a page never re-reads a manuscript, and
// a quote returned from an old version is a read-only excerpt, not a live link.
export function matchedQuote(report: ReviewReport, query?: string): ReviewEvidence | undefined {
  const text = query?.trim().toLowerCase();
  if (!text) return;
  const hit = (row: { quote: string }) => row.quote?.toLowerCase().includes(text);
  for (const row of report.coldReading?.readings ?? []) {
    if (hit(row)) return row;
    const part = row.frictions?.find(hit) ?? row.dialogueChecks?.find(hit) ?? row.sceneTrace?.find(hit);
    if (part) return { filePath: row.filePath, quote: part.quote };
  }
  for (const sources of [report.commentSources, report.coldResolutions]) {
    for (const row of sources ?? []) {
      if (hit(row)) return row;
      const other = row.evidence?.find(hit);
      if (other) return other;
    }
  }
  for (const check of report.assessments ?? []) {
    const evidence = check.evidence?.find(hit);
    if (evidence) return evidence;
  }
  return (
    report.taskAlignment?.evidence?.find(hit) ?? report.rechecks?.find(hit) ?? report.unanchored?.find(hit)
  );
}
export function matchesReport(report: ReviewReport, query: string) {
  const text = query.trim().toLowerCase();
  if (!text || report.summary.toLowerCase().includes(text)) return true;
  const includes = (path: string) => chapterLabel(path).toLowerCase().includes(text);
  return includes(report.primaryFile) || readingPaths(report).some(includes) || !!matchedQuote(report, text);
}

export function passageReadings(
  project: Pick<ProjectState, 'agentTasks' | 'files' | 'manifest'>,
  history: boolean,
  only?: string
) {
  const hashes = new Map(
    project.files.filter((file) => file.category === 'manuscript').map((file) => [file.path, file.hash])
  );
  return project.agentTasks
    .filter((run) => {
      if (
        run.role !== 'observer' ||
        run.state !== 'completed' ||
        !run.finalMessage ||
        (run.observation !== 'selection' && run.observation !== 'automatic')
      )
        return false;
      const path = run.scope[0];
      const workId = project.manifest?.activeWorkId ?? '';
      if (!path || (only && only !== path) || (run.workId && run.workId !== workId)) return false;
      if (run.removedFiles?.includes(path)) return history && !only;
      return history !== matchesSpot(run, { path, workId }, hashes.get(path) ?? '');
    })
    .sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt));
}

/** Filter before ordering or searching. Neither old passages nor a different
 * volume may furnish actionable comments. The page is only five entries long. */
export function pageOpinions(rows: readonly ReadingEntry[], comments: ObserverComment[], history: boolean) {
  const index = new Map<string, ObserverComment[]>();
  if (history) return index;
  const current = new Map<string, AgentTaskRecord>();
  for (const item of rows) if (item.kind === 'passage') current.set(item.run.id, item.run);
  if (!current.size) return index;
  for (const item of comments) {
    const run = item.taskId && current.get(item.taskId);
    if (
      !run ||
      run.scope[0] !== item.anchor.filePath ||
      run.snapshotHash !== item.anchor.snapshotHash ||
      (item.version && item.version !== 'current')
    )
      continue;
    const found = index.get(run.id);
    if (found) found.push(item);
    else index.set(run.id, [item]);
  }
  return index;
}
function matchesPassage(run: AgentTaskRecord, query: string) {
  const has = (value?: string) => value?.toLowerCase().includes(query);
  if (has(chapterLabel(run.scope[0])) || has(run.readingQuestion)) return true;
  if (run.checkedExcerpts?.length) return run.checkedExcerpts.some((row) => has(row.quote) || has(row.summary));
  return has(run.readingExcerpt?.quote) || has(run.finalMessage);
}

export function reviewRecords(
  reports: readonly ReviewReport[],
  latest: ReadonlySet<string>,
  history: boolean,
  file: string | undefined,
  project: Pick<ProjectState, 'agentTasks' | 'files' | 'manifest'>
) {
  const entries: ReadingEntry[] = [];
  for (const report of reports) {
    if (
      report.status === 'running' ||
      (!!report.sourceRemoved || !!report.stale || !latest.has(report.id)) !== history ||
      (file && !includesChapter(report, file))
    )
      continue;
    entries.push({ kind: 'report', id: report.id, when: report.completedAt || report.createdAt, report });
  }
  const passages = passageReadings(project, history, file);
  const mixed = !!entries.length && !!passages.length;
  for (const run of passages)
    entries.push({ kind: 'passage', id: 'passage-' + run.id, when: run.endedAt || run.startedAt, run });
  entries.sort((a, b) => b.when.localeCompare(a.when));
  return { entries, mixed, history };
}
export const reportPageSize = 5;
// A report link keeps its identity even when another check finishes before it.
export function reportWindow(
  { entries, mixed, history }: ReturnType<typeof reviewRecords>,
  query: string,
  kind: ReadingFilter,
  anchor?: string
) {
  const text = query.trim().toLowerCase();
  const rows =
    kind === 'all' && !text
      ? entries
      : entries.filter(
          (row) =>
            (kind === 'all' || row.kind === kind) &&
            (!text || (row.kind === 'report' ? matchesReport(row.report, text) : matchesPassage(row.run, text)))
        );
  const index = anchor ? rows.findIndex((row) => row.id === anchor) : 0;
  const offset = Math.floor(Math.max(0, index) / reportPageSize) * reportPageSize;
  return {
    rows: rows.slice(offset, offset + reportPageSize),
    count: rows.length,
    offset,
    searchable: entries.length > (history || mixed ? 1 : reportPageSize) || !!query || kind !== 'all',
    mixed: mixed || kind !== 'all',
    kind,
    first: rows[0]?.id,
    previous: rows[offset - reportPageSize]?.id,
    next: rows[offset + reportPageSize]?.id,
    last: rows.at(-1)?.id,
  };
}
