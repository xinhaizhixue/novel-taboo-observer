import { useNavigationNames } from '../lib/file-names';
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Search, X } from 'lucide-react';
import type { SearchResult, ViewScope } from '../shared/types';
import { errorMessage } from '../lib/format';

export function ProjectSearch({
  view,
  focus,
  query,
  onChange,
  onChoose,
  onReplace,
  onReturn,
  version,
}: {
  view: ViewScope;
  focus: number;
  query: string;
  onChange(value: string): void;
  onChoose(hit: SearchResult): void;
  onReplace?(query: string): void;
  onReturn?: () => void;
  version?: number;
}) {
  const { fileTitle } = useNavigationNames();
  const [hits, setHits] = useState<SearchResult[]>([]);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState('');
  const [composing, setComposing] = useState(false);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focus) return;
    box.current?.focus();
    box.current?.select();
  }, [focus]);
  useEffect(() => {
    if (!open || !query.trim() || composing) {
      setHits([]);
      setPending(false);
      setError('');
      return;
    }
    let current = true;
    setHits([]);
    setSelected(0);
    setPending(true);
    setError('');
    const id = window.setTimeout(
      () =>
        void window.workbench
          .searchProject(query, view)
          .then((found) => {
            if (current) setHits(found);
          })
          .catch((e) => {
            if (current) setError(errorMessage(e));
          })
          .finally(() => {
            if (current) setPending(false);
          }),
      170
    );
    return () => {
      current = false;
      window.clearTimeout(id);
    };
  }, [query, open, composing, version, view.projectRoot, view.projectId, view.workId, view.localCopyId]);
  useEffect(() => {
    document.getElementById('search-item-' + selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const choose = (hit: SearchResult) => {
    setOpen(false);
    onChoose(hit);
  };
  const close = () => {
    setOpen(false);
    onChange('');
  };
  return (
    <div
      ref={root}
      className="project-search"
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <div className="sidebar-search">
        <Search size={15} />
        <input
          ref={box}
          aria-label="搜索正文与资料"
          title={window.workbench.platform === 'darwin' ? '搜索正文与资料 (⇧⌘F)' : '搜索正文与资料 (Ctrl+Shift+F)'}
          value={query}
          role="combobox"
          aria-controls="search-hits"
          aria-autocomplete="list"
          aria-expanded={open && !!query.trim()}
          aria-activedescendant={open && hits[selected] ? 'search-item-' + selected : undefined}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setOpen(true);
            onChange(e.target.value);
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || composing || e.keyCode === 229) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
              return;
            }
            if (!open || !query.trim() || !hits.length || pending || error) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setSelected((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
            }
            if (e.key === 'Enter' && hits[selected]) {
              e.preventDefault();
              choose(hits[selected]);
            }
          }}
          placeholder="搜正文与资料…"
        />
        {query ? (
          <button onClick={close} aria-label="清除搜索">
            <X size={14} />
          </button>
        ) : (
          !onReplace && <kbd>⇧⌘F</kbd>
        )}
        {onReplace && (
          <button
            type="button"
            className="replacement-start"
            aria-label="跨章替换"
            title="跨章替换和撤销"
            disabled={composing}
            onClick={() => {
              setOpen(false);
              onReplace(query);
            }}
          >
            替换
          </button>
        )}
      </div>
      {open && !!query.trim() && (
        <div id="search-hits" className="search-results" role="listbox">
          {pending || composing ? (
            <span className="search-pending">
              <LoaderCircle size={15} className="spin" />
              正在查找…
            </span>
          ) : error ? (
            <span>{error}</span>
          ) : (
            <>
              <div className="search-count" role="status">
                {hits.length
                  ? hits.length >= 300
                    ? '显示前 300 处，请增加关键词'
                    : '找到 ' + hits.length + ' 处'
                  : '没有找到匹配内容'}
              </div>
              {hits.map((hit, i) => {
                const offset = hit.quote ? hit.markOffset ?? hit.excerpt.indexOf(hit.quote) : -1;
                return (
                  <button
                    id={'search-item-' + i}
                    key={hit.path + '-' + hit.start}
                    role="option"
                    aria-selected={i === selected}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(hit)}
                  >
                    <b>
                      {fileTitle(hit.path)} ·{' '}
                      {hit.quote ? '第 ' + hit.line + ' 行 · ' + hit.column + ' 列' : '文件名'}
                    </b>
                    <span>
                      {offset < 0 ? (
                        hit.excerpt
                      ) : (
                        <>
                          {hit.excerpt.slice(0, offset)}
                          <mark>{hit.quote}</mark>
                          {hit.excerpt.slice(offset + hit.quote!.length)}
                        </>
                      )}
                    </span>
                    <small>{hit.path.split('/').slice(0, -1).join(' / ')}</small>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}
      {onReturn && (
        <button
          className="back-to-writing"
          onClick={() => {
            close();
            onReturn();
          }}
        >
          ← 返回停笔处
        </button>
      )}
    </div>
  );
}
