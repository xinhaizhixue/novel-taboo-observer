import { EditorSelection, EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, it, expect, vi } from 'vitest';
import { moveParagraph, paragraphBoundary } from '../src/lib/prose-keys';
const doc = '第一段\n\n第二段\n末尾的话';
describe('段落键盘操作', () => {
  it('在段落和空行间移动，选择文字不会复制或改写段落', () => {
    let state = EditorState.create({ doc, selection: EditorSelection.single(doc.length) });
    const view = {
      get state() {
        return state;
      },
      dispatch: (spec: Parameters<EditorState['update']>[0]) => {
        state = state.update(spec).state;
      },
    } as EditorView;
    const back = moveParagraph(false, true);
    back(view);
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('末尾的话');
    back(view);
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('第二段\n末尾的话');
    expect(paragraphBoundary(state, false)).toBe(4);
    expect(paragraphBoundary(state, true)).toBe(8);
    moveParagraph(true)(view);
    expect(state.selection.main.empty).toBe(true);
    expect(state.doc.toString()).toBe(doc);
  });
  it('输入法选字期间不接管方向键', () => {
    const dispatch = vi.fn();
    expect(moveParagraph(true, true)({ composing: true, dispatch } as unknown as EditorView)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
