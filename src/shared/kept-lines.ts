import type { AgentRunRequest, FileReadResult, Passage } from './types.js';

type Scope = Pick<AgentRunRequest, 'role' | 'mode' | 'passage' | 'keepPassages'>;
type Source = Pick<FileReadResult, 'content' | 'hash'>;
export const lineLimit = 8;
// A triple click or Shift+Down often includes the end of a paragraph.
// Keep the actual words, including indentation. Offsets refer to the
// original text, so a CRLF must still count as two UTF-16 positions.
export function linesFromSelection(selection: Passage, previous: Passage[] = []) {
  const lines = [...previous];
  let characters = lines.reduce((total, item) => total + item.quote.length, 0);
  for (const match of selection.quote.matchAll(/[^\r\n]+/g)) {
    const quote = match[0];
    if (!quote.trim()) continue;
    if (lines.length >= lineLimit) throw new Error('本次最多保留 8 处。请少选几行，或移除已选的原句。');
    if (quote.length > 500) throw new Error('其中一行超过 500 个字符。请只选这一行里要保留的部分。');
    if ((characters += quote.length) > 2000) throw new Error('保留的原句合计超过 2000 个字符。请缩短选段。');
    const start = selection.start + match.index;
    lines.push({ ...selection, start, end: start + quote.length, quote });
  }
  if (lines.length === previous.length) throw new Error('请在正文里选中要保留的文字。');
  return lines;
}

export function validKeptLines(input: unknown): input is Passage[] {
  return (
    Array.isArray(input) &&
    input.length <= lineLimit &&
    input.every(
      (row: Passage) =>
        !!row &&
        typeof row.filePath === 'string' &&
        !!row.filePath &&
        typeof row.hash === 'string' &&
        !!row.hash &&
        typeof row.quote === 'string' &&
        !!row.quote.trim() &&
        !/[\r\n\0]/u.test(row.quote) &&
        row.quote.length <= 500 &&
        Number.isSafeInteger(row.start) &&
        row.start >= 0 &&
        Number.isSafeInteger(row.end) &&
        row.end === row.start + row.quote.length
    ) &&
    input.reduce((size, row) => size + row.quote.length, 0) <= 2000
  );
}

export function sameLine(a: Passage, b: Passage) {
  return (
    a.filePath === b.filePath &&
    a.hash === b.hash &&
    a.start === b.start &&
    a.end === b.end &&
    a.quote === b.quote
  );
}
export function sameLines(a: Passage[] = [], b: Passage[] = []) {
  return a.length === b.length && a.every((item, index) => sameLine(item, b[index]));
}

// A line is a per-attempt textual constraint. It confers no permission to
// edit, include another file or re-use evidence from an earlier revision.
export function checkKeptLines(input: Scope, paths: string[], source?: (file: string) => Source | undefined) {
  const lines = input.keepPassages;
  if (lines === undefined) return;
  if (!validKeptLines(lines))
    throw new Error('每次最多保留 8 处单行原句，每处不超过 500 个字符，合计不超过 2000 个字符。');
  if (!lines.length) return;
  if (input.role !== 'writer' || !input.mode || ['baseline', 'continue'].includes(input.mode))
    throw new Error('请在修改原稿时指定要保留的原句。');
  const area = input.passage;
  for (const [index, line] of lines.entries()) {
    if (!paths.includes(line.filePath)) throw new Error('要保留的原句不属于这次修改的章节。');
    if (
      area &&
      (area.filePath !== line.filePath ||
        area.hash !== line.hash ||
        area.start > line.start ||
        line.end > area.end)
    )
      throw new Error('本次只改原选段，请在选段内指定保留的原句。');
    if (
      lines
        .slice(0, index)
        .some((other) => other.filePath === line.filePath && line.start < other.end && line.end > other.start)
    )
      throw new Error('这处原句与已有选择重叠了。');
    if (!source) continue;
    const file = source(line.filePath);
    if (!file || file.hash !== line.hash || file.content.slice(line.start, line.end) !== line.quote)
      throw new Error('要保留的原句或稿件版本有变化，请按当前稿重新选择。');
    if (file.content.indexOf(line.quote) !== file.content.lastIndexOf(line.quote))
      throw new Error('这段文字在本章出现了多次，请多选几个字，让原句可以准确定位。');
  }
}

type Edit = { start: number; end: number; replacement: string };
export function confirmKeptLines(lines: Passage[] = [], path: string, edits: Edit[], result: string) {
  let after = 0;
  for (const line of lines.filter((item) => item.filePath === path).sort((a, b) => a.start - b.start)) {
    const index = result.indexOf(line.quote);
    if (
      index < after ||
      result.lastIndexOf(line.quote) !== index ||
      edits.some(
        (edit) =>
          edit.start < line.end &&
          edit.end > line.start &&
          (edit.start > line.start || edit.end < line.end || !edit.replacement.includes(line.quote))
      )
    )
      throw new Error('本轮改动没有按要求保留原句「' + line.quote.slice(0, 40) + '」。所有章节均未写入。');
    after = index + line.quote.length;
  }
}
