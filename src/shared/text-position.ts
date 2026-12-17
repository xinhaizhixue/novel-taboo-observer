// A lone UTF-16 surrogate would silently turn into U+FFFD in a UTF-8 file.
// With /u, a valid pair (e.g. a CJK extension character) is one scalar.
export function editableText(content: unknown): content is string {
  return typeof content === 'string' && !/[\0\uD800-\uDFFF]/u.test(content);
}
export function requireEditableText(content: unknown): asserts content is string {
  if (!editableText(content))
    throw new Error('稿件里有异常字符，未写入。请撤销最后一次输入或重新复制这段文字。');
}

/** Editor positions are UTF-16 with one character per line break. File offsets are exact. */
export function editorText(text: string) {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

// One forward pass across CRLF boundaries for a batch of sorted editor changes.
export function sourceOffsets(source: string) {
  let next = source.indexOf('\r\n'),
    extra = 0,
    previous = 0;
  return (index: number) => {
    if (index < previous) {
      next = source.indexOf('\r\n');
      extra = 0;
    }
    previous = index;
    while (next >= 0 && next < index + extra) {
      extra++;
      next = source.indexOf('\r\n', next + 2);
    }
    return index + extra;
  };
}

export function sourceSelection(source: string, from: number, to: number) {
  const offset = sourceOffsets(source);
  const start = offset(from);
  const end = offset(to);
  return { start, end, quote: source.slice(start, end) };
}

export function originalNewlines(source: string, insert: string) {
  const eol = source.match(/\r\n?|\n/)?.[0] ?? '\n';
  return editorText(insert).replaceAll('\n', eol);
}

export function uniqueOriginal(source: string, quote: string) {
  const plain = editorText(source);
  const needle = editorText(quote);
  const index = plain.indexOf(needle);
  if (!needle || index < 0 || index !== plain.lastIndexOf(needle)) return;
  return sourceSelection(source, index, index + needle.length);
}
