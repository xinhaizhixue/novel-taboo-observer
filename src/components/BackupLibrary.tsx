import { useState, useEffect, useMemo, useRef, useLayoutEffect } from 'react';
import { History } from 'lucide-react';
import type { BackupRef, BackupEntry, ProjectFile, ProjectState } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { chapterQuery } from '../shared/natural-sort';
import { versionLabels } from '../lib/version-labels';
import { characters, errorMessage } from '../lib/format';
import { backupRef, recoveryLabel, draftReminders, recoveryList } from '../lib/recovery';
import { Modal } from './Modal';

export type OpenHistory = (ref: BackupRef) => void;
type Source = { project: ProjectState; onHistory?: OpenHistory };
const pageSize = 20;

function useEntries(project: ProjectState, draftsOnly = false) {
  const { projectId, workId, localCopyId, projectRoot } = viewScope(project);
  const [entries, setEntries] = useState<BackupEntry[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setError('');
    setEntries(undefined);
    window.workbench
      .listRecovery(draftsOnly ? { kind: 'drafts' } : undefined, {
        projectId,
        workId,
        localCopyId,
        projectRoot,
      })
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, workId, localCopyId, projectRoot, draftsOnly]);
  return { entries, error };
}

export function DraftReminder({ project, skip, onHistory }: Source & { skip?: string }) {
  const { entries, error } = useEntries(project, true);
  const [limit, extend] = useState(3);
  const drafts = useMemo(
    () => (entries?.length ? draftReminders(project.files, entries, skip) : []),
    [entries, project.files, skip]
  );
  if (error)
    return (
      <p className="warning-copy" role="status">
        暂时无法核对本机备份。{error}
      </p>
    );
  if (!drafts.length || !onHistory) return null;
  const labels = versionLabels(
    drafts.map((entry) => entry.path),
    project.manifest.works
  );
  return (
    <section className="draft-reminder" aria-label="可能未保存的稿件">
      <p>有较新的本机备份。请先与现稿比较。</p>
      {drafts.slice(0, limit).map((row) => (
        <button type="button" key={row.id} onClick={() => onHistory(backupRef(row))}>
          <History size={15} aria-hidden="true" />
          {labels.get(row.path)} · {recoveryLabel(row)}
        </button>
      ))}
      {limit < drafts.length && (
        <button type="button" onClick={() => extend(limit + 10)}>
          另有 {drafts.length - limit} 份
        </button>
      )}
    </section>
  );
}

function stateText(file: ProjectFile | undefined, entry: BackupEntry) {
  if (entry.detached) return '原稿已移入回收站';
  if (!file) return '目录中未找到';
  if (file.unreadable) return '原稿暂不可读';
  if (!file.hash) return '未比较现稿';
  return file.hash === entry.contentHash ? '与已保存稿相同' : '与已保存稿不同';
}

