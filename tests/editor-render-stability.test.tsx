// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { language } from '@codemirror/language';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revealLocation, useEditorLocation, type TextLocation } from '../src/lib/use-editor-location';
import type { DocumentSession, BufferState } from '../src/lib/document-session';
import { selectedPassage } from '../src/lib/selection-passage';
import { sha256 } from '../src/lib/format';
import { Editor } from '../src/components/Editor';
import type { ObserverComment } from '../src/shared/types';

let root: Root;
let container: HTMLDivElement;
let view: EditorView;
const text = '# 滚动规划\n\n## 第二章：靠过去就没有退路\n\n承接求救，众人靠岸。';
const base = {
  value: text,
  onComposition: (_: boolean) => {},
  comments: [] as ObserverComment[],
  readOnly: false,
  focusMode: false,
  onChange: (_: string) => {},
  onBlur: () => {},
  onCreate: (created: EditorView) => {
    view = created;
  },
};
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function render(props: Partial<typeof base> = {}) {
  await act(async () => root.render(createElement(Editor, { ...base, ...props })));
}
function reconfigurations(calls: unknown[][]) {
  return calls.filter((call) =>
    call.some((spec) => {
      const effects = (spec as { effects?: StateEffect<unknown> | StateEffect<unknown>[] })?.effects;
      return (Array.isArray(effects) ? effects : effects ? [effects] : []).some((effect) =>
        effect.is(StateEffect.reconfigure)
      );
    })
  );
}
it('后台进度触发30次父组件刷新时，不重配解析器，也不替换标题DOM或编辑器', async () => {
  await render();
  const originalView = view;
  const parser = view.state.facet(language);
  const heading = [...container.querySelectorAll('.cm-line')].find((line) =>
    line.textContent?.includes('第二章')
  )!;
  await act(async () => view.dispatch({ selection: { anchor: 5 } }));
  view.scrollDOM.scrollTop = 120;
  const dispatch = vi.spyOn(view, 'dispatch');
  for (let i = 0; i < 30; i++)
    await render({
      comments: [],
      onChange: () => {},
      onBlur: () => {},
      onCreate: (created) => {
        view = created;
      },
    });
  expect(view).toBe(originalView);
  expect(view.state.facet(language)).toBe(parser);
  expect(reconfigurations(dispatch.mock.calls)).toHaveLength(0);
  expect([...container.querySelectorAll('.cm-line')].find((line) => line.textContent?.includes('第二章'))).toBe(
    heading
  );
  expect(view.state.selection.main.anchor).toBe(5);
  expect(view.scrollDOM.scrollTop).toBe(120);
});
it('评论新增、克隆和关闭仅更新标记，编辑回调始终调用最新版本', async () => {
  await render();
  const parser = view.state.facet(language);
  const dispatch = vi.spyOn(view, 'dispatch');
  const start = text.indexOf('承接求救');
  const comment: ObserverComment = {
    id: 'c',
    issueType: '测试',
    severity: 'warning',
    summary: '建议',
    evidence: '证据',
    suggestedAction: '修改',
    status: 'open',
    reviewCount: 0,
    messages: [],
    createdAt: '',
    updatedAt: '',
    anchor: {
      start,
      end: start + 4,
      quote: '承接求救',
      filePath: 'planning/滚动规划.md',
      prefix: '',
      suffix: '',
      snapshotId: 's',
      snapshotHash: 'h',
    },
  };
  await render({ comments: [comment] });
  expect(container.querySelector('.observer-mark')?.textContent).toBe('承接求救');
  const transactions = dispatch.mock.calls.length;
  await render({ comments: [structuredClone(comment)] });
  expect(dispatch.mock.calls).toHaveLength(transactions);
  await render({ comments: [{ ...comment, status: 'resolved' }] });
  expect(container.querySelector('.observer-mark')).toBeNull();
  expect(view.state.facet(language)).toBe(parser);
  expect(reconfigurations(dispatch.mock.calls)).toHaveLength(0);
  const latest = vi.fn();
  await render({ onChange: latest });
  await act(async () => view.dispatch({ changes: { from: text.length, insert: '新句' } }));
  expect(latest).toHaveBeenCalledWith(text + '新句');
});

