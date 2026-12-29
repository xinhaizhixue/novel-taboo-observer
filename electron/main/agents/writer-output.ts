import { z } from 'zod';
import type { AgentRunRequest, FileReadResult } from '../../../src/shared/types.js';
import { checkKeptLines } from '../../../src/shared/kept-lines.js';
import { hasDraftedChapter, manuscriptBody, sameAuthorNotes } from '../../../src/shared/manuscript.js';
import { editorText, uniqueOriginal } from '../../../src/shared/text-position.js';
import { canKeep, chapterHeadings, deliveryInstructions, DELIVERY_SCHEMA, prepareDelivery } from './delivery.js';
import { firstPartOf, joinParts, nextPart, variantOf } from './writer-variant.js';
import { parseObject } from './structured-result.js';

const actions = ['write', 'keep', 'ask'] as const;
const response = z.object({ action: z.enum(actions), text: z.string() }).strict();
const proseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'text'],
  properties: { action: { type: 'string', enum: actions }, text: { type: 'string' } },
};

/** A single fixed destination needs no model-generated path, edit instruction or source citation. */
export function writingFormat(input: AgentRunRequest) {
  const paths = input.writePaths ?? input.scope;
  if (
    input.role !== 'writer' ||
    input.mode === 'baseline' ||
    paths.length !== 1 ||
    variantOf(input) === 'legacyOutput'
  )
    return 'edits';
  if (input.passage) {
    if (/^\s*#|<!--/u.test(input.passage.quote)) return 'edits';
    return 'passage';
  }
  if (input.mode === 'continue') return 'append';
  if (input.mode === 'reread') {
    const row = input.contextPack?.items.find(item =>
      item.kind === 'current-buffer' && item.included && item.source === paths[0]);
    if (row && !row.truncated && !row.content.includes('<!--') && chapterHeadings(row.content).length <= 1) {
      const body = manuscriptBody(row.content);
      if (!chapterHeadings(body).length && uniqueOriginal(row.content, body)) return 'chapter';
    }
  }
  return 'edits';
}
export function outputSchema(input: AgentRunRequest) {
  return writingFormat(input) === 'edits' ? DELIVERY_SCHEMA : proseSchema;
}
export function outputInstructions(input: AgentRunRequest) {
  const format = writingFormat(input);
  if (format === 'edits') return deliveryInstructions(input);
  checkKeptLines(input, input.writePaths ?? input.scope);
  const first = firstPartOf(input);
  return [
    first && nextPart(first, !!input.twoPartFromHash),
    '交稿选 write，text 里只写可以直接读的正文，保留中文段落，不加说明。',
    format === 'append'
      ? '只写接下来的文字，不重复章题或已有正文。'
      : format === 'chapter'
      ? '只交还这一章的完整正文，不重写章题，不添加标题或批注。'
      : '只交所选文字的完整替代稿。选段为\n' + JSON.stringify(input.passage!.quote),
    input.keepPassages?.length &&
      '以下原句请在原处逐字保留\n' + JSON.stringify(input.keepPassages.map((row) => row.quote)),
    canKeep(input) && '原文更合适可选 keep，text 简述值得留下的地方。',
    '确实缺少必须由作者决定的事才选 ask，在 text 里问一句。',
  ]
    .filter(Boolean)
    .join('\n');
}
function preserveEdges(source: string, value: string) {
  const start = source.slice(0, source.length - source.trimStart().length);
  const end = source.slice(source.trimEnd().length);
  return start + value.trim() + end;
}
export function prepareWriting(
  input: AgentRunRequest,
  targets: Map<string, FileReadResult>,
  message: string
) {
  const raw = parseObject(message);
  const format = writingFormat(input);
  if (format === 'edits') return prepareDelivery(input, targets, raw);
  if (message.trim()[0] !== '{' || message.trim().at(-1) !== '}')
    throw new Error('正文交付中夹带了额外信息，未采用本次回复。');
  const answer = response.safeParse(raw);
  if (!answer.success) throw new Error('没收到这次的完整稿件，原文未动。');
  const { action, text } = answer.data;
  if (action !== 'write')
    return prepareDelivery(input, targets, { disposition: action, summary: text, files: [] });
  const path = (input.writePaths ?? input.scope)[0];
  const target = targets.get(path);
  if (
    input.passage &&
    (!target ||
      input.passage.filePath !== path ||
      input.passage.hash !== target.hash ||
      target.content.slice(input.passage.start, input.passage.end) !== input.passage.quote)
  )
    throw new Error('选段已变化，原文未动。');
  if (
    !target ||
    targets.size !== 1 ||
    !hasDraftedChapter(text) ||
    /^[\t \u3000]*(?:```|#{1,6}\s+)/mu.test(text)
  )
    throw new Error('交稿缺正文或夹带了标题、代码框，请检查本次回复。原文未动。');
  const quote = input.passage?.quote;
  const first = firstPartOf(input);
  if (first && (format !== 'append' || (hasDraftedChapter(target.content)
    ? input.twoPart !== true || input.twoPartFromHash !== target.hash
    : input.twoPartFromHash !== undefined)))
    throw Error('接收前段前章内已有正文，未交稿。');
  if (input.twoPartFromHash !== undefined) {
    const original = manuscriptBody(target.content).replace(/\r\n?/g, '\n');
    const added = text.trim().replace(/\r\n?/g, '\n');
    if (format !== 'append' || input.twoPart !== true || !original || input.twoPartFromHash !== target.hash)
      throw Error('保存稿已变化，未交稿。');
    if (added === original || (original.length >= 50 && added.includes(original)))
      throw Error('本次新增重复了原稿，未写入。');
  }
  const replacement = first ? joinParts(first,text) : quote ? preserveEdges(quote, text) : text.trim();
  if (format === 'chapter') {
    const original = manuscriptBody(target.content);
    if (!input.contextPack?.items.some(row => row.kind === 'current-buffer' && row.included &&
        row.source === path && row.content === target.content && row.hash === target.hash))
      throw new Error('本章已变化，未采用试改。');
    if (replacement.includes('<!--') || chapterHeadings(replacement).length)
      throw new Error('试稿夹带了标题或批注，原文未动。');
    if (editorText(replacement) === editorText(original))
      return prepareDelivery(input, targets, { disposition: 'keep', summary: '试稿与原文相同，保留原文。', files: [] });
    return prepareDelivery(input, targets, {
      disposition: 'edit',
      summary: '通读后试改本章正文。',
      files: [{ path, changes: [{ kind: 'replace', original, replacement }] }],
    });
  }
  if (
    !quote &&
    hasDraftedChapter(target.content) &&
    (replacement === target.content.trim() ||
      (target.content.trim().length >= 50 && replacement.startsWith(target.content.trim())))
  )
    throw new Error('回复重复了已有正文，原文未动。');
  if (!sameAuthorNotes(quote ?? '', replacement))
    throw new Error('正文中的作者批注发生变化，未采用本次回复。');
  if (quote && quote === replacement && canKeep(input)) {
    return prepareDelivery(input, targets, {
      disposition: 'keep',
      summary: '选段与原文相同，保留原文。',
      files: [],
    });
  }
  const result = prepareDelivery(input, targets, {
    disposition: 'edit',
    summary: quote ? '已替换所选文字。' : '新正文已接在原稿末尾。',
    files: [{ path, changes: [{ kind: format, original: '', replacement }] }],
  });
  if (!sameAuthorNotes(target.content, result.edits[0].after))
    throw new Error('本次接写改变了作者批注，已保留原稿。');
  return result;
}
