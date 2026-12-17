import { EditorView } from '@codemirror/view';

export interface ReadingPosition {
  anchor: number;
  head: number;
  top: number;
  width: number;
  length: number;
}

// A remembered range can replace text on the first keystroke. Restore it only
// if the exact immutable document can still be compared. Never persist text.
type Original = WeakRef<EditorView['state']['doc']>;
const original = new WeakMap<ReadingPosition, Original>();
const recent = new Map<string, { value: string; doc: Original }>();

export function readingPosition(editor: EditorView): ReadingPosition {
  const { anchor, head } = editor.state.selection.main;
  const position = {
    anchor,
    head,
    top: editor.scrollDOM.scrollTop,
    width: editor.scrollDOM.clientWidth,
    length: editor.state.doc.length,
  };
  if (anchor !== head) original.set(position, new WeakRef(editor.state.doc));
  return position;
}

export function restorePosition(editor: EditorView, where: ReadingPosition) {
  if (
    !where ||
    ![where.anchor, where.head].every((v) => Number.isInteger(v) && v >= 0 && v <= editor.state.doc.length)
  )
    return;
  const unchanged = editor.state.doc.length === where.length;
  const wholeDocument = where.anchor !== where.head && Math.abs(where.anchor - where.head) === where.length;
  const keepRange = unchanged && !wholeDocument && original.get(where)?.deref()?.eq(editor.state.doc);
  const same = Math.abs(editor.scrollDOM.clientWidth - where.width) < 4 && unchanged;
  editor.dispatch({
    selection: { anchor: keepRange ? where.anchor : where.head, head: where.head },
    effects: same ? [] : [EditorView.scrollIntoView(where.head, { y: 'center' })],
  });
  if (same && Number.isFinite(where.top)) editor.scrollDOM.scrollTop = where.top;
}

/** Local view state only. No manuscript or selected text is stored. */
export function rememberPosition(key: string, editor: EditorView) {
  try {
    const position = readingPosition(editor);
    if (Math.abs(position.head - position.anchor) === position.length) position.anchor = position.head;
    const value = JSON.stringify(position);
    localStorage.setItem(key, value);
    recent.delete(key);
    const doc = original.get(position);
    if (doc && position.anchor !== position.head) {
      recent.set(key, { value, doc });
      if (recent.size > 64) recent.delete(recent.keys().next().value!);
    }
  } catch {
    /* Optional UI preference. */
  }
}

export function storedPosition(key: string): ReadingPosition | undefined {
  try {
    const value = localStorage.getItem(key);
    if (!value) return;
    const position = JSON.parse(value);
    if (!position || typeof position !== 'object') return;
    const cached = recent.get(key);
    if (cached?.value === value) original.set(position, cached.doc);
    return position;
  } catch {
    return undefined;
  }
}

export function positionKey(root: string, work: string | undefined, file: string) {
  return 'xuzhou:cursor:' + JSON.stringify([root, work, file]);
}

export function movePosition(from: string, to: string) {
  if (from === to) return;
  try {
    const previous = localStorage.getItem(from);
    if (previous) localStorage.setItem(to, previous);
    else localStorage.removeItem(to);
    localStorage.removeItem(from);
    const hint = recent.get(from);
    recent.delete(from);
    recent.delete(to);
    if (hint && hint.value === previous) recent.set(to, hint);
  } catch {
    /* Optional local preference */
  }
}
