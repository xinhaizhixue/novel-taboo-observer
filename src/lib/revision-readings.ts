import type { AgentTaskRecord, ProjectState, ReviewReport } from '../shared/types';
import { readingGap } from '../shared/review-proof';
import { primarySources } from '../shared/review-state';

/** A reading aid only. Historical responses must never change current delivery or review state. */
export function revisionReadings(
  project: Pick<ProjectState, 'reviews'|'agentTasks'|'files'|'manifest'>,
  report: ReviewReport,
  writer?: AgentTaskRecord,
) {
  const path = report.primaryFile;
  const owner = project.manifest.activeWorkId;
  if (!writer || writer.id !== report.sourceWriterTaskId || writer.role !== 'writer' ||
      writer.workId !== owner || writer.state !== 'completed' || !writer.endedAt ||
      (writer.mode !== 'revise' && writer.mode !== 'reread') || report.stale ||
      writer.concurrentAuthorFiles?.includes(path) || writer.concurrentAgentFiles?.includes(path)) return;
  const before = writer.startHashes[path], after = writer.deliveryHashes?.[path];
  if (!before || !after || before === after ||
      !project.files.some(f => f.path === path && f.hash === after && !f.unreadable)) return;
  function firstPass(r: ReviewReport, hash: string) {
    if (r.primaryFile !== path || !r.completedAt || r.createdAt > r.completedAt ||
        !['clear','findings'].includes(r.status) ||
        !primarySources(r).some(row => row.filePath === path && row.hash === hash) ||
        readingGap(r)) return;
    const reader = project.agentTasks.find(a => a.id === r.taskId);
    if (reader?.workId !== owner || reader?.role !== 'observer' || reader.state !== 'completed' ||
        !reader.endedAt || reader.snapshotHash !== hash) return;
    const response = r.coldReading?.readings.find(line => line.filePath === path)?.understanding;
    if (!response?.trim()) return;
    return { response, hash, paths:primarySources(r).map(s=>s.filePath), report:r.id };
  }
  const current = firstPass(report,after);
  if (!current || report.createdAt < writer.endedAt) return;
  // Another check of the same version, a reference chapter or the previous
  // visible report can all be the wrong draft. Match the writer's actual input.
  const earlier = (project.reviews ?? [])
    .filter(r=>r.primaryFile===path && r.id!==report.id && r.taskId!==report.taskId &&
      r.completedAt && r.completedAt<=writer.startedAt)
    .sort((a,b)=>b.completedAt!.localeCompare(a.completedAt!));
  for (const r of earlier) {
    const original = firstPass(r,before);
    if (original) return { original, current };
  }
}
