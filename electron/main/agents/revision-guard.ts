import { previewMaterial } from '../../../src/shared/context-preview.js';
import { revisionReading } from '../../../src/shared/reading-votes.js';
import { hasDraftedChapter, readingText } from '../../../src/shared/manuscript.js';
import type { AgentRunRequest, AgentTaskRecord } from '../../../src/shared/types.js';
import type { FileDelivery } from './delivery.js';
import { revisionChoice } from './revision-choice.js';
import { hashText } from '../utils.js';

export function checkRevisionRequest(input: AgentRunRequest) {
  if (input.mode === 'reread') {
    const current = input.contextPack?.items.filter((row) => row.kind === 'current-buffer' && row.included) ?? [];
    const [draft] = current;
    if (
      !input.compareRevision || input.passage || input.commentIds?.length || input.readingRef ||
      input.authorReviewId || input.chapterReplyId || current.length !== 1 || draft.truncated ||
      draft.source !== input.writePaths?.[0] || !hasDraftedChapter(draft.content) ||
      hashText(draft.content) !== draft.hash
    )
      throw Error('通读改一版需要完整的本章原稿和匿名比较。请回到本章，从“帮我写”重新选择。');
  }
  if (input.compareRevision === undefined || input.compareRevision === false) return;
  if (
    input.compareRevision !== true ||
    input.role !== 'writer' ||
    input.historyGrant ||
    input.allowNetwork ||
    !['polish', 'revise', 'rewrite', 'compress', 'expand', 'dialogue', 'reread'].includes(input.mode ?? '') ||
    input.writePaths?.length !== 1 ||
    !input.writePaths[0].startsWith('manuscript/')
  )
    throw Error('两稿比较仅支持本次单章改稿或替换选段。');
}

/** The extra reader inherits no conversation, diagnosis or account of which
 * version was changed. Restrict a passage job to the exact original margins. */
export function revisionGuard(input: AgentRunRequest, edit: FileDelivery) {
  checkRevisionRequest(input);
  const rows = input.contextPack?.items.filter((row) => row.included) ?? [];
  const current = rows.find((row) => row.kind === 'current-buffer' && row.source === edit.path);
  if (
    !input.compareRevision ||
    !current ||
    edit.hash !== current.hash ||
    hashText(edit.before) !== edit.hash ||
    input.writePaths?.[0] !== edit.path ||
    !hasDraftedChapter(edit.before)
  )
    throw Error('原稿已变或没有可比较的正文。');
  let original = edit.before,
    candidate = edit.after;
  const range = input.passage;
  if (range) {
    const { start, end, quote } = range;
    const from = original.indexOf(current.content, Math.max(0, start - 750));
    if (
      range.filePath !== edit.path ||
      range.hash !== edit.hash ||
      !quote ||
      original.slice(start, end) !== quote ||
      from < 0 ||
      from > start ||
      from + current.content.length < end ||
      !candidate.startsWith(original.slice(0, start)) ||
      !candidate.endsWith(original.slice(end)) ||
      candidate.length < start + (original.length - end)
    )
      throw Error('试改范围与原选段不符，已保留原稿。');
    candidate = candidate.slice(from, candidate.length - (original.length - from - current.content.length));
    original = current.content;
  } else if (current.content !== original) throw Error('原稿并未完整提供，不能比较整章。');
  const materials = [
    range ? '只判断下列两份选段及相同的前后文，不能据此外推全章。' : '比较这两份章节。',
    '作者的要求\n' + input.objective,
    ...rows
      .filter(
        (row) =>
          ['author-note', 'author-profile', 'canon', 'workbench-state', 'manuscript'].includes(row.kind) &&
          row.source !== edit.path
      )
      .map((row) => row.title + '\n' + readingText(previewMaterial(row, true))),
  ].join('\n\n');
  const compare = revisionChoice(readingText(original), readingText(candidate), materials);
  return {
    ...compare,
    finish(message: string, stored: boolean): NonNullable<AgentTaskRecord['revisionVerdict']> {
      const { vote, contender, adopt } = compare.parse(message);
      return {
        ...vote,
        adopt,
        contender,
        stored,
        originalHash: edit.hash,
        candidateHash: hashText(edit.after),
        requestHash: hashText(compare.prompt),
      };
    },
  };
}

export function describeRevision(row: NonNullable<AgentTaskRecord['revisionVerdict']>) {
  const { preference, concern, decision } = revisionReading(row.choice, row.contender, row.adopt, row.risk);
  return [
    '独立比较 · ' + preference + ' · ' + decision,
    row.reason,
    concern && '尚需核对 · ' + concern,
    !row.adopt && row.stored && '试改另存于本地历史。',
  ]
    .filter(Boolean)
    .join('\n');
}
