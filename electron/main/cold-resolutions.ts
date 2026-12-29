import type { ColdReading, ColdResolution, RecheckResult, ReviewEvidence } from '../../src/shared/types.js';
import { visibleQuote } from '../../src/shared/manuscript.js';
import { compareNaturalPath } from '../../src/shared/natural-sort.js';

type Pages = ReadonlyMap<string, string>;

function samePassage(texts: Pages, original: ReviewEvidence, candidate: ReviewEvidence) {
  if (candidate.filePath !== original.filePath) return false;
  const text = texts.get(original.filePath);
  if (!text || !visibleQuote(text, original.quote) || !visibleQuote(text, candidate.quote)) return false;
  if (candidate.quote === original.quote) return true;
  const unique = (quote: string) => text.indexOf(quote) === text.lastIndexOf(quote);
  if (candidate.quote.includes(original.quote)) return unique(original.quote);
  // Short quotations must keep a full clause. Overlapping words are not enough.
  const start = original.quote.indexOf(candidate.quote);
  const boundary = /[，,；;。！？!?\n]/u;
  return (
    start >= 0 &&
    unique(original.quote) &&
    unique(candidate.quote) &&
    (start === 0 || boundary.test(original.quote[start - 1])) &&
    (/[，,；;。！？!?\n][”’"']*$/u.test(candidate.quote) ||
      boundary.test(original.quote[start + candidate.quote.length] ?? ''))
  );
}

// The contextual reader may explain how an attentive reader could have
// followed the action. A late reveal or a plan cannot repair that first pass.
function earlierCue(texts: Pages, question: ReviewEvidence, cue: ReviewEvidence) {
  const text = texts.get(cue.filePath);
  if (!text || !cue.filePath.startsWith('manuscript/') || !visibleQuote(text, cue.quote)) return false;
  const start = text.indexOf(cue.quote);
  if (start !== text.lastIndexOf(cue.quote)) return false;
  if (cue.filePath !== question.filePath) return compareNaturalPath(cue.filePath, question.filePath) < 0;
  const point = text.indexOf(question.quote);
  return (
    point >= 0 &&
    point === text.lastIndexOf(question.quote) &&
    start < point &&
    start + cue.quote.length <= point + question.quote.length
  );
}

export function coldDecisions(value: unknown): ColdResolution[] {
  if (!Array.isArray(value)) return [];
  const string = (v: unknown) => (typeof v === 'string' ? v : '');
  const record = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const citation = (value: unknown) => {
    const item = record(value);
    return { filePath: string(item.filePath), quote: string(item.quote) };
  };
  return value.map((value: unknown) => {
    const item = record(value);
    return {
      ...citation(item),
      decision: string(item.decision),
      reason: string(item.reason),
      ...(item.evidence === undefined
        ? {}
        : { evidence: Array.isArray(item.evidence) ? item.evidence.map(citation) : [citation(null)] }),
    };
  });
}

/** Used both before committing a reading and on fresh projection of the
 * journal. Old reports lack per-comment sources. Never pretend we recovered
 * those original passages from a comment that may since have been moved. */
export function resolutionGaps(
  reading: ColdReading | undefined,
  answers: readonly ColdResolution[],
  texts: Pages,
  notes: readonly (ReviewEvidence & { evidence?: readonly ReviewEvidence[] })[] | undefined,
  hasComments: boolean,
  rechecks: readonly RecheckResult[] = []
) {
  const gaps: string[] = [];
  const questions = (reading?.readings ?? []).flatMap((chapter) =>
    (chapter.frictions ?? []).map((item) => {
      const trace = chapter.sceneTrace?.find((row) => row.clarity === 'unclear' && row.quote === item.quote);
      const deferred = chapter.dialogueChecks?.some(
        (turn) =>
          ['later-text', 'unclear'].includes(turn.basis) &&
          turn.quote &&
          (item.quote.includes(turn.quote) || turn.quote.includes(item.quote))
      );
      return {
        filePath: chapter.filePath,
        quote: item.quote,
        window: trace?.windowIndex,
        needsCue: !!trace || !!deferred,
      };
    })
  );
  const match = (row: ReviewEvidence) => {
    const matched = questions.filter((q) => samePassage(texts, q, row));
    const exact = matched.filter((q) => q.quote === row.quote);
    const hits = exact.length ? exact : matched;
    return hits.length === 1 ? hits[0] : undefined;
  };
  // A single comment may point to a sentence containing both an action and
  // a line of dialogue. Each still needs its own independent decision. Never
  // spread a supporting citation or a multi-sentence selection over questions.
  const anchors = (row: ReviewEvidence) => {
    const one = match(row);
    if (one) return [one];
    const sentence = row.quote.replace(/[。！？!?][”’"']*$/u, '');
    if (/[。！？!?\r\n]/u.test(sentence)) return [];
    const spans = questions
      .filter((q) => row.quote.includes(q.quote) && samePassage(texts, q, row))
      .map((q) => ({ q, start: row.quote.indexOf(q.quote) }))
      .sort((a, b) => a.start - b.start);
    if (spans.length < 2 || spans.some(({ start }, i) =>
      i > 0 && start < spans[i - 1].start + spans[i - 1].q.quote.length
    )) return [];
    return spans.map(({ q }) => q);
  };
  const noted = notes && new Set(notes.flatMap((row) => [
    ...anchors(row), ...(row.evidence ?? []).map(match),
  ]));
  const remaining = new Set(
    rechecks
      .filter((check) => check.anchor && (check.result === 'partial' || check.result === 'unresolved'))
      .map(match)
  );
  const decisions = answers.map((row) => ({ row, question: match(row) }));
  if (answers.length > questions.length || decisions.some((d) => !d.question))
    gaps.push('复核中有无法对应到单个初读疑点的回答。');
  for (const question of questions) {
    const hits = decisions.filter((d) => d.question === question);
    const answer = hits[0]?.row;
    const evidence = answer?.evidence ?? [];
    const trace = question.window !== undefined;
    const invalidCue = evidence.findIndex((cue) => !visibleQuote(texts.get(cue.filePath), cue.quote));
    const valid =
      hits.length === 1 &&
      answer?.reason?.trim() &&
      invalidCue === -1;
    const retained =
      valid &&
      answer.decision === 'retain' &&
      (remaining.has(question) || (hasComments && (!noted || noted.has(question))));
    const dismissed =
      valid &&
      answer.decision === 'dismiss' &&
      (!question.needsCue || evidence.some((cue) => earlierCue(texts, question, cue)));
    // An author can intentionally accept a moment of uncertainty. Preserve
    // the blind reader's experience without treating the text as unambiguous.
    const text = texts.get(question.filePath);
    const chosen = answer?.choice && evidence[answer.choice.evidenceIndex];
    const respected =
      valid &&
      answer.decision === 'author-choice' &&
      chosen &&
      !remaining.has(question) &&
      !noted?.has(question) &&
      text &&
      text.indexOf(question.quote) === text.lastIndexOf(question.quote) &&
      text.indexOf(chosen.quote) === text.lastIndexOf(chosen.quote) &&
      samePassage(texts, question, chosen);
    if (!retained && !dismissed && !respected) {
      const why = hits.length === 1 && invalidCue !== -1
        ? '（复核的第 ' + (invalidCue + 1) + ' 处旁证在对应原文中找不到，暂不能据此判断）'
        : '';
      gaps.push(question.filePath + '的首次阅读疑点尚未逐条处理：' + question.quote + why);
      if (trace)
        gaps.push(question.filePath + '第' + question.window + '段读不清的位置或因果没有形成可处理意见。');
    }
  }
  return gaps;
}
