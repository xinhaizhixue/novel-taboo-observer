import { batchLimit, findInText, oversizedEdit } from './literal-find.js';
import { sameAuthorNotes, searchableProse } from './manuscript.js';
import { editableText } from './text-position.js';

export interface ReplaceRule {
  find: string;
  replacement: string;
}
export interface ReplaceRange extends ReplaceRule {
  from?: string;
  to?: string;
}
export interface ReplaceExcerpt {
  left: string;
  right: string;
  line: number;
}
export interface ChapterHits {
  path: string;
  hits: ReplaceExcerpt[];
}
export interface ReplacementPreview extends ReplaceRule {
  id: string;
  chapters: ChapterHits[];
  scanned: number;
  skipped: string[];
}
export interface ReplacementReceipt extends ReplaceRule {
  id: string;
  createdAt: string;
  paths: string[];
  count: number;
  unavailable?: string;
}
// Matches are numbered once across the ordered preview. The renderer
// never supplies paths, offsets, file hashes, or replacement bytes to apply.
export type ReplacementDecision =
  | { action: 'apply'; id: string; chosen: number[] }
  | { action: 'undo'; id: string };
export interface ReplacementResult {
  paths: string[];
  count: number;
  undo?: ReplacementReceipt;
  warning?: string;
}

export function replacementIssue(rule: ReplaceRule) {
  const valid = (s: unknown) =>
    editableText(s) && s.length <= 128 && !/[\r\n\u2028\u2029]/.test(s) && !!s.replace(/[\s\u200b]/g, '');
  if (!rule || !valid(rule.find) || !valid(rule.replacement))
    return '请填写原词和新词，各限一行、128 个字符，不能整批删空。';
  if (rule.find === rule.replacement) return '原词与新词相同。';
  if (rule.replacement.includes('<!--')) return '替换不能新增隐藏批注。';
  return '';
}
export function prosePositions(content: string, find: string, remaining = batchLimit) {
  const { starts } = findInText(searchableProse(content), find, remaining + 1);
  if (starts.length > remaining)
    throw new Error('命中超过 ' + batchLimit.toLocaleString('zh-CN') + ' 处。请缩小章节范围，分批预览。');
  return starts;
}

export function excerptPositions(content: string, find: string, positions: number[]): ReplaceExcerpt[] {
  const visible = content.includes('<!--') ? searchableProse(content) : content;
  let line = 1,
    pos = 0;
  return positions.map((start) => {
    for (; pos < start; pos++) {
      const c = content[pos];
      if (c === '\n' || (c === '\r' && content[pos + 1] !== '\n')) line++;
    }
    const end = start + find.length;
    const left = visible
      .slice(Math.max(0, start - 66), start)
      .split(/[\r\n\0]/)
      .at(-1)!;
    const right = visible.slice(end, end + 66).split(/[\r\n\0]/, 1)[0];
    const l = Array.from(left),
      r = Array.from(right);
    return {
      line,
      left: (l.length > 30 ? '…' : '') + l.slice(-30).join(''),
      right: r.slice(0, 30).join('') + (r.length > 30 ? '…' : ''),
    };
  });
}

export function replaceProse(before: string, rule: ReplaceRule, starts: number[]) {
  const problem = replacementIssue(rule);
  if (problem) throw new Error(problem);
  const { find, replacement } = rule;
  if (!Array.isArray(starts) || !starts.length || oversizedEdit(starts.length, find, replacement))
    throw new Error('请选择要改的文字，再预览一次。');
  const actual = prosePositions(before, find);
  let from = 0,
    cursor = 0;
  const parts: string[] = [];
  for (const start of starts) {
    while (cursor < actual.length && actual[cursor] < start) cursor++;
    if (!Number.isSafeInteger(start) || start < from || actual[cursor] !== start)
      throw new Error('原文位置已变，请重新预览。');
    parts.push(before.slice(from, start), replacement);
    from = start + find.length;
    cursor++;
  }
  parts.push(before.slice(from));
  const after = parts.join('');
  if (!sameAuthorNotes(before, after)) throw new Error('替换会改变批注的边界。请回到本章核对。');
  return after;
}