it('混合换行章节的评论、编辑和光标使用相同的原稿位置，保留未改动的换行', async () => {
  const value = '# 标题\r\n\r\n他推门。\n灯灭了。\r\n后记。';
  const start = value.indexOf('灯');
  const comment = {
    id: 'c',
    severity: 'warning',
    status: 'open',
    anchor: { start, end: start + 4, quote: '灯灭了。' },
  } as ObserverComment;
  const changed = vi.fn();
  await render({ value, comments: [comment], onChange: changed });
  expect(container.querySelector('.observer-mark')?.textContent).toBe('灯灭了。');
  await act(async () =>
    view.dispatch({ changes: { from: view.state.doc.toString().indexOf('灯'), insert: '等等。\n' } })
  );
  expect(changed).toHaveBeenCalledWith(value.replace('灯', '等等。\r\n灯'));
});
it('恢复光标位置只记录数字、切换作品按键隔离', async () => {
  localStorage.clear();
  await render({ positionKey: 'book-a/1' } as Partial<typeof base>);
  await act(async () => view.dispatch({ selection: { anchor: 5, head: 9 } }));
  view.scrollDOM.scrollTop = 80;
  await act(async () => root.render(null));
  const serialized = localStorage.getItem('book-a/1')!;
  expect(JSON.parse(serialized)).toMatchObject({ anchor: 5, head: 9, top: 80 });
  expect(serialized).not.toContain('规划');
  await render({ positionKey: 'book-b/1' } as Partial<typeof base>);
  expect(view.state.selection.main.anchor).toBe(0);
  await act(async () => root.render(null));
  await render({ positionKey: 'book-a/1' } as Partial<typeof base>);
  expect(view.state.selection.main.anchor).toBe(5);
  expect(view.state.selection.main.head).toBe(9);
});

it('从已选中整章的旧稿回来时只恢复光标，不会让第一个按键替换整章', async () => {
  localStorage.clear();
  const props = { positionKey: 'test/whole', value: text };
  await render(props);
  await act(async () => view.dispatch({ selection: { anchor: 0, head: text.length } }));
  await act(async () => root.render(null));
  await render(props);
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.state.selection.main.head).toBe(text.length);
  await act(async () => view.dispatch({ selection: { anchor: 4, head: 10 } }));
  await act(async () => root.render(null));
  await render({ ...props, value: text + '新版' });
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.state.selection.main.head).toBe(10);
});

it('同一稿件改名时跟随现有位置，避免误用目标路径从前存过的位置', async () => {
  localStorage.clear();
  await render({ positionKey: 'same/a' } as Partial<typeof base>);
  await act(async () => view.dispatch({ selection: { anchor: 5, head: 8 } }));
  view.scrollDOM.scrollTop = 70;
  localStorage.setItem(
    'same/b',
    JSON.stringify({ anchor: 1, head: 1, width: 0, top: 0, length: view.state.doc.length })
  );
  await render({ positionKey: 'same/b' } as Partial<typeof base>);
  expect(view.state.selection.main.head).toBe(8);
  expect(view.scrollDOM.scrollTop).toBe(70);
  expect(localStorage.getItem('same/a')).toBeNull();
  await act(async () => root.render(null));
  expect(JSON.parse(localStorage.getItem('same/b')!)).toMatchObject({ anchor: 5, head: 8 });
});

it('相同字数的不同内容不能继承选区，旧版本地记录也只恢复光标', async () => {
  localStorage.clear();
  const props = { positionKey: 'test/same-length', value: text };
  await render(props);
  const anchor = text.indexOf('求救');
  await act(async () => view.dispatch({ selection: { anchor, head: anchor + 2 } }));
  await act(async () => root.render(null));
  await render({ ...props, value: text.replace('求救', '呼喊') });
  expect(view.state.selection.main.head).toBe(anchor + 2);
  expect(view.state.selection.main.empty).toBe(true);
  await act(async () => root.render(null));
  localStorage.setItem(
    'test/past',
    JSON.stringify({ anchor, head: anchor + 2, top: 74, width: 0, length: text.length })
  );
  await render({ ...props, positionKey: 'test/past' });
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.state.selection.main.head).toBe(anchor + 2);
});

it('正文输入法连续选字期间，先后两次开始与结束不提前释放保护，失焦兼容取消', async () => {
  const changes = vi.fn();
  await render({ onComposition: changes });
  const target = container.querySelector('.cm-content')!;
  await act(async () => {
    for (const type of ['compositionstart', 'compositionend', 'compositionstart'])
      target.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 8));
  });
  expect(changes.mock.calls).toEqual([[true]]);
  await act(async () => {
    target.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 8));
  });
  expect(changes.mock.calls).toEqual([[true], [false]]);
  await act(async () => {
    for (const type of ['compositionstart', 'compositionend'])
      target.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 8));
  });
  expect(changes.mock.calls).toEqual([[true], [false], [true], [false]]);
});

