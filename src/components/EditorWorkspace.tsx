import { useNavigationNames } from '../lib/file-names';
import { passageExtent } from '../lib/passage-extent';
import { primaryShortcut, plainShortcut } from '../lib/shortcuts';
import { PriorText } from './PriorText';
import type { LineRef } from '../shared/idea-lines';
import { phraseLimit } from '../shared/prior-phrases';
import type { Mention } from '../shared/prior-text';
import { SelectionNote } from './StoryForm';
import { ChapterFind } from './ChapterFind';
import { useState, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Columns2,
  Eye,
  History,
  Maximize2,
  MessageSquareText,
  Pencil,
  Plus,
  Search,
  Save,
  Sparkles,
} from 'lucide-react';
import type { EditorView } from '@codemirror/view';
import { positionKey as cursorKey } from '../lib/editor-position';
import { Editor, MarkdownPreview } from './Editor';
import type { BufferState } from '../lib/document-session';
import { characters } from '../lib/format';
import { WRITING_ACTIONS } from '../shared/creative-actions';
import type { ObserverComment, ProjectFile, WritingMode, Passage, ProjectState } from '../shared/types';

interface Props {
  buffer: BufferState | null;
  comments: ObserverComment[];
  files: ProjectFile[];
  preview: boolean;
  focusMode: boolean;
  readOnly: boolean;
  unreadable?: boolean;
  onCopy?(): void;
  onOpen(path: string): void;
  onChange(value: string): void;
  onComposition?(active: boolean): void;
  notes?: {
    project: ProjectState;
    select(): Promise<Passage | undefined>;
    saved(paid: boolean): Promise<void>;
  };
  prior?: { select(): Promise<Passage | undefined>; go(hit: Mention): void; compare?(refs:LineRef[]): void };
  onSave(): void;
  onAskSelection?(): void;
  onPractice?(): void;
  onAnalyze(mode: 'manual' | 'selection'): void;
  onRecovery(): void;
  onTogglePreview(): void;
  onToggleFocus(): void;
  onCreateEditor(view: EditorView): void;
  onAssist(): void;
  onComments(): void;
  onNew(): void;
  onCompare?: () => void;
  onSelection(mode: WritingMode): void;
  onReturn?: () => void;
  onBackToReview?: () => void;
  manualRecheck?: { summary: string; reference?: string | null; run(): void };
  onBackToStory?: () => void;
}

const selectionTools = ['polish', 'expand', 'compress', 'dialogue', 'rewrite'] as const;

