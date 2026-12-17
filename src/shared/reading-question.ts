import { readingText } from './manuscript.js';
import type { ObserverRunRequest } from './types.js';

export const QUESTION_LIMIT = 500;
export const SELECTION_LIMIT = 6000;
export const READING_MARGIN = 450;

// The author sees the same redacted window as the reading assistant.
export function readingWindow(content: string, range: { start: number; end: number }, margin = READING_MARGIN) {
  const text = readingText(content);
  const { start, end } = range;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > text.length ||
    !text.slice(start, end).trim()
  )
    throw new Error('选段与正文不符，请重新选择。');
  if (end - start > SELECTION_LIMIT) throw new Error('选段超过 6,000 字符，请选择更短的一段，或使用本章精读。');
  if (/[\udc00-\udfff]/u.test(text[start] ?? '') || /[\ud800-\udbff]/u.test(text[end - 1] ?? ''))
    throw new Error('请完整选择文字。');
  return {
    start,
    end,
    text: text.slice(start, end),
    before: text.slice(Math.max(0, start - margin), start).replace(/^[\udc00-\udfff]/u, ''),
    after: text.slice(end, end + margin).replace(/[\ud800-\udbff]$/u, ''),
  };
}

export function readingQuestion(input: ObserverRunRequest) {
  if (input.lens !== undefined) {
    const {selection, content} = input.snapshot;
    if (
      (input.lens !== 'reader' && input.lens !== 'editor') ||
      input.mode !== 'selection' || input.coverage || input.question !== undefined ||
      input.commentId || input.sourceWriterTaskId || input.selectedOnly !== undefined ||
      !selection || selection.start !== 0 || selection.end !== content.length
    ) throw new Error('请单独选择当前整章试读。');
    if (content.length>SELECTION_LIMIT) throw new Error('本章超过 6,000 字符，请用精读，或选取一段查看。');
  }
  if (
    input.selectedOnly !== undefined &&
    (input.selectedOnly !== true || input.mode !== 'selection' || input.question === undefined)
  )
    throw new Error('只有手动选段提问能选择不附前后文。');
  if (input.mode === 'explain' || input.question === undefined) return;
  if (
    input.mode !== 'selection' ||
    input.coverage ||
    input.sourceWriterTaskId ||
    input.commentId ||
    typeof input.question !== 'string' ||
    !input.question.trim() ||
    input.question.length > QUESTION_LIMIT
  )
    throw new Error('请为手动选段填写 1 到 ' + QUESTION_LIMIT + ' 字符的阅读问题。');
  return input.question.trim();
}
