import type { ColdResolution, ContextItem, ObserverComment, ReviewReport } from '../../src/shared/types.js';
import { authorDecision, decisionQuote, revisionReason } from '../../src/shared/comment-decisions.js';
import { hashText } from './utils.js';

export interface ReadingChoices {
  materials: ContextItem[];
  comments: ObserverComment[];
}

function eligible(comment: ObserverComment, answer: ColdResolution) {
  if (!['rejected', 'intentional'].includes(comment.status) || !revisionReason(comment)) return;
  const decision = authorDecision(comment);
  const quote = decisionQuote(comment, decision);
  const evidenceIndex =
    answer.evidence?.findIndex((e) => e.filePath === answer.filePath && e.quote === quote) ?? -1;
  if (
    !decision?.id ||
    !comment.id ||
    !quote.trim() ||
    quote !== comment.anchor.quote ||
    comment.anchor.filePath !== answer.filePath ||
    evidenceIndex < 0
  )
    return;
  if (!quote.includes(answer.quote) && !answer.quote.includes(quote)) return;
  return {
    evidenceIndex,
    commentId: comment.id,
    messageId: decision.id,
    hash: hashText(JSON.stringify([comment.status, comment.summary, quote, decision.body])),
  };
}

/** IDs from the model are ignored. A rejected item about an unrelated
 * sentence, a generic rejection, or an omitted note is not evidence. */
export function bindReadingChoices(answers: ColdResolution[], input: ReadingChoices | undefined) {
  if (!input || !answers.some((answer) => answer.decision === 'author-choice')) return;
  const supplied = new Map<string, ObserverComment>();
  const comments = new Map(input.comments.map((c) => [c.id, c]));
  for (const item of input.materials) {
    if (!item.included || item.kind !== 'author-feedback' || item.source !== '.novel/events/') continue;
    try {
      const rows = JSON.parse(item.content)?.recentAuthorFeedback;
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const current = comments.get(row?.id);
        if (
          !current ||
          current.anchor.filePath !== row.anchor?.filePath ||
          current.anchor.quote !== row.anchor?.quote ||
          current.summary !== row.summary ||
          current.status !== row.status
        )
          continue;
        const authored = authorDecision(current);
        const submitted = row.latestAuthorFeedback;
        if (
          authored &&
          submitted?.source === 'author' &&
          authored.id === submitted.id &&
          authored.body === submitted.body &&
          submitted.hasReason !== false
        )
          supplied.set(current.id, current);
      }
    } catch {
      continue;
    }
  }
  const byComment = new Map<string, ColdResolution>();
  for (const answer of answers) {
    if (answer.decision !== 'author-choice') continue;
    const matches = Array.from(supplied.values(), (comment) => eligible(comment, answer)).filter(Boolean);
    if (matches.length !== 1 || !matches[0]) continue;
    const proof = matches[0];
    const previous = byComment.get(proof.commentId);
    if (previous) delete previous.choice;
    else {
      answer.choice = proof;
      byComment.set(proof.commentId, answer);
    }
  }
}

export function currentChoices(report: ReviewReport, comments?: ReadonlyMap<string, ObserverComment>) {
  const used = new Set<string>();
  return (report.coldResolutions ?? []).every((answer) => {
    if (answer.decision !== 'author-choice') return true;
    const proof = answer.choice;
    if (!proof || used.has(proof.commentId)) return false;
    used.add(proof.commentId);
    const current = comments?.get(proof.commentId);
    const match = current && eligible(current, answer);
    return (
      !!match &&
      match.evidenceIndex === proof.evidenceIndex &&
      match.messageId === proof.messageId &&
      match.hash === proof.hash
    );
  });
}
