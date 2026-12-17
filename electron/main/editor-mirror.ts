import type { InterruptedDocument, WorkbenchApi } from '../../src/shared/types.js';
import { hashText } from './utils.js';

export type BufferedDraft = Pick<InterruptedDocument, 'hash' | 'content' | 'baseContent' | 'mergeDraft'> & {
  dirty: true;
};
type Input = Parameters<WorkbenchApi['updateBufferState']>[0];

/** The initial disk text is sent once per dirty version, not on every
 * keystroke. Never invent a common ancestor from a newer disk read. */
export function mirroredDraft(input: Input, previous?: BufferedDraft): BufferedDraft {
  const { content, hash, mergeDraft, baseContent } = input;
  if (
    typeof content !== 'string' ||
    !hash ||
    typeof hash !== 'string' ||
    (mergeDraft !== undefined &&
      (!mergeDraft ||
        typeof mergeDraft.content !== 'string' ||
        typeof mergeDraft.comparedHash !== 'string' ||
        !mergeDraft.comparedHash))
  )
    throw new Error('编辑状态不完整，保留上次未保存的输入。');
  const verified =
    typeof baseContent === 'string' &&
    (hash === 'missing' ? baseContent === '' : hashText(baseContent) === hash);
  return {
    dirty: true,
    content,
    hash,
    baseContent: verified ? baseContent : previous?.hash === hash ? previous.baseContent : undefined,
    ...(mergeDraft
      ? { mergeDraft: { content: mergeDraft.content, comparedHash: mergeDraft.comparedHash } }
      : {}),
  };
}
