import { manifestChanges } from '../lib/version-labels';
import { PaperTheme } from '../lib/paper-theme';
import { Component, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { DiffModeEnum, DiffView } from '@git-diff-view/react';
import { generateDiffFile } from '@git-diff-view/file';
import { Columns2, FileJson2, Rows3, WrapText } from 'lucide-react';
import type { GitFileVersions } from '../shared/types';
import {
  eventSummary,
  formattingChanges,
  logChanges,
  maxDiffLines,
  needsPagedPreview,
  pageComparison,
} from '../lib/version-preview';
import '@git-diff-view/react/styles/diff-view-pure.css';

function language(path: string) {
  const extension = path.split('.').at(-1)?.toLowerCase();
  if (extension === 'md' || extension === 'markdown') return 'markdown';
  if (extension === 'json' || extension === 'jsonl') return 'json';
  if (extension === 'yaml' || extension === 'yml') return 'yaml';
  return 'plaintext';
}

function PageControls({
  page,
  count,
  first,
  select,
}: {
  page: number;
  count: number;
  first?: number;
  select(page: number): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const change = (value: number) => {
    if (!Number.isSafeInteger(value) || value < 0 || value >= count || value === page) {
      if (ref.current) ref.current.value = String(page + 1);
      return;
    }
    select(value);
    const owner = ref.current?.closest('.human-diff');
    if (owner) owner.scrollTop = 0;
  };
  return (
    <span className="compare-pages">
      {first !== undefined && (
        <button disabled={first === page} onClick={() => change(first)}>
          首处差异
        </button>
      )}
      <button disabled={page <= 0} onClick={() => change(page - 1)}>
        上一页
      </button>
      <input
        ref={ref}
        key={page}
        type="number"
        min={1}
        max={count}
        aria-label="对照页码"
        defaultValue={page + 1}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            change(e.currentTarget.valueAsNumber - 1);
          }
        }}
      />
      <span aria-live="polite">/ {count} 页</span>
      <button onClick={() => change((ref.current?.valueAsNumber ?? 0) - 1)}>跳转</button>
      <button disabled={page >= count - 1} onClick={() => change(page + 1)}>
        下一页
      </button>
    </span>
  );
}

function EventPreview({ events, page }: { events: NonNullable<ReturnType<typeof logChanges>>; page: number }) {
  return (
    <div className="event-diff-list">
      <div className="event-diff-intro">
        <b>
          新增 {events.added} 条记录{events.removed > 0 ? ' · 删除 ' + events.removed + ' 条记录' : ''}
        </b>
        {events.removed > 0 && (
          <span className="diff-caution">记录有删减。请核对原始差异，确认是否需要保留这个版本。</span>
        )}
      </div>
      {events.lines.slice(page * 32, page * 32 + 32).map(({ removed, line }, i) => {
        const event = eventSummary(line);
        return (
          <article key={i} className={removed ? 'removed' : ''}>
            <span>
              {removed ? '删除 · ' : ''}
              {event.label}
            </span>
            <div>
              <b>{event.title}</b>
              {event.detail && <p>{event.detail}</p>}
            </div>
            <time>{Number.isFinite(Date.parse(event.at)) ? new Date(event.at).toLocaleString() : ''}</time>
          </article>
        );
      })}
    </div>
  );
}