it('核对旧评论时，混合换行、表情之后的现稿仅移动光标。原版本选择允许直接手改', async () => {
  const before = '折页🪷\r\n第二行\n',
    quote = '临时样本。',
    value = before + quote + '\n';
  await render({ value });
  const point = { path: 'book', start: before.length, end: before.length + quote.length, quote };
  const show = async (caretOnly: boolean, content = value) => {
    let shown = false;
    await act(async () => {
      shown = revealLocation(view, content, { ...point, caretOnly });
    });
    return shown;
  };
  expect(await show(true)).toBe(true);
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.state.selection.main.from).toBe(before.length - 1);
  expect(await show(false)).toBe(true);
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(quote);
  expect(await show(true, value.replace('第二', '第三'))).toBe(false);
  expect(view.state.selection.main.empty).toBe(false);
});

it('跳转排队后换稿、开始选字、出现冲突或切换到同名文件，旧请求不抢走光标', async () => {
  const file = 'manuscript/1.md';
  const saved = {
    path: file,
    content: text,
    version: 1,
    editorId: 4,
    savedContent: text,
    diskHash: 'h',
    state: 'saved',
    projectId: 'p',
    workId: 'a',
    projectRoot: '/book',
    localCopyId: 'key',
  } as BufferState;
  const session = { current: saved } as DocumentSession;
  let jump!: (target: TextLocation | undefined) => void;
  const notice = vi.fn();
  const reference = { current: null as EditorView | null };
  function TestEditor() {
    jump = useEditorLocation(session, reference, true, notice);
    return (
      <Editor
        {...base}
        onCreate={(actual) => {
          view = actual;
          reference.current = actual;
        }}
      />
    );
  }
  await act(async () => root.render(<TestEditor />));
  const target = { path: file, start: 2, end: 6, quote: text.slice(2, 6) };
  // The change must occur after enqueue but before the frame. A real frame can
  // fire while act is still settling, especially under concurrent Git tests.
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const flush = async () =>
    act(async () => {
      vi.advanceTimersToNextFrame();
    });
  for (const change of [
    { editorId: 6 },
    { projectRoot: '/other' },
    { workId: 'other' },
    { version: 2 },
    { composing: true },
    { conflict: { diskContent: 'new', actualHash: 'changed' } },
  ]) {
    session.current = saved;
    await act(async () => jump(target));
    session.current = { ...saved, ...change };
    await flush();
    expect(view.state.selection.main.empty).toBe(true);
  }
  expect(notice).toHaveBeenCalledTimes(6);
  session.current = saved;
  await act(async () => jump(target));
  await flush();
  expect(view.state.selection.main.from).toBe(2);
  expect(view.state.selection.main.to).toBe(6);
});

it('保存后再记线索和查前文均绑定所选的原句。换选区、同名重开、改后撤销、又开始选字都不沿用', async () => {
  const content = '𠮷\r\n举例。';
  await render({ value: content });
  const pick = async (anchor = 3, head = 5) =>
    act(async () => {
      view.dispatch({ selection: { anchor, head } });
    });
  const doc = {
    path: 'manuscript/1.md',
    content,
    editorId: 1,
    version: 1,
    savedContent: content,
    diskHash: await sha256(content),
    state: 'saved',
    projectRoot: '/book',
    projectId: 'project',
  } as BufferState;
  const notify = vi.fn();
  const documents = { current: doc, save: vi.fn(async () => true) };
  const editor = { current: view };
  await pick();
  expect(await selectedPassage(documents, editor, 'read', notify)).toMatchObject({
    start: 4,
    end: 6,
    quote: '举例',
  });
  expect(documents.save).not.toHaveBeenCalled();
  expect(await selectedPassage(documents, editor, 'note', notify)).toMatchObject({ hash: doc.diskHash });
  for (const change of [{ editorId: 2 }, { version: 3 }, { composing: true }, { localCopyId: 'other' }]) {
    documents.current = doc;
    const pending = selectedPassage(documents, editor, 'writer', notify);
    documents.current = { ...doc, ...change };
    expect(await pending).toBeUndefined();
  }
  documents.current = doc;
  documents.save.mockImplementationOnce(async () => {
    await pick(3, 4);
    return true;
  });
  expect(await selectedPassage(documents, editor, 'note', notify)).toBeUndefined();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('选区已变化'));
});

