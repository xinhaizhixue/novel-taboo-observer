import { Select } from './Select';
import { reportPageSize, type reportWindow, type ReadingFilter } from '../lib/report-window';

export function ReportPager({
  page,
  query,
  onQuery,
  onKind,
  onPage,
}: {
  page: ReturnType<typeof reportWindow>;
  query: string;
  onQuery: (text: string) => void;
  onKind: (value: ReadingFilter) => void;
  onPage: (row: string) => void;
}) {
  if (!page.searchable) return null;
  const { count, offset, rows, first, last, previous, next } = page;
  return (
    <nav className="report-pager" aria-label="查找审阅报告">
      {page.mixed && (
        <Select
          aria-label="筛选审阅类型"
          value={page.kind}
          onChange={(event) => onKind(event.target.value as ReadingFilter)}
        >
          <option value="all">全部记录</option>
          <option value="report">只看精读</option>
          <option value="passage">试读与局部检查</option>
        </Select>
      )}
      <input
        type="search"
        value={query}
        aria-label="查找章名、报告摘要、选段提问或引句"
        placeholder="搜章名、摘要、提问或引句"
        onChange={(e) => onQuery(e.target.value)}
      />
      {query && <button onClick={() => onQuery('')}>清除查找</button>}
      <span role="status">
        {count > 0 ? offset + 1 + '–' + (offset + rows.length) + ' / ' + count + ' 份' : '未找到报告'}
      </span>
      {count > reportPageSize && (
        <div className="report-pages">
          {count > reportPageSize * 2 && (
            <button disabled={!previous} onClick={() => first && onPage(first)}>
              最新
            </button>
          )}
          <button disabled={!previous} onClick={() => previous && onPage(previous)}>
            上一页
          </button>
          <button disabled={!next} onClick={() => next && onPage(next)}>
            下一页
          </button>
          {count > reportPageSize * 2 && (
            <button disabled={!next} onClick={() => last && onPage(last)}>
              最早
            </button>
          )}
        </div>
      )}
    </nav>
  );
}
