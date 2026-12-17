import { authorDecision, decisionQuote } from '../../src/shared/comment-decisions.js';
import { recentAuthorFeedback } from '../../src/shared/comments.js';
import { quoteLocation } from '../../src/shared/quote-location.js';
import { decisionTitle } from '../../src/shared/work-scope.js';
import type { ContextRequest, ObserverComment } from '../../src/shared/types.js';
import type { ReadingScope } from './context.js';
import type { MaterialCandidate } from './material-budget.js';
import type { catalogMaterials } from './material-catalogue.js';
import { hashText, uid } from './utils.js';

interface PassageSource {
  full: string;
  hash: string;
  from: number;
  to: number;
  reference?: { start: number; end: number };
}

// An identical reply elsewhere in the same chapter cannot inherit this decision.
// Test the original offset or an exact relocation against the whole manuscript,
// then require that exact occurrence to be inside the passage actually provided.
function contains(source: PassageSource | undefined, { anchor }: ObserverComment) {
  if (!source || source.from < 0 || !anchor.quote.trim()) return false;
  const same = (anchor.currentHash ?? anchor.snapshotHash) === source.hash;
  const at = quoteLocation(source.full, anchor, same);
  if (at?.kind !== 'exact') return false;
  const reference = source.reference;
  return (
    (at.start >= source.from && at.end <= source.to) ||
    (!!reference && at.start >= reference.start && at.end <= reference.end)
  );
}

export type FeedbackPicker = (
  room: number,
  selected: ReadonlySet<string>,
  previous?: readonly string[]
) => {
  item?: MaterialCandidate;
  omitted: number;
};

export function feedbackForTask(
  input: ContextRequest,
  comments: ObserverComment[],
  catalog: Awaited<ReturnType<typeof catalogMaterials>>,
  buffer: string,
  reading?: ReadingScope
): { scopedComments: ObserverComment[]; feedback?: FeedbackPicker } {
  const { future, excluded, manuscriptOrder, documents, excerpts } = catalog;
  if (!comments.length) return { scopedComments: [] };
  const texts = new Map<string, PassageSource>();
  for (const row of documents) {
    if (row.kind !== 'manuscript' || (!row.fixed && !row.requested && !row.essential)) continue;
    const full = excerpts.get(row.source) ?? row.content;
    if (row.historySpan?.tailStart !== undefined) {
      texts.set(row.source, {
        full,
        hash: row.hash ?? hashText(full),
        from: row.historySpan.tailStart,
        to: full.length,
        reference: row.historySpan,
      });
      continue;
    }
    const start = full.indexOf(row.content);
    const from =
      row.truncated && !excerpts.has(row.source)
        ? -1
        : row.retrieval === 'previous' && full.endsWith(row.content)
        ? full.length - row.content.length
        : start === full.lastIndexOf(row.content)
        ? start
        : -1;
    texts.set(row.source, { full, hash: row.hash ?? hashText(full), from, to: from + row.content.length });
  }
  if (input.filePath && manuscriptOrder.has(input.filePath)) {
    const full = input.content ?? '';
    const from = input.passage
      ? full.indexOf(buffer, Math.max(0, input.passage.start - 750))
      : full.length - buffer.length;
    texts.set(input.filePath, { full, hash: hashText(full), from, to: from + buffer.length });
  }
  if (input.role === 'observer' && reading) {
    for (const source of reading.sources ?? []) {
      if (
        source.referenceOnly ||
        !reading.chapters.includes(source.filePath) ||
        !manuscriptOrder.has(source.filePath)
      )
        continue;
      const { filePath, hash, content } = source;
      texts.set(filePath, { full: content, hash, from: 0, to: content.length });
    }
  }
  const scopedComments = comments.filter((comment) => {
    const file = comment.anchor.filePath;
    if (future(file) || excluded(file)) return false;
    return !texts.size || contains(texts.get(file), comment);
  });
  const eligibleDecisions = scopedComments.filter((comment) => {
    // A repair often lands *next to* the quote. Its continued presence is
    // not evidence that the problem is still open. Past decisions remain
    // in history and the opt-in preference curator, never as new orders.
    const keep = comment.status === 'intentional' || comment.status === 'rejected';
    if (
      !keep &&
      ((comment.version && comment.version !== 'current') ||
        ['deferred', 'obsolete', 'resolved', 'stale'].includes(comment.status))
    )
      return false;
    if (
      input.role === 'writer' &&
      !keep &&
      !(input.mode === 'revise' && input.intent?.commentIds?.includes(comment.id))
    )
      return false;
    const entry = authorDecision(comment);
    if (
      !entry ||
      (input.mode === 'revise' &&
        input.intent?.commentIds?.includes(comment.id) &&
        input.task.includes(entry.body))
    )
      return false;
    const quote = decisionQuote(comment, entry);
    if (!quote.trim()) return false;
    // An untargeted planning conversation can refer to past choices as examples;
    // for a specific scene the original wording must actually be present.
    return !texts.size || quote === comment.anchor.quote;
  });
  const stillApplicable = texts.size
    ? eligibleDecisions.filter((comment) => ['intentional', 'rejected'].includes(comment.status))
    : [];
  const feedback = [
    ...new Map(
      [
        ...recentAuthorFeedback(eligibleDecisions),
        ...recentAuthorFeedback(stillApplicable, stillApplicable.length),
      ].map((entry) => [entry.comment.id, entry])
    ).values(),
  ];
  if (!feedback.length) return { scopedComments };
  // Only confirmed sources can support an instruction. A nearby chapter may
  // have been a retrieval candidate but not fit alongside the current draft.
  const bound = !!texts.size && input.role !== 'observer';
  const pick: FeedbackPicker = (room, selected, previous) => {
    const pins = previous && new Set(previous);
    const encoded: string[] = [],
      paths: string[] = [],
      decisionKeys: string[] = [];
    const prefix = '{"recentAuthorFeedback":[';
    let remaining = room - prefix.length - 2;
    let omitted = 0;
    for (const { comment, latestAuthorFeedback: message } of feedback) {
      const file = comment.anchor.filePath;
      if (bound && file !== input.filePath && !selected.has(file)) continue;
      const quote = decisionQuote(comment, message);
      if (remaining < quote.length + message.body.length + comment.summary.length) {
        omitted++;
        continue;
      }
      const value = JSON.stringify({
        id: comment.id,
        status: comment.status,
        summary: comment.summary,
        anchor: { filePath: file, quote },
        latestAuthorFeedback: {
          id: message.id,
          source: message.source,
          hasReason: message.hasReason,
          body: message.body,
        },
      });
      const id = hashText(value);
      const size = value.length + (encoded.length ? 1 : 0);
      // A deselection cannot expose more reasons when the available room grows.
      // The renderer can narrow the approved set, never supply a reason.
      if (size > remaining || (pins && !pins.has(id))) {
        omitted++;
        continue;
      }
      encoded.push(value);
      paths.push(file);
      decisionKeys.push(id);
      remaining -= size;
    }
    if (!encoded.length) return { omitted };
    const content = prefix + encoded.join(',') + ']}';
    const item: MaterialCandidate = {
      id: uid('ctx'),
      kind: 'author-feedback',
      source: '.novel/events/',
      title: decisionTitle(paths),
      content,
      decisionKeys,
      reason: '只参考这些原句上的取舍。尊重有意保留和不采纳的理由，不能照做被拒的建议或推及全书。',
      characters: content.length,
      included: false,
      score: 9200,
      ...(omitted ? { truncated: true } : {}),
    };
    return { item, omitted };
  };
  return { scopedComments, feedback: pick };
}
