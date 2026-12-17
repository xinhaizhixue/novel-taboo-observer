import { useFileNames } from '../lib/file-names';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { ReplacementPreview } from '../shared/manuscript-replace';

const perPage = 20;
type ReviewRow = { path: string; head: number; tail: number; shownFrom: number; shownTo: number };
function displayRows(preview: ReplacementPreview, chosen: Set<number>, page: number) {
  let total = 0,
    selectedFiles = 0;
  const shown: ReviewRow[] = [];
  const start = perPage * page,
    end = start + perPage;
  preview.chapters.forEach(({ hits, path }) => {
    const head = total;
    total += hits.length;
    if (hits.some((_, i) => chosen.has(i + head))) selectedFiles++;
    if (total > start && head < end)
      shown.push({ path, head, tail: total, shownFrom: Math.max(start, head), shownTo: Math.min(total, end) });
  });
  return { total, selectedFiles, shown };
}
function GroupChoice({
  chosen,
  start,
  end,
  change,
  label,
  children,
}: {
  chosen: Set<number>;
  start: number;
  end: number;
  change: (start: number, end: number, value: boolean) => void;
  label: string;
  children: ReactNode;
}) {
  let count = 0;
  for (let i = start; i < end; i++) if (chosen.has(i)) count++;
  const all = count === end - start;
  return (
    <label className="replace-pick">
      <input
        type="checkbox"
        aria-label={label}
        checked={all}
        ref={(node) => {
          if (node) node.indeterminate = count !== 0 && !all;
        }}
        onChange={(event) => change(start, end, event.target.checked)}
      />
      {children}
    </label>
  );
}

export function ReplacementReview({
  preview,
  pending,
  onBack,
  onApply,
}: {
  preview: ReplacementPreview;
  pending: boolean;
  onBack: () => void;
  onApply: (chosen: number[]) => void;
}) {
  const { chapterLabel } = useFileNames();
  const [chosen, setChosen] = useState<Set<number>>(() => new Set());
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const { total, selectedFiles, shown } = displayRows(preview, chosen, page);
  const pages = Math.ceil(total / perPage);
  const change = (start: number, end: number, value: boolean) => {
    if (pending) return;
    setChosen((old) => {
      const next = new Set(old);
      for (let i = start; i < end; i++)
        if (value) next.add(i);
        else next.delete(i);
      return next;
    });
  };
  const turn = (page: number) => {
    setPage(page);
    if (list.current) list.current.scrollTop = 0;
  };
  const rows = useMemo(() => new Map(preview.chapters.map((c) => [c.path, c.hits])), [preview]);
  return (
    <>
      <div className="replace-proposal">
        <del>{preview.find}</del>
        <span aria-label="替换为"> → </span>
        <ins>{preview.replacement}</ins>
      </div>
      <div className="replace-stats">
        <span role="status">
          已查 {preview.scanned} 章 ·{' '}
          {total ? preview.chapters.length + ' 章命中 ' + total + ' 处' : '没有匹配的正文'}
        </span>
        <button className="text-action" disabled={pending} onClick={onBack}>
          修改查找条件
        </button>
      </div>
      {preview.skipped.length > 0 && (
        <p className="warning-copy">
          跳过 {preview.skipped.length} 章无法读取的稿件，包括
          {preview.skipped.slice(0, 3).map(chapterLabel).join('、')}。请先保留原件，检查编码。
        </p>
      )}
      {!total ? (
        <p className="modal-lead">这里按原字查找，区分大小写和全半角。文件名、资料和隐藏批注不在范围内。</p>
      ) : (
        <>
          <div className="replace-controls">
            <GroupChoice chosen={chosen} start={0} end={total} change={change} label={'全选 ' + total + ' 处'}>
              全选{pages > 1 ? '所有页' : ''} · {total} 处
            </GroupChoice>
            {pages > 1 && (
              <div className="replace-pages">
                <button disabled={!page || pending} onClick={() => turn(page - 1)}>
                  上一页
                </button>
                <span aria-live="polite">
                  {page + 1} / {pages}
                </span>
                <button disabled={page + 1 === pages || pending} onClick={() => turn(page + 1)}>
                  下一页
                </button>
              </div>
            )}
          </div>
          <div className="replace-list" ref={list} aria-label="逐处核对" role="region" tabIndex={0}>
            {shown.map(({ path, head, tail, shownFrom, shownTo }) => {
              const name = chapterLabel(path),
                hits = rows.get(path)!;
              return (
                <section key={path}>
                  <GroupChoice
                    chosen={chosen}
                    start={head}
                    end={tail}
                    change={change}
                    label={'选择整章 ' + name + ' · ' + hits.length + ' 处'}
                  >
                    <b>{name}</b>
                    <small>整章 {hits.length} 处</small>
                  </GroupChoice>
                  {hits.slice(shownFrom - head, shownTo - head).map(({ left, right, line }, n) => {
                    const id = shownFrom + n;
                    return (
                      <label key={id} className="replace-hit">
                        <input
                          type="checkbox"
                          checked={chosen.has(id)}
                          onChange={(e) => change(id, id + 1, e.target.checked)}
                          aria-label={name + ' 第 ' + line + ' 行 · 第 ' + (id - head + 1) + ' 处'}
                          aria-describedby={'replacement-context-' + id}
                        />
                        <small>第 {line} 行</small>
                        <span id={'replacement-context-' + id}>
                          {left}
                          <del>{preview.find}</del>
                          <span className="replace-arrow" role="img" aria-label="替换为">→</span>
                          <ins>{preview.replacement}</ins>
                          {right}
                        </span>
                      </label>
                    );
                  })}
                </section>
              );
            })}
          </div>
          <p className="replace-note">只改勾选处。写入前会在本机备份，可整批撤销。正文改过后需逐章对照备份。</p>
          <div className="modal-actions">
            <span aria-live="polite">
              {chosen.size ? '已选 ' + selectedFiles + ' 章 · ' + chosen.size + ' 处' : '请勾选要替换的文字'}
            </span>
            <button className="primary" disabled={pending || !chosen.size} onClick={() => onApply([...chosen])}>
              {pending ? '正在备份并替换…' : '替换所选文字'}
            </button>
          </div>
        </>
      )}
    </>
  );
}
