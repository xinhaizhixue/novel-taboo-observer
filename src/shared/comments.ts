import { authorDecision } from './comment-decisions.js';
import type { CommentStatus, ObserverComment } from './types.js';

export function commentNeedsAction(comment: ObserverComment) {
  if ((comment.version && comment.version !== 'current') || ['resolved', 'rejected', 'intentional', 'obsolete','deferred'].includes(comment.status)) return false;
  if (comment.status !== 'stale') return true;
  return comment.reviewCount === 0 && comment.messages.some((message) => message.source === 'author');
}

export function partitionObserverComments(comments: ObserverComment[]) {
  const ordered = [...comments].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return {
    // Taking a decision must not move a comment out from under the cursor.
    actionable: comments.filter(commentNeedsAction).sort((left, right) =>
      (right.createdAt ?? right.updatedAt).localeCompare(left.createdAt ?? left.updatedAt)
    ),
    awaitingReview: ordered.filter(comment => comment.version === 'needs-review'),
    history: ordered.filter((comment) => !commentNeedsAction(comment) && comment.version !== 'needs-review')
  };
}

export function recentAuthorFeedback(comments: ObserverComment[], limit = 3) {
  return comments
    .map((comment) => ({ comment, latest:authorDecision(comment) }))
    .filter((item) => item.latest)
    .sort((left, right) => (right.latest!.createdAt||right.comment.updatedAt).localeCompare(left.latest!.createdAt||left.comment.updatedAt))
    .slice(0, Math.max(0, limit))
    .map(({ comment, latest }) => ({ comment, latestAuthorFeedback: latest! }));
}

const STATUS_LABELS: Partial<Record<CommentStatus, string>> = {
  open: '待取舍', accepted: '已采纳，待改', deferred: '暂缓', 'review-requested': '已请求复查', partial: '部分解决', unresolved: '仍存在', resolved: '已解决', rejected: '已拒绝', intentional: '有意保留', obsolete: '已失效', stale: '旧版本'
};

export function commentStatusLabel(status: CommentStatus) {
  return STATUS_LABELS[status] || status;
}