type Options = { split: boolean; wrap: boolean };
function PagedPreview({ versions, split, wrap }: { versions: GitFileVersions } & Options) {
  const { groups, count, first } = useMemo(
    () => pageComparison(versions.oldContent, versions.newContent),
    [versions]
  );
  const [index, setIndex] = useState(first);
  return (
    <>
      <div className="diff-toolbar page-compare-toolbar">
        <PageControls page={index} first={first} count={count} select={setIndex} />
      </div>
      <p className="diff-explain">按页对照两稿全文。标记从第一处延伸到最后一处差异，之间可能含有未改的文字。</p>
      <div className={'paged-comparison' + (split ? ' split' : '') + (wrap ? ' wrap' : '')}>
        {groups.map(({ pages, text, from, until }, i) => {
          const page = pages[index];
          const left = page && Math.max(from, page.start),
            right = page && Math.min(until, page.end);
          return (
            <section key={i}>
              <b>
                {i === 0 ? '改前' : '改后'}
                {page ? ' · 第 ' + page.line + '–' + page.endLine + ' 行' : ''}
              </b>
              {!page ? (
                <p>{!text ? '没有文字' : '已到这一稿的末尾'}</p>
              ) : (
                <pre>
                  {page.changed && right > left ? (
                    <>
                      {text.slice(page.start, left)}
                      <mark>{text.slice(left, right)}</mark>
                      {text.slice(right, page.end)}
                    </>
                  ) : (
                    text.slice(page.start, page.end)
                  )}
                </pre>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

class DiffBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function TextComparison({ versions, split, wrap }: { versions: GitFileVersions } & Options) {
  const theme = useContext(PaperTheme) === 'night' ? 'dark' : 'light';
  const diffFile = useMemo(() => {
    if (needsPagedPreview(versions)) return;
    const lang = language(versions.path);
    // The component skips the last unterminated line. Explain differences in line endings separately.
    const normalize = (text: string) => (text && !text.endsWith('\n') ? text + '\n' : text);
    const file = generateDiffFile(
      versions.oldExists ? versions.path : '/dev/null',
      normalize(versions.oldContent),
      versions.newExists ? versions.path : '/dev/null',
      normalize(versions.newContent),
      lang,
      lang,
      // The full comparison should show the opening and ending without a separate expand action.
      { context: maxDiffLines }
    );
    file.initTheme(theme);
    file.init();
    file.buildSplitDiffLines();
    file.buildUnifiedDiffLines();
    return file;
  }, [versions, theme]);
  if (!diffFile) return <PagedPreview versions={versions} split={split} wrap={wrap} />;
  return (
    <div className="diff-component">
      <DiffView
        diffFile={diffFile}
        diffViewMode={split ? DiffModeEnum.Split : DiffModeEnum.Unified}
        diffViewTheme={theme}
        diffViewHighlight
        diffViewWrap={wrap}
        diffViewFontSize={14}
      />
    </div>
  );
}

export function GitDiffViewer({ versions }: { versions: GitFileVersions }) {
  const [split, setSplit] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [raw, setRaw] = useState(false);
  const [eventPage, showPage] = useState(0);
  const events = useMemo(() => logChanges(versions), [versions]);
  const metadata = useMemo(() => manifestChanges(versions), [versions]);
  const notes = useMemo(() => formattingChanges(versions.oldContent, versions.newContent), [versions]);
  if (versions.binary)
    return (
      <div className="diff-empty">
        <b>无法按文字预览这两稿</b>
        <span>含有二进制内容或其他编码，不能选择这项改动。</span>
      </div>
    );
  if (versions.oldContent === versions.newContent)
    return (
      <div className="diff-empty">
        <b>
          {versions.oldExists === versions.newExists
            ? '两稿的文字相同'
            : versions.newExists
            ? '新增空文件'
            : '删除空文件'}
        </b>
        <span>可核对文件名和变更类型。</span>
      </div>
    );
  const showEvents = (events || metadata) && !raw;
  const options = { versions, split, wrap };
  return (
    <div className="human-diff">
      <div className="diff-toolbar" role="group" aria-label="差异显示方式">
        {(events || metadata) && (
          <button onClick={() => setRaw(!raw)}>
            <FileJson2 size={14} />
            {showEvents ? '查看原始差异' : metadata ? '返回信息摘要' : '返回事件摘要'}
          </button>
        )}
        {events && showEvents && events.lines.length > 32 && (
          <PageControls page={eventPage} count={Math.ceil(events.lines.length / 32)} select={showPage} />
        )}
        {!showEvents && (
          <>
            <button aria-pressed={!split} className={!split ? 'active' : ''} onClick={() => setSplit(false)}>
              <Rows3 size={14} />
              统一视图
            </button>
            <button aria-pressed={split} className={split ? 'active' : ''} onClick={() => setSplit(true)}>
              <Columns2 size={14} />
              并排视图
            </button>
            <button aria-pressed={wrap} className={wrap ? 'active' : ''} onClick={() => setWrap(!wrap)}>
              <WrapText size={14} />
              自动换行
            </button>
          </>
        )}
      </div>
      {notes.length > 0 && <p className="diff-explain">{notes.join(' ')}</p>}
      {metadata && showEvents ? (
        <div className="event-diff-list metadata-summary">
          {metadata.map(({ title, text }, i) => (
            <article key={i}>
              <span>{title}</span>
              <b>{text}</b>
            </article>
          ))}
        </div>
      ) : events && showEvents ? (
        <EventPreview events={events} page={eventPage} />
      ) : (
        <DiffBoundary fallback={<PagedPreview {...options} />}>
          <TextComparison {...options} />
        </DiffBoundary>
      )}
    </div>
  );
}
