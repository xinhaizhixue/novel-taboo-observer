import { useEffect, useState } from 'react';
import { viewScope, within, belongsToWork } from '../shared/work-scope';
import type { ProjectState, TrashSummary } from '../shared/types';
import { errorMessage } from '../lib/format';
import { contentObjectLabel } from '../lib/content-labels';

const pageSize = 12;
const area: Record<string, string> = {
  manuscript: '正文',
  planning: '大纲与剧情',
  research: '研究资料',
  canon: '人物与世界',
  decisions: '创作决定',
};

function location(project: ProjectState, entry: TrashSummary) {
  const work =
    entry.work?.item ??
    project.manifest.works.find(
      (item) => item.manuscriptRoot && within(item.manuscriptRoot, entry.originalPath)
    );
  if (work && project.manifest.kind === 'series') {
    const rest = entry.originalPath.slice(work.manuscriptRoot.length).replace(/^\//, '');
    return [work.title, ...rest.split('/')].filter(Boolean).join(' › ');
  }
  const [root, ...parts] = entry.originalPath.split('/');
  return [area[root] || root, ...parts].join(' › ');
}

export function LibraryBin({
  project,
  busy,
  onRestore,
}: {
  project: ProjectState;
  busy: string;
  onRestore(entry: TrashSummary): Promise<void>;
}) {
  const [items, setItems] = useState<TrashSummary[]>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const scope = JSON.stringify(viewScope(project));
  useEffect(() => {
    let current = true;
    setItems(undefined);
    setError('');
    void window.workbench
      .listTrash(viewScope(project))
      .then((rows) => {
        if (current) setItems(rows);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [scope, attempt]);
  const filter = query.trim().toLowerCase();
  const rows = items?.filter(
    (item) =>
      !filter ||
      [item.title, item.originalPath, location(project, item)].join(' ').toLowerCase().includes(filter)
  );
  return (
    <section className="trash-section" aria-label="工作台回收站">
      <header>
        <div>
          <span>工作台回收站</span>
          {items && (
            <b>
              {filter ? rows?.length + ' / ' : ''}
              {items.length} 项
            </b>
          )}
        </div>
        {items?.length ? <p>如原位置已有同名稿件，文件会留在回收站。</p> : null}
      </header>
      {!items && !error && <p role="status">正在读取回收站…</p>}
      {!items && error && (
        <div className="form-error" role="alert">
          回收站暂时无法读取。{error}{' '}
          <button type="button" onClick={() => setAttempt((v) => v + 1)}>
            重试
          </button>
        </div>
      )}
      {items && items.length > pageSize && (
        <input
          type="search"
          placeholder="查找书名、卷名或文件"
          aria-label="查找回收内容"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(pageSize);
          }}
        />
      )}
      {rows?.slice(0, limit).map((entry) => {
        const where = location(project, entry);
        const other = !entry.work && !belongsToWork(project.manifest, entry.originalPath);
        const home =
          other &&
          project.manifest.works.find(
            (item) => within(item.manuscriptRoot, entry.originalPath) || item.id === entry.workId
          );
        return (
          <article key={entry.id}>
            <div>
              <b>{entry.title}</b>
              <span title={entry.originalPath}>{where}</span>
              {other && (
                <span>{home ? '请先切换到《' + home.title + '》再恢复' : '请先恢复或切换到原来的分部'}</span>
              )}
              {entry.legacy && <span>早期记录，无法区分本机副本。请先核对原位置。</span>}
              <span>
                {contentObjectLabel(entry.kind, entry.category)} · {entry.files} 个文件 ·{' '}
                {entry.characters.toLocaleString()} 字
              </span>
            </div>
            <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>
            <button
              aria-label={'恢复到原位置 ' + where}
              disabled={!!busy || other}
              onClick={() => void onRestore(entry)}
            >
              {busy === entry.id ? '正在恢复…' : '恢复到原位置'}
            </button>
          </article>
        );
      })}
      {rows && rows.length > limit && (
        <button className="text-action" onClick={() => setLimit((value) => value + pageSize)}>
          再看 {Math.min(rows.length - limit, pageSize)} 项
        </button>
      )}
      {items && rows?.length === 0 && (
        <p className="empty-copy">
          {filter ? '没有匹配的回收内容。' : '回收站为空。移走的章节和资料可以在这里找回。'}
        </p>
      )}
    </section>
  );
}
