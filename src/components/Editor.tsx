import { invalidPaste, pastedText } from '../lib/paste';
import { foundLayer } from '../lib/chapter-find';
import { proseKeys } from '../lib/prose-keys';
import { createElement, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { withoutAuthorNotes } from '../shared/manuscript';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { commonmarkLanguage, pasteURLAsLink } from '@codemirror/lang-markdown';
import { editorText, originalNewlines, sourceOffsets } from '../shared/text-position';
import { rememberPosition, restorePosition, storedPosition, movePosition } from '../lib/editor-position';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { commentDecorationKey, observerCommentLayer, updateObserverComments } from '@/lib/editor-comments';
import type { ObserverComment } from '@/shared/types';

interface EditorProps {
  positionKey?: string;
  onSelection?(length: number, from: number): void;
  value: string;
  comments: ObserverComment[];
  readOnly: boolean;
  focusMode: boolean;
  onChange(value: string): void;
  onComposition?(active: boolean): void;
  onBlur(): void;
  onCreate(view: EditorView): void;
}

const EDITOR_EXTENSIONS = [
  EditorView.contentAttributes.of({ 'aria-label': '文稿编辑区' }),
  // Prose uses CommonMark, including comments and links. Avoid installing
  // nested HTML/JS/CSS completion and parsing in every chapter.
  commonmarkLanguage,
  pasteURLAsLink,
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: tags.heading, class: 'prose-heading' },
      { tag: [tags.meta, tags.processingInstruction, tags.comment], class: 'prose-markup' },
      { tag: tags.strong, class: 'prose-strong' },
      { tag: tags.emphasis, class: 'prose-emphasis' },
      { tag: tags.link, class: 'prose-link' },
    ])
  ),
  proseKeys,
  foundLayer,
  EditorView.lineWrapping,
  observerCommentLayer,
];
const BASIC_SETUP = {
  syntaxHighlighting: false,
  defaultKeymap: false,
  searchKeymap: false,
  allowMultipleSelections: false,
  crosshairCursor: false,
  closeBracketsKeymap: false,
  foldKeymap: false,
  completionKeymap: false,
  lintKeymap: false,
  indentOnInput: false,
  lineNumbers: false,
  foldGutter: false,
  highlightActiveLineGutter: false,
  highlightActiveLine: false,
  bracketMatching: false,
  autocompletion: false,
  closeBrackets: false,
  rectangularSelection: false,
};

