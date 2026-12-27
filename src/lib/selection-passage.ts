import { characterEdges } from '../shared/prose-break';
import { phraseLimit, searchableBody } from '../shared/prior-phrases';
import type { EditorView } from '@codemirror/view';
import { editorText, sourceSelection } from '../shared/text-position';
import type { Passage } from '../shared/types';
import { sameDraft, type DocumentSession } from './document-session';
import { sha256 } from './format';

// A save and even a local digest can finish after the writer moves the
// selection, switches tabs, starts composing, or reopens a file by the same name.
export async function selectedPassage(
  documents: Pick<DocumentSession, 'current' | 'save'>,
  editorRef: { readonly current: EditorView | null },
  purpose: 'note' | 'writer' | 'read' | 'practice',
  notify: (message: string) => void
): Promise<Passage | undefined> {
  const source = documents.current;
  const view = editorRef.current;
  if (!source || !view?.dom.isConnected || view.state.doc.toString() !== editorText(source.content)) return;
  const { main, ranges } = view.state.selection;
  if (source.composing || view.composing || view.compositionStarted) {
    notify('请先完成输入法选字。');
    return;
  }
  if (ranges.length !== 1 || main.empty) {
    notify('请在正文中选中一段连续的文字。');
    return;
  }
  if (source.conflict || (view.state.readOnly && purpose !== 'read')) {
    notify('这份稿件正在处理，请核对当前稿后再选段。');
    return;
  }
  const range = sourceSelection(source.content, main.from, main.to);
  const edge = characterEdges(source.content);
  if (!edge(range.start) || !edge(range.end)) {
    notify('请选中完整的文字，避免拆开组合字符。');
    return;
  }
  if (purpose === 'note' && range.quote.length > 2000) {
    notify('这段文字太长，请选择 2000 字符以内的原句。');
    return;
  }
  if (!range.quote.trim()) {
    notify('请先选择要看的文字。');
    return;
  }
  if (purpose === 'practice' && (range.quote.length > phraseLimit ||
      searchableBody(source.content).slice(range.start,range.end) !== range.quote)) {
    notify('聊写法请只圈正文，避开章题和批注，最多 ' + phraseLimit + ' 个字符。');
    return;
  }
  if (purpose === 'note' && !(await documents.save())) return;
  const hash = await sha256(source.content);
  const current = documents.current;
  if (!current || !sameDraft(current, source) || !view.dom.isConnected || editorRef.current !== view) return;
  if (
    view.state.selection.ranges.length !== 1 ||
    !view.state.selection.main.eq(main) ||
    view.state.doc.toString() !== editorText(current.content) ||
    current.composing ||
    view.composing ||
    view.compositionStarted ||
    (purpose !== 'read' && view.state.readOnly)
  ) {
    notify('选区已变化，请按当前稿重新选择。');
    return;
  }
  if (purpose === 'note' && current.diskHash !== hash) {
    notify('请按已保存的正文重新选段。');
    return;
  }
  return { ...range, filePath: source.path, hash };
}
