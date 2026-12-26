import type { ReviewEvidence, ReviewReport } from '../shared/types';

type Item = ReviewEvidence & { index: number };

/** Only a display pairing. The renderer doesn't have the reviewed text to
 * disambiguate shorter quotations or to revalidate the report. Keep both
 * original indices for the trip back from the editor. */
export function readingQuestions(report: Pick<ReviewReport, 'coldReading' | 'coldResolutions'>) {
  const questions = (report.coldReading?.readings ?? []).flatMap(({ filePath, frictions }, chapter) =>
    frictions.map((item, index) => ({ ...item, filePath, chapter, index }))
  );
  const decisions = (report.coldResolutions ?? []).map((row, index) => ({ ...row, index }));
  const key = (item: Item) => JSON.stringify([item.filePath, item.quote]);
  function unique<T extends Item>(rows: T[]) {
    const byQuote = new Map<string, T | undefined>();
    for (const row of rows) {
      const id = key(row);
      if (row.quote.trim()) byQuote.set(id, byQuote.has(id) ? undefined : row);
    }
    return byQuote;
  }
  const first = unique(questions);
  const second = unique(decisions);
  const pairs = questions.map((question) => {
    const id = key(question);
    return { question, decision: first.get(id) && second.get(id) };
  });
  const separate = decisions.filter((row) => !first.get(key(row)) || !second.get(key(row)));
  return { pairs, separate };
}
