import { standardKeymap } from '@codemirror/commands';
import { EditorSelection, type EditorState } from '@codemirror/state';
import { keymap, type Command } from '@codemirror/view';

/** Stop at the edge of the logical paragraph even when it wraps over several screen lines. */
export function paragraphBoundary(state: EditorState, down: boolean) {
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  if (down)
    return head < line.to || line.number === state.doc.lines ? line.to : state.doc.line(line.number + 1).to;
  return head > line.from || line.number === 1 ? line.from : state.doc.line(line.number - 1).from;
}
export function moveParagraph(down: boolean, extend = false): Command {
  return (view) => {
    if (view.composing || view.compositionStarted) return false;
    const pos = paragraphBoundary(view.state, down);
    const { anchor } = view.state.selection.main;
    view.dispatch({
      selection: EditorSelection.single(extend ? anchor : pos, pos),
      scrollIntoView: true,
      userEvent: 'select',
    });
    return true;
  };
}

// The default programming shortcuts move/duplicate entire lines on Option-Arrow.
export const proseKeys = keymap.of([
  { key: 'Alt-ArrowUp', run: moveParagraph(false), shift: moveParagraph(false, true) },
  { key: 'Alt-ArrowDown', run: moveParagraph(true), shift: moveParagraph(true, true) },
  ...standardKeymap,
]);
