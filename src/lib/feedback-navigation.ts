import type { AgentTaskRecord, ObserverComment } from '../shared/types';
import { commentNeedsAction } from '../shared/comments';
import { commentVersion } from '../shared/comment-decisions';

export const commentFilters = {
  current: '待处理',
  accepted: '已采纳待改',
  later: '稍后处理',
  verify: '旧意见待核实',
  past: '历史取舍',
  all: '全部',
};
export type Filter = keyof typeof commentFilters;

export interface FeedbackPosition {
  id: string;
  control: 'title' | 'locate';
  point?: string;
  limits: Record<string, number>;
  choices: ReadonlyMap<string, string>;
}
export interface DeskPosition extends FeedbackPosition {
  filter: Filter;
  query: string;
}

// Ephemeral UI selections are not revision authority. A changed opinion,
// moved quote or newer decision needs a new click, even with the same ID.
export function choiceVersion(row: ObserverComment) {
  const a = row.anchor;
  return JSON.stringify([
    row.status,
    row.issueType,
    row.summary,
    row.evidence,
    row.suggestedAction,
    row.severity,
    row.version,
    row.updatedAt,
    commentVersion(row),
    a.filePath,
    a.snapshotHash,
    a.currentHash,
    a.start,
    a.end,
    a.quote,
  ]);
}

// Only acknowledge changes in the author's own receipt. In particular, never
// reselect a refreshed row by ID: its quote, advice or decision may have moved
// between the click, the acknowledgement and the next project snapshot.
export function afterOwnDecision(
  choices: ReadonlyMap<string, string>,
  before: ObserverComment,
  receipt: ObserverComment
) {
  if (receipt.id !== before.id || choices.get(before.id) !== choiceVersion(before)) return choices;
  const next = new Map(choices);
  if (receipt.status === 'accepted') {
    next.set(
      before.id,
      choiceVersion({
        ...before,
        status: receipt.status,
        updatedAt: receipt.updatedAt,
        messages: receipt.messages,
      })
    );
  } else {
    next.delete(before.id);
  }
  return next;
}

export function groupOf(row: ObserverComment): Filter {
  if (commentNeedsAction(row)) return row.status === 'accepted' ? 'accepted' : 'current';
  if (row.version === 'needs-review') return 'verify';
  return row.status === 'deferred' && row.version !== 'historical' ? 'later' : 'past';
}
export function inFilter(filter: Filter, group: Filter) {
  return filter === 'all' || filter === group || (filter === 'current' && group === 'accepted');
}

export function matchesFeedback(row: ObserverComment, key: string, requests?: AgentTaskRecord[]) {
  return (
    !key ||
    [
      row.summary,
      row.anchor.filePath,
      row.anchor.quote,
      row.issueType,
      row.evidence,
      row.suggestedAction,
      row.originalQuote,
      row.pastRecheck?.quote,
      row.pastRecheck?.reason,
      row.explanation?.body,
      ...row.messages.flatMap((item) => [item.body, item.decisionQuote]),
      ...(requests ?? []).map((run) => run.revisionNote || run.objective),
    ].some((text) => typeof text === 'string' && text.toLowerCase().includes(key))
  );
}

export function deskStart(
  comments: readonly ObserverComment[],
  requests: Map<string, AgentTaskRecord[]>,
  back?: DeskPosition
): { filter: Filter; query: string } {
  const row = back && comments.find((item) => item.id === back.id);
  if (!back || !row) {
    const onlyToCheck =
      !comments.some(commentNeedsAction) && comments.some((item) => item.version === 'needs-review');
    return { filter: onlyToCheck ? 'verify' : 'current', query: '' };
  }
  const group = groupOf(row);
  return {
    filter: inFilter(back.filter, group) ? back.filter : group,
    query: matchesFeedback(row, back.query.trim().toLowerCase(), requests.get(row.id)) ? back.query : '',
  };
}
