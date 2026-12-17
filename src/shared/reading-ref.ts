import type { AgentRole, AgentTaskRecord, ManuscriptFinding, ReadingRef } from './types.js';

type Reader = 'canon-keeper' | 'editor' | 'style-coach';
export type ReadingDepth = 'low' | 'medium' | 'high';

export function readsManuscript(role: AgentRole): role is Reader {
  return role === 'canon-keeper' || role === 'editor' || role === 'style-coach';
}

export function isReadingDepth(value: unknown): value is ReadingDepth {
  return value === 'low' || value === 'medium' || value === 'high';
}

export function readingDepthFor(role: Reader): ReadingDepth {
  return role === 'style-coach' ? 'low' : role === 'canon-keeper' ? 'medium' : 'high';
}

export const wholeReadingRequest = '按这条建议调整本章，只改必要的地方。原文更好时，请保留原文。';

export function sameReadingRef(first?: ReadingRef, second?: ReadingRef) {
  return first?.runId === second?.runId && first?.index === second?.index && first?.range === second?.range;
}

// Deliberately keep the assistant's words out of author intent, search
// signals, series preferences and the next task's continuation summary.
export function readingAdvice(finding: ManuscriptFinding, range: ReadingRef['range']) {
  return [
    range === 'chapter' ? '涉及原句「' + finding.sources[0].quote + '」' : '',
    finding.observation,
    finding.advice ? '可选改法　' + finding.advice : '',
    finding.preserve ? '原文的可取之处　' + finding.preserve : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The author can preview exactly what the next read will see. No chain of
 * past messages, and no arbitrary truncation halfway through a surrogate. */
export function excerptOfReply(run: Pick<AgentTaskRecord, 'objective' | 'finalMessage'>) {
  const limit = (text: string, n: number) =>
    text.length <= n ? text : text.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
  return {
    objective: limit(run.objective, 900),
    summary: run.finalMessage ? limit(run.finalMessage, 800) : undefined,
  };
}
