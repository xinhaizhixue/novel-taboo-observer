import { isolateHistory } from '@codemirror/commands';
import { StateEffect, type Text } from '@codemirror/state';
import { EditorView, Decoration, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import type { FoundText } from '../shared/literal-find';
import { oversizedEdit } from '../shared/literal-find';
export { findInText, oversizedEdit, type FoundText } from '../shared/literal-find';

function lowerBound(list: readonly number[], pos: number) {
  let low = 0,
    high = list.length;
  while (low < high) {
    const middle = (high + low) >>> 1;
    if (list[middle] < pos) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function moveToMatch(view: EditorView, hits: FoundText, previous = false) {
  if (
    !hits.starts.length ||
    !view.dom.isConnected ||
    view.composing ||
    view.compositionStarted ||
    view.state.doc.toString() !== hits.content
  )
    return false;
  const { from, to } = view.state.selection.main;
  const index = previous ? lowerBound(hits.starts, from) - 1 : lowerBound(hits.starts, to);
  const start = hits.starts[(index + hits.starts.length) % hits.starts.length];
  view.dispatch({
    selection: { anchor: start, head: start + hits.query.length },
    effects: EditorView.scrollIntoView(start, { y: 'center' }),
    userEvent: 'select.search',
  });
  return true;
}

export function replaceMatches(
  view: EditorView,
  expected: Text,
  hits: FoundText,
  starts: number[],
  replacement: string
) {
  if (
    !view.dom.isConnected ||
    view.state.doc !== expected ||
    view.state.readOnly ||
    !view.state.facet(EditorView.editable) ||
    view.composing ||
    view.compositionStarted ||
    !starts.length ||
    oversizedEdit(starts.length, hits.query, replacement) ||
    !hits.query ||
    /[\r\n]/u.test(replacement) ||
    replacement === hits.query ||
    view.state.doc.toString() !== hits.content ||
    starts.some(
      (position, i) =>
        !Number.isSafeInteger(position) ||
        (i > 0 && starts[i - 1] + hits.query.length > position) ||
        hits.starts[lowerBound(hits.starts, position)] !== position ||
        hits.content.slice(position, position + hits.query.length) !== hits.query
    )
  )
    return false;
  view.dispatch({
    changes: starts.map((from) => ({ from, to: from + hits.query.length, insert: replacement })),
    annotations: isolateHistory.of('full'),
    selection: { anchor: starts[0] + replacement.length },
    scrollIntoView: true,
    userEvent: 'input.replace',
  });
  return true;
}

// Keep the marks out of undo history, and only draw the visible portion of a long chapter.
export const showHits = StateEffect.define<FoundText | undefined>();
const marker = Decoration.mark({ class: 'chapter-found' });
export const foundLayer = ViewPlugin.fromClass(
  class {
    hits?: FoundText;
    decorations = Decoration.none;
    update(change: ViewUpdate) {
      let refresh = change.viewportChanged || change.docChanged;
      if (change.docChanged) this.hits = undefined;
      for (const tr of change.transactions)
        for (const effect of tr.effects)
          if (effect.is(showHits)) {
            refresh = true;
            this.hits = effect.value;
          }
      if (!refresh) return;
      const hits = this.hits;
      if (!hits?.starts.length) {
        this.decorations = Decoration.none;
        return;
      }
      const ranges = [];
      let last = -1;
      for (const { from, to } of change.view.visibleRanges) {
        for (
          let i = lowerBound(hits.starts, from - hits.query.length + 1);
          i < hits.starts.length && hits.starts[i] < to;
          i++
        ) {
          const position = hits.starts[i];
          if (position <= last) continue;
          ranges.push(marker.range(position, position + hits.query.length));
          last = position;
        }
      }
      this.decorations = Decoration.set(ranges);
    }
  },
  { decorations: (plugin) => plugin.decorations }
);
