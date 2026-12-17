import type { CreativeTask, ReviewReport } from '../shared/types';
import { reportCanBeReturned, revisionChapters } from '../shared/author-revision';
import { fileTitle } from './format';

export type AuthorRevision = Partial<CreativeTask> & {
  mode: 'revise' | 'rewrite';
  authorReviewId: string;
  description: string;
  writePaths: string[];
};

export function revisionCriteria(mode: AuthorRevision['mode']) {
  return [
    mode === 'revise'
      ? '只改作者指出的问题，保留其他段落和有意留白'
      : '可重排场景，核对重写处前后的人物位置、动机与因果',
    '当前版本仍须作者亲自顺读确认',
  ];
}

export function readabilityRewriteTask(
  report: ReviewReport,
  reason: string,
  selected = [report.primaryFile],
  mode: AuthorRevision['mode'] = 'revise'
): AuthorRevision {
  const allowed = revisionChapters(report);
  if (!allowed.length) throw new Error('本报告没有可修订的正文范围。');
  if (!reportCanBeReturned(report)) throw new Error('请按当前稿重新选择审阅报告。');
  if (!reason.trim()) throw new Error('请写下想改的地方。');
  if (
    !selected.length ||
    new Set(selected).size !== selected.length ||
    selected.some((path) => !allowed.includes(path))
  )
    throw new Error('请选择报告实际主读的章节。');
  const paths = allowed.filter((path) => selected.includes(path));
  const action = mode === 'rewrite' ? '重写' : '修订';
  return {
    title: action + paths.map(fileTitle).join('、'),
    description: reason.trim(),
    authorReviewId: report.id,
    mode,
    level: paths.length > 1 ? 'work' : 'chapter',
    status: 'now',
    kind: 'revision',
    assignee: 'writer',
    source: 'author',
    priority: 'critical',
    authorDecision: reason.trim(),
    requiresAuthorReadability: true,
    completionCriteria: revisionCriteria(mode),
    links: paths,
    writePaths: paths,
  };
}