export function Editor({
  positionKey,
  onComposition,
  onSelection,
  value,
  comments,
  readOnly,
  focusMode,
  onChange,
  onBlur,
  onCreate,
}: EditorProps) {
  // The parent also renders for CLI progress. Callback identity must not cause
  // @uiw/react-codemirror to dispatch StateEffect.reconfigure on every token.
  const callbacks = useRef({ onChange, onBlur, onCreate, onSelection, onComposition });
  useLayoutEffect(() => {
    callbacks.current = { onChange, onBlur, onCreate, onSelection, onComposition };
  });
  const [pasteFailed, rejectPaste] = useState(false);
  useEffect(() => {
    if (!pasteFailed) return;
    const timer = window.setTimeout(() => rejectPaste(false), 6500);
    return () => window.clearTimeout(timer);
  }, [pasteFailed]);
  const [view, setView] = useState<EditorView | null>(null);
  const source = useRef(value);
  useLayoutEffect(() => {
    source.current = value;
  }, [value]);
  const handleChange = useCallback((content: string, update: ViewUpdate) => {
    const before = source.current;
    // Preserve untouched parts of mixed CRLF/LF files, including consecutive edits before re-render.
    if (before.includes('\r') && editorText(before) === update.startState.doc.toString()) {
      let last = 0,
        next = '';
      const offset = sourceOffsets(before);
      const lineBreak = originalNewlines(before, '\n');
      update.changes.iterChanges((from, to, _a, _b, inserted) => {
        next += before.slice(last, offset(from)) + inserted.toString().replaceAll('\n', lineBreak);
        last = offset(to);
      });
      content = next + before.slice(last);
    }
    source.current = content;
    callbacks.current.onChange(content);
  }, []);
  const handleUpdate = useCallback((update: ViewUpdate) => {
    if (!update.selectionSet && !update.docChanged) return;
    const main = update.state.selection.main;
    if (main.empty && update.startState.selection.main.empty) return;
    callbacks.current.onSelection?.(main.to - main.from, main.from);
  }, []);
  const composing = useRef(false);
  const endTimer = useRef<number | undefined>(undefined);
  const startComposition = useCallback(() => {
    window.clearTimeout(endTimer.current);
    if (composing.current) return;
    composing.current = true;
    callbacks.current.onComposition?.(true);
  }, []);
  const endComposition = useCallback(() => {
    if (!composing.current) return;
    window.clearTimeout(endTimer.current);
    // Chromium may dispatch the final input after compositionend. Cover
    // both event orders and the blur-only cancellation path.
    endTimer.current = window.setTimeout(() => {
      composing.current = false;
      callbacks.current.onComposition?.(false);
    }, 0);
  }, []);
  useLayoutEffect(
    () => () => {
      window.clearTimeout(endTimer.current);
      if (composing.current) callbacks.current.onComposition?.(false);
      composing.current = false;
    },
    []
  );
  const handleBlur = useCallback(() => {
    endComposition();
    callbacks.current.onBlur();
  }, [endComposition]);
  const handleCreate = useCallback((editor: EditorView) => {
    setView(editor);
    callbacks.current.onCreate(editor);
  }, []);
  const cursorOwner = useRef<{ view: EditorView; key: string } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!view || !positionKey) return;
    const last = cursorOwner.current;
    cursorOwner.current = { view, key: positionKey };
    if (last?.view === view && last.key !== positionKey) movePosition(last.key, positionKey);
    else {
      const previous = storedPosition(positionKey);
      if (previous) restorePosition(view, previous);
    }
    const store = () => rememberPosition(positionKey, view);
    let timer = 0;
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(store, 300);
    };
    view.scrollDOM.addEventListener('scroll', schedule);
    window.addEventListener('pagehide', store);
    window.addEventListener('blur', store);
    return () => {
      view.scrollDOM.removeEventListener('scroll', schedule);
      window.removeEventListener('pagehide', store);
      window.removeEventListener('blur', store);
      clearTimeout(timer);
      store();
    };
  }, [view, positionKey]);
  const marks = !value.includes('\r')
    ? comments
    : comments.map((comment) => {
        const { start, quote } = comment.anchor;
        const offset = editorText(value.slice(0, start)).length;
        return {
          ...comment,
          anchor: {
            ...comment.anchor,
            start: offset,
            end: offset + editorText(quote).length,
            quote: editorText(quote),
          },
        };
      });
  const decorationKey = commentDecorationKey(marks);
  useEffect(() => {
    if (view) view.dispatch({ effects: updateObserverComments.of(marks) });
    // Refresh only when visible annotation data changes, not on cloned reports.
  }, [view, decorationKey]);
  return (
    <div
      className={`editor-shell ${focusMode ? 'focus-mode' : ''}`}
      onPasteCapture={(event) => {
        if (readOnly) return;
        if (pastedText(event.clipboardData) === undefined) {
          event.preventDefault();
          event.stopPropagation();
          rejectPaste(true);
        } else rejectPaste(false);
      }}
      onBlur={handleBlur}
      onCompositionStartCapture={startComposition}
      onCompositionEndCapture={endComposition}
    >
      {pasteFailed && (
        <p className="editor-paste-warning" role="alert">
          {invalidPaste}
        </p>
      )}
      <CodeMirror
        value={editorText(value)}
        height="100%"
        extensions={EDITOR_EXTENSIONS}
        editable={!readOnly}
        readOnly={readOnly}
        basicSetup={BASIC_SETUP}
        theme="none"
        onChange={handleChange}
        onUpdate={handleUpdate}
        indentWithTab={false}
        onCreateEditor={handleCreate}
      />
    </div>
  );
}

// Preview the same saved text without author notes. A pasted chapter may
// use only single newlines, including immediately after a heading.
export const MarkdownPreview = memo(function MarkdownPreview({ content }: { content: string }) {
  const blocks: React.ReactElement[] = [];
  let lines: string[] = [];
  let list = false;
  function flush() {
    if (!lines.length) return;
    blocks.push(
      list ? (
        <ul key={blocks.length}>
          {lines.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : (
        <p key={blocks.length}>{lines.join('\n')}</p>
      )
    );
    lines = [];
  }
  for (const line of withoutAuthorNotes(editorText(content)).split('\n')) {
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = line.match(/^[ \t]{0,3}(#{1,6})[\t \u3000]+(.+)$/);
    if (heading) {
      flush();
      blocks.push(createElement('h' + heading[1].length, { key: blocks.length }, heading[2]));
      continue;
    }
    const item = line.match(/^[ \t]{0,3}[-*][ \t\u3000]+(.+)$/);
    if (list !== !!item) flush();
    list = !!item;
    lines.push(item ? item[1] : line);
  }
  flush();
  return (
    <article className="markdown-preview" tabIndex={0} aria-label="正文预览">
      {blocks}
    </article>
  );
});
