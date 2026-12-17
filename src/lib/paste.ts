import { editableText } from '../shared/text-position';

/** A paste without plain text can otherwise be interpreted as replacement by
 * an empty string or a local file URI. Whitespace alone can be intentional. */
export function pastedText(data: Pick<DataTransfer, 'getData'> | null | undefined) {
  try {
    const text = data?.getData('text/plain');
    if (editableText(text) && text.length) return text;
  } catch {
    // Clipboard access can be unavailable or revoked while a window is switching.
  }
}
export const invalidPaste = '没有读到可用的纯文字，未粘贴。请重新复制后再试。';
