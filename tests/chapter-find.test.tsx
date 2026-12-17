// @vitest-environment jsdom
import { act, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { undo, redo } from '@codemirror/commands';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { EditorWorkspace } from '../src/components/EditorWorkspace';
import { selectedPassage } from '../src/lib/selection-passage';
import type { ProjectState } from '../src/shared/types';
import { findInText, replaceMatches, moveToMatch } from '../src/lib/chapter-find';
import { editorText, sourceOffsets } from '../src/shared/text-position';
import type { BufferState } from '../src/lib/document-session';

let root: Root, host: HTMLDivElement, view: EditorView;
const initial = '甲𠮷\r\n甲 Ａ。\n甲A。\r末尾';
let saved = initial;
const path = 'manuscript/第八章.md';
const noop = () => undefined;
const args = {
  files: [{ path, category: 'manuscript' }],
  preview: false,
  comments: [],
  focusMode: false,
  onSave: noop,
  onRecovery: noop,
  onTogglePreview: noop,
  onToggleFocus: noop,
  onAnalyze: noop,
  onNew: noop,
  onSelection: noop,
  onOpen: noop,
  onAssist: noop,
  onComments: noop,
  onCreateEditor: (created: EditorView) => {
    view = created;
  },
} as unknown as ComponentProps<typeof EditorWorkspace>;
function Example({ locked = false, version = 1 }: { locked?: boolean; version?: number }) {
  const [content, edit] = useState(initial);
  const buffer = {
    path,
    content,
    state: 'dirty',
    version,
    projectRoot: '/example',
    editorId: version,
  } as BufferState;
  return (
    <EditorWorkspace
      {...args}
      key={version}
      readOnly={locked}
      buffer={buffer}
      onChange={(next) => {
        saved = next;
        edit(next);
      }}
    />
  );
}
beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  saved = initial;
  await act(async () => root.render(<Example />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
const press = async (node: Element, key: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...extra });
  await act(async () => {
    node.dispatchEvent(event);
  });
  return event;
};
const field = (name: string) => document.querySelector<HTMLInputElement>('input[aria-label="' + name + '"]')!;
const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (node) => node.textContent === label || node.getAttribute('aria-label') === label
  )!;