export function BackupLibrary({ project, onClose, onHistory }: Source & { onClose(): void }) {
  const { entries: all, error: loadError } = useEntries(project);
  const entries = useMemo(() => all && recoveryList(all).rows, [all]);
  const [query, search] = useState('');
  const [onlyLost, missingOnly] = useState(false);
  const [limit, expand] = useState(pageSize);
  const [preview, select] = useState<{ entry: BackupEntry; content: string }>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [message, notice] = useState('');
  const prior = useRef<string | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const files = useMemo(() => new Map(project.files.map((file) => [file.path, file])), [project.files]);
  const labels = useMemo(
    () => versionLabels([...new Set(entries?.map((item) => item.path) ?? [])], project.manifest.works),
    [entries, project.manifest.works]
  );
  const missing = useMemo(
    () => new Set([...labels.keys()].filter((path) => !files.has(path) || files.get(path)?.unreadable)),
    [files, labels]
  );
  const unavailable = useMemo(
    () => new Set([...missing, ...(entries ?? []).filter((row) => row.detached).map((row) => row.path)]),
    [missing, entries]
  );
  const rows = useMemo(() => {
    const match = chapterQuery(query);
    const selected = new Set(
      [...labels].filter(([, title]) => !query.trim() || match(title)).map(([path]) => path)
    );
    return (
      entries?.filter(
        (item) => selected.has(item.path) && (!onlyLost || item.detached || missing.has(item.path))
      ) ?? []
    );
  }, [entries, labels, query, onlyLost, missing]);

  useLayoutEffect(() => {
    if (preview || !prior.current || !list.current) return;
    const opener = [...list.current.querySelectorAll<HTMLButtonElement>('button[data-backup]')].find(
      (button) => button.dataset.backup === prior.current
    );
    prior.current = undefined;
    opener?.focus();
  }, [preview]);

  const attempt = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    fail('');
    notice('');
    try {
      await action();
    } catch (cause) {
      fail(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const inspect = (entry: BackupEntry) =>
    void attempt(async () => {
      const content = await window.workbench.readBackup(backupRef(entry), viewScope(project));
      prior.current = entry.id;
      select({ entry, content });
    });
  const save = (entry: BackupEntry) =>
    void attempt(async () => {
      const target = await window.workbench.exportBackup(backupRef(entry), viewScope(project));
      if (target) notice('已另存到 ' + target);
    });

  return (
    <Modal title="找回本机备份" onClose={onClose} locked={busy}>
      <div className="backup-browser">
        {(error || loadError) && (
          <p className="form-error" role="alert">
            {error || loadError}
          </p>
        )}
        {preview ? (
          <div className="history-comparison">
            <div className="round-tools">
              <button
                type="button"
                autoFocus
                disabled={busy}
                onClick={() => {
                  select(undefined);
                  fail('');
                  notice('');
                }}
              >
                返回列表
              </button>
              <b>{labels.get(preview.entry.path)}</b>
            </div>
            <p>
              {new Date(preview.entry.createdAt).toLocaleString()} · {recoveryLabel(preview.entry)} ·{' '}
              {characters(preview.content).toLocaleString()} 字
            </p>
            {preview.entry.legacy && (
              <p className="warning-copy">早期备份无法区分同一作品的不同副本。请核对全文。</p>
            )}
            <textarea readOnly aria-label="本机备份全文" value={preview.content} placeholder="这份备份是空的" />
            <p>
              {stateText(files.get(preview.entry.path), preview.entry)}
              。另存时请选择作品目录外的新文件。原件保持不变。
            </p>
            {message && <p role="status">{message}</p>}
            <div className="modal-actions">
              {onHistory && !preview.entry.detached && !missing.has(preview.entry.path) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    onClose();
                    onHistory(backupRef(preview.entry));
                  }}
                >
                  去本章比较现稿
                </button>
              )}
              <button className="primary" type="button" disabled={busy} onClick={() => save(preview.entry)}>
                另存副本
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="modal-lead">
              本书在这台设备上留存的文字。原稿被移走或暂时打不开时，也可以先找回一份。
            </p>
            {entries && entries.length > 0 && (
              <>
                <input
                  type="search"
                  aria-label="查找备份"
                  placeholder="卷名、章号或资料名称"
                  value={query}
                  disabled={busy}
                  onChange={(event) => {
                    search(event.target.value);
                    expand(pageSize);
                    fail('');
                    if (list.current) list.current.scrollTop = 0;
                  }}
                />
                {unavailable.size > 0 && (
                  <label className="backup-filter">
                    <input
                      type="checkbox"
                      checked={onlyLost}
                      disabled={busy}
                      onChange={(event) => {
                        missingOnly(event.target.checked);
                        expand(pageSize);
                        fail('');
                        if (list.current) list.current.scrollTop = 0;
                      }}
                    />
                    只看已移走、未找到或不可读的 {unavailable.size} 份文件
                  </label>
                )}
                <p role="status">{rows.length ? '共 ' + rows.length + ' 份备份' : '没有匹配的备份'}</p>
              </>
            )}
            {!entries && !loadError && <p role="status">正在读取备份目录…</p>}
            {entries?.length === 0 && <p className="empty-copy">这本书在当前设备上还没有备份。</p>}
            {rows.length > 0 && (
              <div className="recovery-list" role="region" aria-label="匹配的备份" ref={list}>
                {rows.slice(0, limit).map((entry) => (
                  <article key={entry.id}>
                    <div>
                      <b>{labels.get(entry.path)}</b>
                      <span>{stateText(files.get(entry.path), entry)}</span>
                    </div>
                    <p>
                      {new Date(entry.createdAt).toLocaleString()} · {recoveryLabel(entry)}
                      {entry.legacy ? ' · 早期备份' : ''}
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      data-backup={entry.id}
                      aria-label={
                        '查看全文 · ' +
                        labels.get(entry.path) +
                        ' · ' +
                        new Date(entry.createdAt).toLocaleString()
                      }
                      onClick={() => inspect(entry)}
                    >
                      查看全文
                    </button>
                  </article>
                ))}
                {limit < rows.length && (
                  <button type="button" disabled={busy} onClick={() => expand(limit + pageSize)}>
                    继续查看 · 另有 {rows.length - limit} 份
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
