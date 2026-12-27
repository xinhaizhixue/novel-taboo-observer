// The manuscript stays unnumbered. Rebuild the address table from exactly
// the text shown to the comparison reader, never from an assembled revision.
export function numberedReading(source: string, side: 'L' | 'R') {
  const passages = new Map<string, string>();
  const page = source.replace(/[^\r\n]+/g, (line) => {
    const quote = line.trim();
    if (!quote || /^#{1,6}(?:\s|$)/u.test(quote)) return line;
    const id = side + (passages.size + 1);
    passages.set(id, quote);
    return '〔' + id + '〕' + line;
  });
  return { page, passages };
}

/** Labels in a free-form question are suggestions, never proof of a defect. */
export function questionAddresses(question: string, contender: 'left' | 'right') {
  const result: { id: string; draft: '试改' | '原稿' }[] = [];
  const seen = new Set<string>();
  for (const [id] of question.matchAll(/(?<![a-zA-Z0-9_])[LR][1-9]\d{0,6}(?![a-zA-Z0-9_])/g)) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push({ id, draft: (id[0] === 'L') === (contender === 'left') ? '试改' : '原稿' });
    if (result.length === 8) break;
  }
  return result;
}
