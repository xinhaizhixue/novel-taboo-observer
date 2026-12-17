import { useEffect, useMemo, useRef, useState } from 'react';
import { useFileNames } from '../lib/file-names';
import { errorMessage } from '../lib/format';
import { maxKeptExamples, suggestedPreference, type EditExample } from '../shared/edit-examples';
import type { AuthorProfile, ViewScope } from '../shared/types';
import { Modal } from './Modal';

const pageSize = 24;

export function LearnFromEdits({
  view,
  onClose,
  onSaved,
}: {
  view: ViewScope;
  onClose(): void;
  onSaved(profile: AuthorProfile): void;
}) {
  const { chapterLabel } = useFileNames();
  const [rows, examples] = useState<EditExample[]>();
  const [error, report] = useState('');
  const [busy, saving] = useState(false);
  const [ids, choose] = useState<string[]>([]);
  const [note, write] = useState<string>();
  const [whole, setWhole] = useState(false);
  const [query, filter] = useState('');
  const [limit, show] = useState(pageSize);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    window.workbench
      .getEditExamples(view)
      .then((items) => {
        if (active) examples(items);
      })
      .catch((err) => {
        if (active) report(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [view.projectId, view.workId, view.localCopyId, view.projectRoot]);
  const picked = useMemo(() => rows?.filter((r) => ids.includes(r.id)) ?? [], [rows, ids]);
  const sampled = useMemo(() => rows?.filter((r) => r.keptCount) ?? [], [rows]);
  const matches = useMemo(() => {
    const find = query.trim();
    if (!rows || !find) return rows ?? [];
    return rows.filter((r) => r.before.includes(find) || r.after.includes(find) || r.action.includes(find));
  }, [query, rows]);
  const group = matches.slice(0, limit);
  // A different search must never leave a checked passage hidden on confirmation.
  const visible = [...picked.filter((row) => !group.includes(row)), ...group];
  const several = new Set(picked.map((row) => row.chapterKey)).size > 1;
  const possible = suggestedPreference(picked);
  const text = note ?? possible;
  const ready = ids.length > 0 && text.trim() && (whole || !several) && !busy;
  const save = async () => {
    if (!ready) return;
    saving(true);
    report('');
    try {
      onSaved(
        await window.workbench.saveEditPreference({ ids, text, scope: whole ? 'work' : 'chapter' }, view)
      );
    } catch (e) {
      report(errorMessage(e));
      saving(false);
    }
  };
  return (
    <Modal title="从改稿里选偏好" onClose={onClose} locked={busy}>
      <p>仅在本机比对最近有交付的十二章。每章核对最后一次交稿与保存稿，你也可以选保留下来的原话。</p>
      {!rows && !error && <p role="status">正在核对交稿与现稿…</p>}
      {rows && !rows.length && (
        <p>
          暂时没有能对上的片段。需要本机的写前、交稿版本和连续的编辑器保存记录。外部改动和未保存的章节会跳过。
        </p>
      )}
      {!!rows?.length && (
        <>
          {sampled.map((row) => (
            <p key={row.id} className="muted">
              {chapterLabel(row.filePath)}有 {row.keptCount} 处保留。按位置取 {maxKeptExamples}{' '}
              处供查找，改动另列。
            </p>
          ))}
          {rows.length > pageSize && (
            <label>
              查找交稿或现稿中的文字
              <input
                type="search"
                value={query}
                disabled={busy}
                placeholder="搜一句话，或输入“删除”“精简”等"
                onChange={(e) => {
                  filter(e.target.value);
                  show(pageSize);
                  if (list.current) list.current.scrollTop = 0;
                }}
              />
            </label>
          )}
          {!matches.length && <small role="status">没有匹配的例子。已选的依据仍会保留。</small>}
          <div className="edit-examples" role="group" aria-label="选择改稿依据" ref={list}>
            {visible.map((row) => (
              <label key={row.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(row.id)}
                  disabled={busy || (!ids.includes(row.id) && ids.length >= 6)}
                  onChange={(e) => {
                    choose(e.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id));
                    setWhole(false);
                    report('');
                  }}
                />
                <span>
                  <small>
                    {chapterLabel(row.filePath)} · {row.action} · 交稿位置 {row.from + 1} ·{' '}
                    {row.writerHash.slice(0, 8)} → {row.currentHash.slice(0, 8)}
                  </small>
                  <span>交稿　{row.before}</span>
                  {row.after !== row.before && <span>现稿　{row.after || '（已删除）'}</span>}
                </span>
              </label>
            ))}
            {matches.length > limit && (
              <button type="button" disabled={busy} onClick={() => show(limit + pageSize)}>
                继续看 · 还有 {matches.length - limit} 处
              </button>
            )}
          </div>
          <label>
            今后遇到什么情况，可以怎么写？已选 {ids.length} / 6
            <textarea
              rows={3}
              value={text}
              maxLength={400}
              disabled={busy}
              onChange={(e) => write(e.target.value)}
              placeholder="请用自己的话说。两处相似改动可以得到一条参考写法。"
            />
          </label>
          {possible && note === undefined && (
            <p className="muted">这是根据重复改动猜的写法，可以改成自己的意思。</p>
          )}
          <label className="check-line">
            <input
              type="checkbox"
              disabled={busy || !ids.length}
              checked={whole}
              onChange={(e) => setWhole(e.target.checked)}
            />
            也用于本部作品的其他章节
          </label>
          <small>
            {!whole && several
              ? '当前跨章，请选择同一章的片段或明确扩大使用范围。'
              : '依据随本书保存。写作只用你确认的写法，例句不发给模型。随时可编辑、停用或删除。'}
          </small>
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button onClick={onClose} disabled={busy}>
          关闭
        </button>
        {!!rows?.length && (
          <button className="primary" disabled={!ready} onClick={() => void save()}>
            {busy ? '正在核对…' : whole ? '确认本部采用' : '确认本章采用'}
          </button>
        )}
      </div>
    </Modal>
  );
}
