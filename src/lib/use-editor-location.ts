import { useCallback, useEffect, useState, type RefObject } from 'react';
import { EditorView } from '@codemirror/view';
import { editorText } from '../shared/text-position';
import { type DocumentSession, type BufferState, sameDraft } from './document-session';

export type TextLocation = {
  path: string;
  start: number;
  end: number;
  quote: string;
  caretOnly?: boolean;
  keepFocus?: boolean;
};

export function revealLocation(editor: EditorView, source: string, location: TextLocation) {
  const { start, end, quote } = location;
  if (
    editor.composing ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    end > source.length ||
    end !== start + quote.length ||
    source.slice(start, end) !== quote
  )
    return false;
  const plain = editorText(source);
  if (plain !== editor.state.doc.toString()) return false;
  const from = editorText(source.slice(0, start)).length;
  const to = from + editorText(quote).length;
  if (to > plain.length || plain.slice(from, to) !== editorText(quote)) return false;
  editor.dispatch({
    selection: { anchor: from, head: location.caretOnly ? from : to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  if (!location.keepFocus) editor.focus();
  return true;
}

/** Bind delayed jumps to the exact tab and draft, including unsaved text.
 * Navigation must never steal a composition or select a later edit for replacement. */
export function useEditorLocation(
  documents: DocumentSession,
  editorRef: RefObject<EditorView | null>,
  visible: boolean,
  notify: (value: { kind: 'info'; text: string }) => void
) {
  const [pending, request] = useState<{ target: TextLocation; source: BufferState }>();
  useEffect(() => {
    if (!pending) return;
    function finish(message?: string) {
      request((previous) => (previous === pending ? undefined : previous));
      if (message) notify({ kind: 'info', text: message });
    }
    if (!visible) {
      finish();
      return;
    }
    const { target, source } = pending;
    let attempts = 0,
      frame = 0;
    const select = () => {
      const view = editorRef.current;
      const current = documents.current;
      if (!sameDraft(current, source) || target.path !== source.path) {
        finish('稿件已经变化，未跳转。请重新选择要看的原句。');
        return;
      }
      if (current?.composing || view?.composing) {
        finish('请先完成输入法选字，再定位原句。');
        return;
      }
      if (current?.conflict) {
        finish('有两个版本待核对，暂不定位原句。');
        return;
      }
      if (!view?.dom.isConnected || editorText(source.content) !== view.state.doc.toString()) {
        if (++attempts < 20) frame = requestAnimationFrame(select);
        else finish('编辑器尚未显示这份稿件，请重新定位。');
        return;
      }
      finish(
        revealLocation(view, source.content, target) ? undefined : '原句已经变动，暂不定位。请核对当前稿。'
      );
    };
    frame = requestAnimationFrame(select);
    return () => cancelAnimationFrame(frame);
  }, [pending, visible, documents, editorRef, notify]);
  return useCallback(
    (target: TextLocation | undefined) => {
      const source = documents.current;
      request(target && source && source.path === target.path ? { target, source } : undefined);
    },
    [documents]
  );
}
