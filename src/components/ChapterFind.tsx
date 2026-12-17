import { invalidPaste, pastedText } from '../lib/paste';
import { plainShortcut, nextMatch } from '../lib/shortcuts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import {
  oversizedEdit,
  findInText,
  moveToMatch,
  replaceMatches,
  showHits,
  type FoundText,
} from '../lib/chapter-find';
import { editorText } from '../shared/text-position';
import { Modal } from './Modal';

type Change = { doc: Text; hits: FoundText; insert: string };

function ReplacePreview({
  change,
  title,
  close,
  apply,
}: {
  change: Change;
  title: string;
  close(): void;
  apply(starts: number[]): void;
}) {
  const {
    hits: { starts, content, query },
    insert,
  } = change;
  const [excluded, setExcluded] = useState(new Set<number>());
  const [page, setPage] = useState(0);
  const size = 8;
  const count = starts.length - excluded.size;
  return (
    <Modal title="核对要修改的原句" onClose={close}>
      <div className="chapter-replace-preview">
        <p>只改「{title}」。取消勾选可以保留原句。</p>
        <div className="replace-choices">
          <button onClick={() => setExcluded(new Set())}>全选</button>
          <button onClick={() => setExcluded(new Set(starts))}>清空选择</button>
          <span>
            已选 {count} / {starts.length} 处
          </span>
        </div>
        {starts.slice(page * size, (page + 1) * size).map((start, i) => {
          const end = start + query.length;
          return (
            <label key={start}>
              <input
                type="checkbox"
                checked={!excluded.has(start)}
                aria-label={'修改第 ' + (page * size + i + 1) + ' 处'}
                onChange={() => {
                  const next = new Set(excluded);
                  if (next.has(start)) next.delete(start);
                  else next.add(start);
                  setExcluded(next);
                }}
              />
              <span>
                {content.slice(Math.max(0, start - 36), start).replace(/^[\udc00-\udfff]/u, '')}
                <del>{query}</del>
                {!excluded.has(start) && <ins>{insert || '（删除）'}</ins>}
                {content.slice(end, end + 36).replace(/[\ud800-\udbff]$/u, '')}
              </span>
            </label>
          );
        })}
        {starts.length > size && (
          <div className="replace-choices">
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <span>
              第 {page + 1} / {Math.ceil(starts.length / size)} 页
            </span>
            <button disabled={(page + 1) * size >= starts.length} onClick={() => setPage(page + 1)}>
              下一页
            </button>
          </div>
        )}
        <div className="dialog-actions">
          <button onClick={close}>取消</button>
          <button
            className="primary"
            disabled={!count}
            onClick={() => apply(starts.filter((position) => !excluded.has(position)))}
          >
            {insert ? '替换' : '删除'}所选 {count} 处
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface Props {
  view: EditorView;
  title: string;
  content: string;
  opening: number;
  writable: boolean;
  selection: { length: number; from: number };
  close(): void;
}

export function ChapterFind({ view, title, content, opening, writable, selection, close }: Props) {
  const [query, search] = useState('');
  const [insert, replace] = useState('');
  const [expanded, expand] = useState(false);
  const [preview, inspect] = useState<Change>();
  const [receipt, showReceipt] = useState<{ result: Text; count: number }>();
  const [warning, warn] = useState('');
  const find = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const plain = useMemo(() => editorText(content), [content]);
  const hits = useMemo(() => findInText(plain, query), [plain, query]);
  const count = hits.starts.length;
  const active = selection.length === query.length ? hits.starts.indexOf(selection.from) : -1;
  const enabled = writable && !view.state.readOnly;
  const current = receipt && receipt.result === view.state.doc ? receipt : undefined;

  useLayoutEffect(() => {
    const { from, to } = view.state.selection.main;
    const selected = to - from <= 256 ? view.state.sliceDoc(from, to) : '';
    if (selected && !selected.includes('\n')) search(selected);
    find.current?.focus();
    find.current?.select();
  }, [view, opening]);
  useEffect(() => {
    if (view.dom.isConnected) view.dispatch({ effects: showHits.of(hits) });
  }, [view, hits]);
  useEffect(
    () => () => {
      if (view.dom.isConnected) view.dispatch({ effects: showHits.of(undefined) });
    },
    [view]
  );
  useEffect(() => {
    if (receipt && view.state.doc === receipt.result && view.dom.isConnected && !view.dom.closest('[inert]'))
      view.focus();
  }, [view, receipt]);
  useEffect(() => {
    const navigate = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || preview) return;
      if (nextMatch(event)) {
        event.preventDefault();
        moveToMatch(view, hits, event.shiftKey);
      }
    };
    view.dom.addEventListener('keydown', navigate, true);
    return () => view.dom.removeEventListener('keydown', navigate, true);
  }, [view, hits, preview]);
  useEffect(() => {
    if (preview && (!enabled || preview.doc !== view.state.doc || preview.hits !== hits)) {
      inspect(undefined);
      warn('稿件或编辑权限已变化，请重新查找。');
    }
  }, [enabled, preview, view, hits]);

  function move(up = false) {
    if (composing.current) return;
    if (moveToMatch(view, hits, up)) warn('');
  }
  function apply(change: Change, starts: number[]) {
    inspect(undefined);
    if (
      !enabled ||
      composing.current ||
      change.hits !== hits ||
      change.insert !== insert ||
      !replaceMatches(view, change.doc, hits, starts, insert)
    ) {
      warn('这份稿件正在变化，未替换。请重新核对原句。');
      return;
    }
    showReceipt({ result: view.state.doc, count: starts.length });
    warn('');
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      composing.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      (event.target instanceof Element && event.target.closest('[aria-modal=true]'))
    )
      return;
    if (
      (event.key === 'Enter' &&
        event.target instanceof HTMLInputElement &&
        plainShortcut(event, event.shiftKey)) ||
      nextMatch(event)
    ) {
      event.preventDefault();
      move(event.shiftKey);
    }
  }

  const canChange = !!count && insert !== query;
  const tooMany = oversizedEdit(count, query, insert);
  return (
    <div
      className="chapter-find"
      role="search"
      aria-label="文内查找与替换"
      onKeyDown={key}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onBlur={() => {
        composing.current = false;
      }}
      onPaste={(event) => {
        const text = pastedText(event.clipboardData);
        if (text === undefined) {
          event.preventDefault();
          warn(invalidPaste);
          return;
        }
        if (/[\r\n]/u.test(text)) {
          event.preventDefault();
          warn('只能查找和替换单行文字，未粘贴。');
        }
      }}
    >
      <div>
        <input
          ref={find}
          aria-label="文内查找"
          placeholder="查找原文"
          value={query}
          onChange={(event) => {
            search(event.currentTarget.value);
            warn('');
            showReceipt(undefined);
          }}
        />
        <small role="status">
          {query ? (count ? (active >= 0 ? active + 1 + ' / ' : '') + count + ' 处' : '没有找到') : '精确匹配'}
        </small>
        <button aria-label="上一处" title="上一处 (Shift Enter)" onClick={() => move(true)} disabled={!count}>
          <ArrowUp size={16} />
        </button>
        <button aria-label="下一处" title="下一处 (Enter)" onClick={() => move()} disabled={!count}>
          <ArrowDown size={16} />
        </button>
        {enabled && (
          <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? '收起替换' : '替换'}
          </button>
        )}
        <button aria-label="关闭查找" title="关闭查找 (Esc)" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {expanded && enabled && (
        <div>
          <input
            aria-label="替换为"
            placeholder="替换为，留空会删除"
            value={insert}
            onChange={(event) => {
              replace(event.currentTarget.value);
              warn('');
            }}
          />
          <button
            disabled={!canChange || active < 0}
            onClick={() => {
              const { from, to } = view.state.selection.main;
              if (from !== selection.from || to !== from + query.length) {
                warn('请先定位要改的原句。');
                return;
              }
              apply({ doc: view.state.doc, hits, insert }, [from]);
            }}
          >
            {insert ? '替换此处' : '删除此处'}
          </button>
          <button
            disabled={!canChange || tooMany}
            onClick={() => inspect({ doc: view.state.doc, hits, insert })}
          >
            预览批量修改
          </button>
          {count > 0 && active < 0 && !tooMany && <small>按回车定位一处</small>}
          {tooMany && <small>批量改动过大，请缩小查找范围或减少替换文字。</small>}
        </div>
      )}
      {warning ? (
        <p role="alert">{warning}</p>
      ) : (
        current &&
        enabled && (
          <div role="status">
            已修改 {current.count} 处
            <button
              onClick={() => {
                if (
                  view.state.doc === current.result &&
                  !view.state.readOnly &&
                  !view.composing &&
                  !view.compositionStarted &&
                  undo(view)
                ) {
                  showReceipt(undefined);
                  view.focus();
                }
              }}
            >
              撤销本次修改
            </button>
          </div>
        )
      )}
      {preview && (
        <ReplacePreview
          change={preview}
          title={title}
          close={() => inspect(undefined)}
          apply={(starts) => apply(preview, starts)}
        />
      )}
    </div>
  );
}