it('聊写法只拿圈中的可见原文，不能从章题或批注里截出同一句，也不触发保存', async () => {
  const content='# 圆圈\n<!--圆圈-->圆圈。'+'啊'.repeat(181);
  await render({ value:content });
  const doc={path:'manuscript/1.md',content,editorId:1,version:1,state:'dirty',projectRoot:'/book',projectId:'project'} as BufferState;
  const documents={current:doc,save:vi.fn(async()=>true)};
  const pick=async (anchor:number,head:number)=>{
    await act(async()=>view.dispatch({selection:{anchor,head}}));
    return selectedPassage(documents,{current:view},'practice',vi.fn());
  };
  for (const start of [content.indexOf('圆圈'),content.indexOf('圆圈',5)])
    expect(await pick(start,start+2)).toBeUndefined();
  const start=content.lastIndexOf('圆圈');
  expect(await pick(start,start+2)).toMatchObject({quote:'圆圈',start});
  expect(await pick(start-1,start+2)).toBeUndefined();
  expect(await pick(start,start+181)).toBeUndefined();
  expect(documents.save).not.toHaveBeenCalled();
});

function clipboardEvent(plain: string | undefined, fallback = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value:
      plain === undefined ? null : { getData: (type: string) => (type === 'text/plain' ? plain : fallback) },
  });
  return event;
}
it.each([
  ['空内容', '', ''],
  ['图片或文件', '', 'file:///tmp/not-a-manuscript.png'],
  ['未收到内容', undefined, ''],
  ['二进制文件', '\0\0', ''],
  ['半个字符', '\ud800尾', ''],
] as const)('粘贴%s不会删除作者选中的文字，保留选区并给出可读提示', async (_, plain, uri) => {
  const change = vi.fn();
  await render({ onChange: change });
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 12 } }));
  const before = view.state.doc.toString();
  const event = clipboardEvent(plain, uri);
  await act(async () => {
    view.contentDOM.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(view.state.doc.toString()).toBe(before);
  expect(view.state.selection.main.to).toBe(12);
  expect(view.state.selection.main.from).toBe(0);
  expect(change).not.toHaveBeenCalled();
  expect(container.querySelector('[role=alert]')?.textContent).toContain('未粘贴');
});
it('空剪贴板失败后可用普通多行文字替换选区，保留 CRLF、空行和缩进', async () => {
  const change = vi.fn();
  await render({ onChange: change, value: '开头\r\n原句\r\n收尾' });
  await act(async () => view.dispatch({ selection: { anchor: 3, head: 5 } }));
  await act(async () => {
    view.contentDOM.dispatchEvent(clipboardEvent(''));
  });
  await act(async () => {
    view.contentDOM.dispatchEvent(clipboardEvent('　用替换句。\n\n　 '));
  });
  expect(container.querySelector('[role=alert]')).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith('开头\r\n　用替换句。\r\n\r\n　 \r\n收尾');
});

it('中文正文的章题、强调、批注和链接仍保留各自的阅读样式', async () => {
  await render({
    value: '# 第一章 风\n\n她把 **信封** 和 *照片* 放在一起。\n\n<!-- 待定 -->\n\n[原文](https://example.org/)',
  });
  const highlights = (name: string) =>
    [...container.querySelectorAll('.prose-' + name)].map((el) => el.textContent).join('');
  expect(highlights('heading')).toContain('第一章 风');
  expect(highlights('strong')).toContain('信封');
  expect(highlights('emphasis')).toContain('照片');
  expect(highlights('markup')).toContain('待定');
  expect(highlights('link')).toContain('原文');
});

it('在选中文字上粘贴网址会保留中文链接名，撤销一次即可恢复原文', async () => {
  const value = '参见原文链接。';
  await render({ value });
  await act(async () => view.dispatch({ selection: { anchor: 2, head: 6 } }));
  await act(async () => {
    view.contentDOM.dispatchEvent(clipboardEvent('https://example.org/a'));
  });
  expect(view.state.doc.toString()).toBe('参见[原文链接](https://example.org/a)。');
  await act(async () => {
    expect(undo(view)).toBe(true);
  });
  expect(view.state.doc.toString()).toBe(value);
});