export function EditorWorkspace(props: Props) {
  const { fileTitle } = useNavigationNames();
  const [lookup, remember] = useState<Passage>();
  const [note, takeNote] = useState<Passage>();
  const [selection, setSelection] = useState({ length: 0, from: 0 });
  const [find, openFind] = useState(0);
  const [tool, focusTool] = useState<{
    selection: typeof selection;
    index: number;
    name: string;
    extent: string;
  }>();
  const focus = tool?.selection === selection ? tool : undefined;
  const selectionBar = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const closeFind = () => {
    openFind(0);
    editor.current?.focus();
  };
  const { buffer, files, readOnly, focusMode } = props;
  const chapters = useMemo(() => files.filter((file) => file.category === 'manuscript'), [files]);
  const index = useMemo(
    () => chapters.findIndex((file) => file.path === buffer?.path),
    [chapters, buffer?.path]
  );
  if (!buffer)
    return (
      <div className="empty-editor">
        <BookOpen size={32} />
        <h2>开始写作</h2>
        <button className="primary" onClick={props.onNew}>
          <Plus size={16} />
          新建一章
        </button>
      </div>
    );
  const manuscript = index !== -1;
  const showTools = !find && !focusMode && manuscript && selection.length > 0 && !readOnly && !buffer.composing;
  const hasLookup = props.prior && props.notes && selection.length <= phraseLimit;
  const afterModes = selectionTools.length + (hasLookup ? 1 : 0);
  const practice = selection.length <= phraseLimit ? props.onPractice : undefined;
  const practiceIndex = afterModes + (props.onAskSelection ? 1 : 0);
  const inspectIndex = practiceIndex + (practice ? 1 : 0);
  const tabAt = (index: number) => ((focus?.index ?? 0) === index ? 0 : -1);
  const prev = chapters[index - 1]?.path;
  const next = chapters[index + 1]?.path;
  const name = fileTitle(buffer.path);
  const positionKey = cursorKey(buffer.projectRoot, buffer.workId, buffer.path);
  const canRead = manuscript && !buffer.composing && characters(buffer.content) > 0;
  return (
    <div
      className="editor-page"
      onKeyDownCapture={(event) => {
        const view = editor.current;
        if (
          !view ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          (event.target instanceof Element && event.target.closest('[aria-modal=true]'))
        )
          return;
        if (!view.composing && !view.compositionStarted && !buffer.composing) {
          if (primaryShortcut(event) && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            event.stopPropagation();
            openFind((n) => n + 1);
          } else if (
            event.key === 'F10' &&
            plainShortcut(event, true) &&
            view.contentDOM.contains(event.target as Node) &&
            !view.state.selection.main.empty &&
            selectionBar.current
          ) {
            event.preventDefault();
            event.stopPropagation();
            selectionBar.current.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
          } else if (find && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeFind();
          }
        }
      }}
    >
      <header className="editor-topbar">
        <div className="editor-document-heading">
          <span className="eyebrow">
            {manuscript ? '第 ' + (index + 1) + ' / ' + chapters.length + ' 章' : '故事资料'}
          </span>
          <h2 title={buffer.path}>{name}</h2>
        </div>
        <div className="editor-tools" role="toolbar" aria-label="写作工具">
          <button
            className="save-tool"
            title={
              buffer.composing ? '请先确认或取消选字' : buffer.failedSaves ? '立即重试保存 (⌘S)' : '保存 (⌘S)'
            }
            aria-label={buffer.composing ? '选字中' : buffer.failedSaves ? '重试保存' : '保存'}
            onClick={props.onSave}
            disabled={buffer.state !== 'dirty' || buffer.composing}
          >
            <Save size={16} />
            <span className="tool-label">
              {props.unreadable
                ? '不可读'
                : buffer.composing
                ? '选字中'
                : buffer.state === 'saving'
                ? '保存中'
                : buffer.state === 'saved'
                ? '已保存'
                : buffer.failedSaves
                ? '重试保存'
                : '保存'}
            </span>
          </button>
          <button
            title="文内查找与替换 (⌘F)"
            aria-label="文内查找与替换"
            aria-pressed={!!find}
            onClick={() => openFind((n) => n + 1)}
          >
            <Search size={16} />
          </button>
          {!focusMode && (
            <>
              <button title="恢复历史版本" aria-label="恢复历史版本" onClick={props.onRecovery}>
                <History size={17} />
              </button>
              <button
                title="并排预览排版"
                aria-label="并排预览排版"
                aria-pressed={props.preview}
                className={props.preview ? 'active' : ''}
                onClick={props.onTogglePreview}
              >
                <Columns2 size={17} />
              </button>
              {manuscript && (
                <>
                  <button
                    title="审阅本章"
                    aria-label="审阅本章"
                    disabled={!canRead || readOnly}
                    onClick={() => props.onAnalyze('manual')}
                  >
                    <Eye size={17} />
                    <span className="tool-label">审阅</span>
                  </button>
                  <button title="查看本章意见" aria-label="查看本章意见" onClick={props.onComments}>
                    <MessageSquareText size={16} />
                    {props.comments.length || ''}
                  </button>
                </>
              )}
              <button
                className="assist-trigger"
                onClick={props.onAssist}
                aria-label="写作助手"
                title="写作助手"
              >
                <Sparkles size={16} />
                助手
              </button>
            </>
          )}
          <button
            title={focusMode ? '退出专注 (Esc)' : '专注写作'}
            aria-label="切换专注写作"
            aria-pressed={focusMode}
            className={focusMode ? 'active' : ''}
            onClick={props.onToggleFocus}
          >
            <Maximize2 size={16} />
            {focusMode ? '退出专注' : ''}
          </button>
        </div>
      </header>
      {props.unreadable && (
        <div className="agent-lock" role="alert">
          磁盘文件已不可读。这里保留着上次打开的文字，请先复制留存，核对原件后再继续。
          <button onClick={props.onCopy}>复制当前稿</button>
        </div>
      )}
      {readOnly && (
        <div className="agent-lock">
          <Pencil size={15} />
          正在处理这份稿件，暂停编辑。<button onClick={props.onAssist}>查看进度或停止</button>
        </div>
      )}
      {!!find && editor.current && (
        <ChapterFind
          key={buffer.path}
          view={editor.current}
          title={name}
          content={buffer.content}
          opening={find}
          selection={selection}
          writable={!readOnly && !buffer.conflict && !props.unreadable && !buffer.composing}
          close={closeFind}
        />
      )}
      {lookup && lookup.filePath === buffer.path && props.prior && props.notes && (
        <PriorText
          project={props.notes.project}
          text={buffer.content}
          passage={lookup}
          close={() => remember(undefined)}
          onGo={props.prior.go}
          compare={!readOnly && buffer.state==='saved' && !buffer.conflict && !buffer.composing &&
            buffer.diskHash===lookup.hash ? props.prior.compare : undefined}
        />
      )}
      {note && props.notes && (
        <SelectionNote
          project={props.notes.project}
          passage={note}
          close={() => takeNote(undefined)}
          onSaved={props.notes.saved}
        />
      )}
      <div className={'editor-stage ' + (props.preview && !focusMode ? 'split-preview' : '')}>
        <Editor
          positionKey={positionKey}
          value={buffer.content}
          comments={props.comments}
          readOnly={readOnly}
          focusMode={focusMode}
          onChange={props.onChange}
          onComposition={props.onComposition}
          onBlur={() => {}}
          onCreate={(view) => {
            editor.current = view;
            props.onCreateEditor(view);
          }}
          onSelection={(length, from) => setSelection({ length, from })}
        />
        {props.preview && !focusMode && <MarkdownPreview content={buffer.content} />}
      </div>
      {/* Mount below the manuscript so selecting does not shift text away from the pointer. */}
      {/* Keep the live region mounted. Announce the entry point once, even when a drag extends the selection. */}
      <div role="status" aria-atomic="true" className="selection-announcement">
        {showTools
          ? focus
            ? '已选 ' + focus.extent + '。' + focus.name + '。左右键选择，Esc 回到原文。'
            : '选段工具可用。按 Shift + F10 进入，左右键选择，Esc 回到原文。'
          : ''}
      </div>
      {showTools && (
        <div
          className="selection-tools"
          role="toolbar"
          ref={selectionBar}
          aria-label="选段修改"
          aria-keyshortcuts="Shift+F10"
          onFocus={(event) => {
            const button = event.target;
            const view = editor.current;
            if (!view || !(button instanceof HTMLButtonElement)) return;
            const { from, to } = view.state.selection.main;
            // Count the editor's own normalized text only on entry, not on every drag.
            const extent = focus?.extent ?? passageExtent(view.state.sliceDoc(from, to));
            focusTool({
              selection,
              extent,
              index: Array.from(event.currentTarget.querySelectorAll('button')).indexOf(button),
              name: button.textContent ?? '',
            });
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) focusTool(undefined);
          }}
          onKeyDown={(event) => {
            if (
              event.defaultPrevented ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              !plainShortcut(event)
            )
              return;
            const tools = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
            const index = tools.indexOf(event.target as HTMLButtonElement);
            if (index < 0) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              editor.current?.focus();
              return;
            }
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                ? tools.length - 1
                : event.key === 'ArrowRight'
                ? (index + 1) % tools.length
                : event.key === 'ArrowLeft'
                ? (index + tools.length - 1) % tools.length
                : -1;
            if (next < 0) return;
            event.preventDefault();
            tools[next].focus({ preventScroll: true });
          }}
        >
          {hasLookup ? (
            <button
              className="prior-open"
              tabIndex={tabAt(0)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void props.prior?.select().then(remember)}
            >
              查前文
            </button>
          ) : props.onAskSelection ? null : (
            <span>选段</span>
          )}
          {selectionTools.map((key, i) => (
            <button
              key={key}
              tabIndex={tabAt(i + (hasLookup ? 1 : 0))}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.onSelection(key)}
            >
              {WRITING_ACTIONS[key].label}
            </button>
          ))}
          {props.onAskSelection && (
            <button
              tabIndex={tabAt(afterModes)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={props.onAskSelection}
            >
              问选段
            </button>
          )}
          {practice && (
            <button
              tabIndex={tabAt(practiceIndex)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={practice}
              title="把选段拿到讨论里，先看原句，再决定怎么问"
            >
              聊写法
            </button>
          )}
          <button
            tabIndex={tabAt(inspectIndex)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onAnalyze('selection')}
          >
            检查选段
          </button>
          {props.notes && (
            <button
              tabIndex={tabAt(inspectIndex + 1)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void props.notes?.select().then(takeNote)}
            >
              {buffer.state === 'dirty' ? '保存并记线索' : '记下线索'}
            </button>
          )}
          <kbd aria-hidden="true" title="按 Shift + F10 进入选段工具，按 Esc 回到原文。">
            Shift + F10
          </kbd>
        </div>
      )}
      {!focusMode && (
        <div className="chapter-nav">
          {props.manualRecheck && !props.readOnly && (
            <button title={props.manualRecheck.summary + '\n按已保存的正文精读本章，核对这条意见。'}
              onClick={props.manualRecheck.run}>
              复查刚改的一处
              {props.manualRecheck.reference === null ? ' · 不带原对照' :
                props.manualRecheck.reference ? ' · 对照' + fileTitle(props.manualRecheck.reference) : ''}
              {' · 最多 2 次'}
            </button>
          )}
          {props.onBackToReview && <button onClick={props.onBackToReview}>返回审阅处</button>}
          {props.onBackToStory && <button onClick={props.onBackToStory}>返回故事记录</button>}
          {props.onReturn && <button onClick={props.onReturn}>返回停笔处</button>}
          {manuscript && prev && (
            <button onClick={() => props.onOpen(prev)} title={fileTitle(prev)}>
              <ArrowLeft size={14} />
              上一章
            </button>
          )}
          {props.onCompare && <button onClick={props.onCompare}>查看本轮修改</button>}
          <span />
          {manuscript &&
            (next ? (
              <button onClick={() => props.onOpen(next)} title={fileTitle(next)}>
                下一章
                <ArrowRight size={14} />
              </button>
            ) : (
              <button onClick={props.onNew}>
                <Plus size={14} />
                新建下一章
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
