import { authorDecision, commentVersion } from '../../../src/shared/comment-decisions.js';
import { revisedBasis } from '../../../src/shared/review-state.js';
import type {
  AgentTaskRecord,
  ObserverComment,
  ObserverRunRequest,
  ReviewReport,
} from '../../../src/shared/types.js';
import { EXPLANATION_VERSION } from './capabilities.js';
import { hashText } from '../utils.js';

type Cites = NonNullable<ObserverRunRequest['explanationEvidence']>;

// projectReview already matched each quotation against its file and hash.
// Never read a new chapter, general background or a neighbouring comment to
// answer a follow-up. Omit incomplete/changed readings and never cut quotes.
function corroboration(note: ObserverComment, report?: ReviewReport): Cites {
  if (
    !report ||
    report.taskId !== note.taskId ||
    report.status !== 'findings' ||
    report.stale ||
    revisedBasis(report) ||
    report.protocolVersion !== 4
  )
    return [];
  const anchor = note.anchor;
  const row = report.commentSources?.find((item) => item.commentId === note.id);
  const primary = report.sources.find((item) => !item.referenceOnly && item.filePath === anchor.filePath);
  if (
    !row ||
    row.filePath !== anchor.filePath ||
    row.quote !== anchor.quote ||
    row.start !== anchor.start ||
    row.end !== anchor.end ||
    primary?.hash !== anchor.snapshotHash
  )
    return [];
  const citations: Cites = [];
  let available = 1600;
  for (const { filePath, quote } of [...row.evidence].sort(
    (a, b) => Number(a.filePath === anchor.filePath) - Number(b.filePath === anchor.filePath)
  )) {
    const hash = report.sources.find((item) => item.filePath === filePath)?.hash;
    if (
      !hash ||
      !quote.trim() ||
      quote.length > available ||
      citations.some((item) => item.filePath === filePath && item.quote === quote)
    )
      continue;
    citations.push({ filePath, quote, hash });
    available -= quote.length;
    if (citations.length === 8) break;
  }
  return citations;
}

function keyFor(note: ObserverComment, evidence: Cites) {
  const { filePath, snapshotHash, start, end, quote } = note.anchor;
  return hashText(
    JSON.stringify([
      EXPLANATION_VERSION,
      note.id,
      note.taskId,
      filePath,
      snapshotHash,
      start,
      end,
      quote,
      note.status,
      commentVersion(note),
      note.summary,
      note.evidence,
      note.suggestedAction,
      ...evidence.map(({ filePath, hash, quote }) => [filePath, hash, quote]),
    ])
  );
}

export function bindExplanation(
  input: ObserverRunRequest,
  note?: ObserverComment,
  reports?: readonly ReviewReport[]
) {
  const { snapshot } = input;
  if (
    !note ||
    note.version !== 'current' ||
    !['open', 'accepted', 'partial', 'unresolved', 'review-requested'].includes(note.status) ||
    note.anchor.snapshotHash !== snapshot.hash ||
    note.anchor.filePath !== snapshot.filePath ||
    snapshot.content.slice(note.anchor.start, note.anchor.end) !== note.anchor.quote
  )
    throw new Error('意见已处理，或原稿已变化。请先核对这条意见。');
  const pin = input.explanationPin;
  if (
    pin &&
    (pin.id !== note.id ||
      pin.hash !== note.anchor.snapshotHash ||
      pin.version !== commentVersion(note) ||
      pin.updatedAt !== note.updatedAt)
  )
    throw new Error('意见或取舍已有变化，请从当前稿重新选择。');
  const evidence = corroboration(
    note,
    note.taskId ? reports?.find((report) => report.taskId === note.taskId) : undefined
  );
  const key = keyFor(note, evidence);
  if (input.explanationKey && key !== input.explanationKey)
    throw new Error('意见或取舍已变化，本次解释没有写回。');
  const decision = authorDecision(note);
  return {
    explanationKey: key,
    explanationEvidence: evidence,
    question: [
      '以下是待解释的阅读意见。建议只是一种可能，说明照改会得到什么、可能损失什么。',
      JSON.stringify({
        问题: note.summary,
        依据: note.evidence,
        可选改法: note.suggestedAction,
        作者取舍: decision?.body,
        同次审阅的原文旁证: evidence.length
          ? evidence.map(({ filePath, quote }) => ({ filePath, quote }))
          : undefined,
      }),
    ].join('\n'),
    snapshot: { ...snapshot, selection: { start: note.anchor.start, end: note.anchor.end } },
  };
}

export function matchesExplanation(note: ObserverComment, run: AgentTaskRecord, report?: ReviewReport) {
  const excerpt = run.readingExcerpt;
  const { start, end, quote, snapshotHash, filePath } = note.anchor;
  return !!(
    run.role === 'observer' &&
    run.observation === 'explain' &&
    run.state === 'completed' &&
    run.endedAt &&
    run.finalMessage?.trim() &&
    run.commentIds?.length === 1 &&
    run.commentIds[0] === note.id &&
    run.snapshotHash === snapshotHash &&
    run.scope[0] === filePath &&
    note.version === 'current' &&
    excerpt?.quote.trim() &&
    excerpt.start >= start &&
    excerpt.end <= end &&
    excerpt.start < excerpt.end &&
    quote.slice(excerpt.start - start, excerpt.end - start) === excerpt.quote &&
    run.explanationKey === keyFor(note, corroboration(note, report))
  );
}

// Explanations belong to the exact question, text and author decision. Project
// from the task receipt instead of rewriting a comment's status and recheck.
export function projectExplanations(
  notes: ObserverComment[],
  runs: AgentTaskRecord[],
  reports: ReviewReport[]
) {
  const latest = new Map<string, AgentTaskRecord>();
  for (const run of runs) {
    const id = run.commentIds?.[0];
    if (!id || run.observation !== 'explain' || run.role !== 'observer' || !run.explanationKey) continue;
    const old = latest.get(id);
    if (!old || run.startedAt >= old.startedAt) latest.set(id, run);
  }
  if (!latest.size) return notes;
  const byTask = new Map(reports.map((row) => [row.taskId, row]));
  return notes.map((note) => {
    const run = latest.get(note.id);
    return run && matchesExplanation(note, run, note.taskId ? byTask.get(note.taskId) : undefined)
      ? {
          ...note,
          explanation: {
            id: run.id,
            quote: run.readingExcerpt!.quote,
            body: run.finalMessage!,
            evidenceCount: run.materialSummary?.filter((item) => item.title === '意见旁证').length || undefined,
          },
        }
      : note;
  });
}