const click = async (label: string) => act(async () => button(label).click());
const type = async (name: string, text: string) =>
  act(async () => {
    const node = field(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, text);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
async function preview() {
  await click('文内查找与替换');
  await type('文内查找', '甲');
  await click('替换');
  await type('替换为', '乙乙');
  await click('预览批量修改');
}
it('快捷键按选区填词。输入法回车不定位，回车与反向查找循环，退出后保留选区且无隐形多光标', async () => {
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 1 } }));
  expect(view.state.facet(EditorState.allowMultipleSelections)).toBe(false);
  const opening = await press(view.contentDOM, 'f', { metaKey: true });
  expect(opening.defaultPrevented).toBe(true);
  const input = field('文内查找');
  expect(input.value).toBe('甲');
  expect(document.activeElement).toBe(input);
  expect(host.textContent).toContain('1 / 3 处');
  expect(host.querySelectorAll('.chapter-found')).toHaveLength(3);
  await press(input, 'Enter', { isComposing: true });
  expect(view.state.selection.main.from).toBe(0);
  await press(input, 'Enter');
  expect(view.state.selection.main.from).toBe(4);
  await press(input, 'Enter', { shiftKey: true });
  await click('上一处');
  expect(view.state.selection.main.from).toBe(editorText(initial).lastIndexOf('甲'));
  await press(view.contentDOM, 'g', { ctrlKey: true });
  expect(view.state.selection.main.from).toBe(0);
  await press(view.contentDOM, 'F3', { shiftKey: true });
  expect(view.state.selection.main.from).toBe(editorText(initial).lastIndexOf('甲'));
  await press(input, 'Escape');
  expect(field('文内查找')).toBeFalsy();
  expect(host.querySelector('.chapter-found')).toBeFalsy();
  expect(view.hasFocus).toBe(true);
  expect(host.querySelector('.selection-tools')).toBeTruthy();
  expect(saved).toBe(initial);
});
it('批量预览中取消一处，保留其余混合换行，单步撤销及重做。批改前的手写仍可单独撤销', async () => {
  await act(async () =>
    view.dispatch({ changes: { from: view.state.doc.length, insert: '末' }, userEvent: 'input.type' })
  );
  await preview();
  expect(document.querySelectorAll('del')).toHaveLength(3);
  expect(saved).toBe(initial + '末');
  await act(async () => field('修改第 2 处').click());
  await click('替换所选 2 处');
  const expected = '乙乙𠮷\r\n甲 Ａ。\n乙乙A。\r末尾末';
  expect(saved).toBe(expected);
  expect(host.textContent).toContain('已修改 2 处');
  expect(view.hasFocus).toBe(true);
  await click('撤销本次修改');
  expect(saved).toBe(initial + '末');
  await act(async () => {
    redo(view);
  });
  expect(saved).toBe(expected);
  await act(async () => {
    undo(view);
    undo(view);
  });
  expect(saved).toBe(initial);
});
it('预览时切到只读、换章或变稿不执行旧版本替换，重新打开不保留查询和替换内容', async () => {
  await preview();
  const draft = view.state.doc;
  const old = findInText(draft.toString(), '甲');
  await act(async () => root.render(<Example locked />));
  expect(button('替换所选 3 处')).toBeUndefined();
  expect(button('替换')).toBeUndefined();
  expect(replaceMatches(view, draft, old, old.starts, '乙')).toBe(false);
  await act(async () => root.render(<Example version={2} />));
  expect(field('文内查找')).toBeFalsy();
  expect(replaceMatches(view, draft, old, old.starts, '乙')).toBe(false);
  await preview();
  await act(async () => view.dispatch({ changes: { from: 0, insert: '𠮷' } }));
  expect(button('替换所选 3 处')).toBeUndefined();
  expect(host.textContent).toContain('稿件或编辑权限已变化');
  expect(saved).toBe('𠮷' + initial);
});
it('只替换明确选中的一处，未定位时禁用。全角半角、字面反斜线和相似的标点严格区分', async () => {
  await click('文内查找与替换');
  await type('文内查找', 'A');
  expect(host.textContent).toContain('1 处');
  await click('替换');
  await type('替换为', 'B');
  expect(button('替换此处').disabled).toBe(true);
  await press(field('替换为'), 'Enter', { isComposing: true });
  expect(saved).toBe(initial);
  await press(field('文内查找'), 'Enter');
  await click('替换此处');
  expect(saved).toBe(initial.replace('A', 'B'));
  expect(findInText('…...', '...').starts).toEqual([1]);
  expect(findInText('  \n\\n', '\\n').starts).toEqual([3]);
  expect(findInText('人人人', '人人').starts).toEqual([0]);
});
it('窄化大批量修改，拒绝不在列表的原句、错序、重复位置及分行替换', async () => {
  const doc = view.state.doc;
  const hits = findInText(doc.toString(), '甲');
  for (const invalid of [[3], [4, 0], [0, 0], [-1], [NaN], []])
    expect(replaceMatches(view, doc, hits, invalid, '字')).toBe(false);
  expect(replaceMatches(view, doc, hits, [0], '字\n')).toBe(false);
  expect(moveToMatch(view, findInText('甲', '甲'))).toBe(false);
  expect(saved).toBe(initial);
  const source = '𠮷\r\n甲\n字\r乙\r\n'.repeat(3500);
  const map = sourceOffsets(source);
  for (const i of [0, 1, 3, 5, 8, 9, 21000, 25555, 30120, 9, 32000]) {
    expect(editorText(source.slice(0, map(i)))).toBe(editorText(source).slice(0, i));
  }
});

