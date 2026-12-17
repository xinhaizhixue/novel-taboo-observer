import { currentReport, primarySources } from './review-state.js';
import type { AgentRunRequest, ProjectState, ReviewReport } from './types.js';

export function reportCanBeReturned(report: ReviewReport) {
  return (
    !report.stale &&
    (report.status === 'clear' || report.status === 'findings') &&
    primarySources(report).some(
      (row) => row.hash && row.filePath === report.primaryFile && row.filePath.startsWith('manuscript/')
    )
  );
}

export function revisionChapters(report: ReviewReport) {
  return [...new Set(primarySources(report).map((row) => row.filePath))].filter((path) =>
    path.startsWith('manuscript/')
  );
}

// A joint report may still be the most recent reading for one of its
// chapters while another chapter already has a newer attempt.
export function currentRevisionChapter(
  state: Pick<ProjectState, 'reviews' | 'files'>,
  report: ReviewReport,
  path: string
) {
  const file = state.files.find((item) => item.path === path);
  const source = report.sources.find((item) => item.filePath === path && !item.referenceOnly);
  const latest = currentReport(state.reviews ?? [], path);
  return (
    !!file?.hash &&
    !file.unreadable &&
    file.hash === source?.hash &&
    latest?.id === report.id &&
    reportCanBeReturned(latest)
  );
}

// Author feedback can request a change even after a clear reading. The
// report binds the request to specific manuscript versions, never a reference.
export function checkAuthorRevision(
  state: Pick<ProjectState, 'reviews' | 'files'>,
  request: Pick<AgentRunRequest, 'role' | 'authorReviewId' | 'mode' | 'commentIds'>,
  writes: string[]
) {
  if (request.authorReviewId === undefined) return;
  const report = state.reviews?.find((row) => row.id === request.authorReviewId);
  if (
    !report ||
    !reportCanBeReturned(report) ||
    request.role !== 'writer' ||
    (request.mode !== 'revise' && request.mode !== 'rewrite') ||
    request.commentIds?.length
  ) {
    throw new Error('原来的审阅报告已变动，请回到审改区重新选择。');
  }
  const allowed = revisionChapters(report);
  if (
    !writes.length ||
    new Set(writes).size !== writes.length ||
    writes.some((path) => !allowed.includes(path))
  )
    throw new Error('只可退回这份报告实际主读的章节。请在审改区重新选择。');
  for (const path of writes) {
    if (!currentRevisionChapter(state, report, path))
      throw new Error('原稿或审阅结果有变化，请按当前版本重新选择要改的章节。');
  }
}