it('手写选短语从选段工具打开前文，点原句可回到本章未保存处，不要求模型或落盘', async () => {
  const documents = {
    current: {
      path,
      content: initial,
      state: 'dirty',
      editorId: 2,
      version: 3,
      projectRoot: '/example',
    } as BufferState,
    save: vi.fn(),
  };
  const go = vi.fn();
  let selection: ReturnType<typeof selectedPassage> | undefined;
  const previousMentions = vi.fn().mockResolvedValue({ hits: [], skipped: 0, more: false });
  vi.stubGlobal('workbench', { previousMentions });
  try {
    const project = {
      root: '/example',
      files: args.files,
      manifest: { projectId: 'id' },
      facts: [],
      localCopyId: 'copy',
    } as ProjectState;
    await act(async () =>
      root.render(
        <EditorWorkspace
          {...args}
          buffer={documents.current}
          prior={{
            select: () => (selection = selectedPassage(documents, { current: view }, 'read', noop)),
            go,
          }}
          notes={{ project, select: vi.fn(), saved: vi.fn() }}
        />
      )
    );
    const start = editorText(initial).lastIndexOf('甲');
    await act(async () => view.dispatch({ selection: { anchor: start, head: start + 1 } }));
    await act(async () => {
      button('查前文').click();
      await selection;
    });
    expect(previousMentions).toHaveBeenCalledOnce();
    expect(previousMentions).toHaveBeenCalledWith(
      { path, term: '甲' },
      expect.objectContaining({ projectId: 'id', localCopyId: 'copy' })
    );
    const choices = document.querySelectorAll<HTMLButtonElement>('.prior-hit');
    expect(choices.length).toBe(2);
    expect(choices[0].textContent).not.toContain('末尾');
    await act(async () => choices[0].click());
    expect(documents.save).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith(
      expect.objectContaining({ path, start: initial.indexOf('甲 Ａ'), quote: '甲' })
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
it('批量核对可取消与全选，明确删除需点击，查找框粘贴多行不会拼成一行', async () => {
  await preview();
  await click('清空选择');
  expect(button('替换所选 0 处').disabled).toBe(true);
  await click('全选');
  expect(button('替换所选 3 处').disabled).toBe(false);
  await press(field('修改第 1 处'), 'Escape');
  expect(field('文内查找')).toBeTruthy();
  expect(document.querySelector('.chapter-replace-preview')).toBeFalsy();
  expect(saved).toBe(initial);
  await type('替换为', '');
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '第1行\r\n第2行' } });
  await act(async () => {
    field('文内查找').dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBeTruthy();
  expect(host.textContent).toContain('未粘贴');
  await press(field('替换为'), 'Enter');
  expect(saved).toBe(initial);
  await click('删除此处');
  expect(saved).toBe(initial.slice(1));
  await click('撤销本次修改');
  expect(saved).toBe(initial);
});
it('全屏、系统命令和输入法候选态不启动查找或跳转命中', async () => {
  for (const mods of [
    { metaKey: true, ctrlKey: true },
    { metaKey: true, altKey: true },
    { metaKey: true, isComposing: true },
  ]) {
    await press(view.contentDOM, 'f', mods);
    expect(field('文内查找')).toBeFalsy();
  }
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 1 } }));
  await press(view.contentDOM, 'f', { ctrlKey: true });
  const find = field('文内查找');
  await press(find, 'g', { metaKey: true, ctrlKey: true });
  await press(view.contentDOM, 'g', { ctrlKey: true, altKey: true });
  await press(find, 'Enter', { metaKey: true });
  expect(view.state.selection.main.from).toBe(0);
});
it('选段工具位于正文之后，支持键盘进入和退出且不扰动选择', async () => {
  expect(view.contentDOM.getAttribute('aria-label')).toBe('文稿编辑区');
  const select = () => view.dispatch({ selection: { anchor: 4, head: 5 } });
  await act(async () => select());
  const toolbar = host.querySelector<HTMLElement>('[role=toolbar][aria-label="选段修改"]')!;
  expect(view.contentDOM.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const focused = await press(view.contentDOM, 'F10', { shiftKey: true });
  expect(focused.defaultPrevented).toBe(true);
  const tools = toolbar.querySelectorAll('button');
  expect(document.activeElement).toBe(tools[0]);
  await press(tools[0], 'ArrowRight');
  expect(document.activeElement).toBe(tools[1]);
  await press(tools[1], 'End');
  expect(document.activeElement).toBe(tools[tools.length - 1]);
  await press(document.activeElement!, 'Escape');
  expect(view.hasFocus).toBe(true);
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('甲');
  await act(async () => view.dispatch({ selection: { anchor: 4 } }));
  expect((await press(view.contentDOM, 'F10', { shiftKey: true })).defaultPrevented).toBe(false);
  expect(saved).toBe(initial);
});

it('首次选中即播报工具入口，不在拖动中逐字重读，选区清空时撤掉提示', async () => {
  const hint = host.querySelector<HTMLElement>('.editor-page [role=status].selection-announcement');
  expect(hint).toBeTruthy();
  expect(hint!.textContent).toBe('');
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 1 } }));
  const message = hint!.textContent;
  expect(message).toContain('Shift + F10');
  expect(message).toContain('Esc');
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 5 } }));
  expect(hint!.textContent).toEqual(message);
  expect(hint!.isConnected).toBe(true);
  await act(async () => view.dispatch({ selection: { anchor: 5 } }));
  expect(hint!.textContent).toBe('');
  expect(host.querySelector('.selection-tools')).toBeNull();
});

it('用键盘进入选段后才读出真实字数和非空段数，一次 Tab 进出整栏，方向键能换工具', async () => {
  const announce = () => host.querySelector<HTMLElement>('.selection-announcement')?.textContent;
  const viewSource = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 5 } }));
  expect(viewSource()).toBe('甲𠮷\n甲');
  expect(announce()).toContain('Shift + F10');
  const tools = Array.from(host.querySelectorAll<HTMLButtonElement>('.selection-tools button'));
  expect(tools.filter((b) => b.tabIndex === 0)).toEqual([tools[0]]);
  await press(view.contentDOM, 'F10', { shiftKey: true });
  expect(announce()).toContain('3 字 · 2 段');
  expect(announce()).toContain(tools[0].textContent);
  await press(tools[0], 'ArrowLeft');
  expect(document.activeElement).toBe(tools.at(-1));
  expect(announce()).toContain(tools.at(-1)!.textContent);
  expect(tools.filter((b) => b.tabIndex === 0)).toEqual([tools.at(-1)]);
  await press(tools.at(-1)!, 'Escape');
  expect(view.hasFocus).toBe(true);
  expect(announce()).not.toContain(tools.at(-1)!.textContent);
  expect(viewSource()).toBe('甲𠮷\n甲');
});
