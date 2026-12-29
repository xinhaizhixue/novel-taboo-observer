import { useFileNames } from '../lib/file-names';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { documentScope, sameDocumentScope, type BufferState } from '../lib/document-session';
import { characters, errorMessage } from '../lib/format';
import { roundDiff } from '../shared/round-diff';
import { backupRef, recoveryLabel as label, matchingBackup, recoveryList, matchesDraft, trialReading, type DraftRef } from '../lib/recovery';
import type { AgentTaskRecord, BackupRef, WorkbenchApi } from '../shared/types';
import { Modal } from './Modal';
import { manuscriptBody } from '../shared/manuscript';
import { HistoryReading } from './blind/HistoryReading';
import { TrialPassages } from './TrialPassages';
import { TrialReadingNote } from './TrialReadingNote';

type Entry = Awaited<ReturnType<WorkbenchApi['listRecovery']>>[number];
type Preview = { entry: Entry; baseline: BufferState; content: string };

function date(entry: Entry) {
  return new Date(entry.createdAt).toLocaleString();
}

function openingHint(current: string, backup: string, locked: boolean) {
  if (locked) return '现在可以先读，查看不会打断写作。';
  if (backup === current) return '和当前稿相同，无需恢复。';
  if (!manuscriptBody(current)) return '想从这里接下去，可以先恢复这份备份，再从正文里选“接着写”。';
  if (backup.startsWith(current)) return '这份备份包含当前原稿和接写的文字。请先读完新增部分，再决定是否恢复。';
  if (current.startsWith(backup) && manuscriptBody(backup) && manuscriptBody(current.slice(backup.length)))
    return '当前稿已包含这段，后面还有正文。恢复这份备份会删去后文。';
  return '恢复会替换当前稿，请先核对两份稿子中各自要留的文字。';
}

export function RecoveryDialog({
  buffer,
  locked,
  onClose,
  onRestore,
  preselect,
  records = [],
}: {
  records?: AgentTaskRecord[];
  preselect?: BackupRef | DraftRef;
  buffer: BufferState;
  locked: boolean;
  onClose(): void;
  onRestore(baseline: BufferState, content: string): Promise<void>;
}) {
  const { fileTitle } = useFileNames();
  const [entries, setEntries] = useState<Entry[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [blind, setBlind] = useState(false);
  const [full, setFull] = useState(false);
  // Zero opens the list at its start. A positive number reveals one
  // change, without selecting it or authorizing any change to the book.
  const [picking, setPicking] = useState<number>();
  const [limit, setLimit] = useState(16);
  const list = useRef<HTMLDivElement>(null);
  const returnTo = useRef<string | undefined>(undefined);
  const display = useMemo(() => entries && recoveryList(entries), [entries]);
  const rows = display?.rows;
  useLayoutEffect(() => {
    if (preview || !returnTo.current || !list.current) return;
    const target = returnTo.current;
    returnTo.current = undefined;
    Array.from(list.current.querySelectorAll<HTMLButtonElement>('button[data-backup]'))
      .find((button) => button.dataset.backup === target)
      ?.focus();
  }, [preview]);
  useEffect(() => {
    let active = true;
    void window.workbench
      .listRecovery(buffer.path, documentScope(buffer))
      .then((value) => {
        if (active) setEntries(value);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [buffer.path, buffer.projectRoot, buffer.localCopyId, buffer.workId]);

  async function inspect(entry: Entry, anonymous = false) {
    setBusy(true);
    setError('');
    try {
      const restored = await window.workbench.restoreRecovery(backupRef(entry), documentScope(buffer));
      if (restored.path !== buffer.path || restored.hash !== buffer.diskHash)
        throw new Error('文件刚刚有变动，请回到当前稿再比较。');
      if (anonymous) {
        const current = manuscriptBody(buffer.content);
        const old = manuscriptBody(restored.content);
        if (!current || !old) throw Error('盲读需要两份都有正文的稿件。');
        if (current === old) throw Error('去掉章题和批注后，两稿正文完全相同。');
      }
      setBlind(anonymous);
      setPreview({ entry, content: restored.content, baseline: buffer });
      setFull(false);
      setPicking(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const requested = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!preselect || !entries) return;
    const key = 'candidateHash' in preselect ? 'trial-' + preselect.candidateHash :
      'openingHash' in preselect ? 'opening-' + preselect.openingHash : preselect.id;
    if (requested.current === key) return;
    requested.current = key;
    const selected = preselect.path === buffer.path && entries.find((candidate) =>
      'id' in preselect ? matchingBackup(candidate, preselect) : matchesDraft(candidate, preselect));
    if (selected) void inspect(selected);
    else setError('这份备份有变化或已清理，请重新选择。');
  }, [entries, preselect, buffer.path]);

  const pieces = useMemo(
    () => preview && !blind ? roundDiff(preview.baseline.content, preview.content) : [],
    [preview, blind]
  );
  const changes = pieces.filter((item) => item.changed);
  const stale = preview?.baseline !== buffer || buffer.state !== 'saved';
  const canCompareAgain = stale && preview && !locked && buffer.state === 'saved' &&
    !buffer.composing && buffer.content === buffer.savedContent && !buffer.conflict &&
    preview.entry.path === buffer.path && preview.baseline.path === buffer.path &&
    sameDocumentScope(preview.baseline, buffer) && !preview.entry.detached && !preview.entry.legacy;
  const reading = useMemo(() => {
    if (!preview || blind) return;
    const info = trialReading(records, preview.entry, preview.baseline, preview.content,
      preselect && 'candidateHash' in preselect ? preselect : undefined);
    return info && preview.baseline !== buffer ? 'stale' : info;
  }, [preview, blind, records, buffer, preselect]);
  const mayPick = !!preview && preview.entry.reason === 'revision-candidate' &&
    !preview.entry.legacy && !preview.entry.detached && preview.entry.path === buffer.path &&
    buffer.path.startsWith('manuscript/') && changes.length > 1;
  const canPick = mayPick && !busy && !locked && !stale;
  function startPicking(number: number) {
    if (!canPick) return;
    setPicking(number);
    setError('');
  }
  async function restore(selection?: string) {
    if (!preview || stale || busy || locked) return;
    if (selection !== undefined && (picking === undefined || !mayPick)) return;
    setBusy(true);
    setError('');
    try {
      await onRestore(preview.baseline, selection ?? preview.content);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={'本地历史 · ' + fileTitle(buffer.path)} onClose={onClose} locked={busy}>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {blind && preview ? (
        stale ? (
          <p role="alert">当前稿有变化，请关闭后重新选择盲读版本。</p>
        ) : (
          <HistoryReading
            buffer={buffer}
            backup={preview.entry}
            content={preview.content}
            onExit={() => {
              returnTo.current = preview.entry.id;
              setBlind(false);
              setPreview(undefined);
            }}
          />
        )
      ) : preview && picking !== undefined && mayPick ? (
        <TrialPassages key={preview.entry.id} original={preview.baseline.content} pieces={pieces} startAt={picking}
          candidate={preview.content} reading={reading}
          stale={stale} locked={locked} busy={busy}
          back={() => { setPicking(undefined); setError(''); }} save={text => void restore(text)} />
      ) : preview ? (
        <div className="round-comparison history-comparison">
          <div className="round-tools">
            <button
              autoFocus
              disabled={busy}
              onClick={() => {
                const target = display?.paired.get(preview.entry.id) ?? preview.entry.id;
                returnTo.current = target;
                setLimit((previous) =>
                  Math.max(previous, (rows?.findIndex((item) => item.id === target) ?? -1) + 1)
                );
                setPreview(undefined);
                setError('');
              }}
            >
              返回列表
            </button>
            <b>
              {label(preview.entry)} · {date(preview.entry)}
            </b>
            {preview.entry.legacy && (
              <p className="warning-copy">这是早期备份，无法区分同一作品的多个本机副本。恢复前请核对全文。</p>
            )}
            <button onClick={() => setFull((value) => !value)}>{full ? '只看变化' : '读备份全文'}</button>
            {mayPick && <button disabled={!canPick}
              onClick={() => startPicking(0)}>从试改里挑几处</button>}
          </div>
          {stale && <div className="warning-copy">
            <p role="alert">这里比较的是打开时的底稿。正文有变化或尚未保存，暂时无法恢复。
              {!canCompareAgain && '请返回写作页确认。'}</p>
            {canCompareAgain && <button disabled={busy} onClick={() => void inspect(preview.entry)}>
              与最新稿重新比较
            </button>}
          </div>}
          <p role="status">
            {stale ? '打开时的底稿' : '当前稿'} {characters(preview.baseline.content).toLocaleString()} 字 · 备份{' '}
            {characters(preview.content).toLocaleString()} 字 ·{' '}
            {changes.length ? changes.length + ' 处变化' : stale ? '与当时的内容相同' : '与当前内容相同'}
          </p>
          {!stale && preview.entry.reason === 'writer-opening' && <p className="warning-copy">
            这份备份只有前段。{openingHint(preview.baseline.content, preview.content, locked)}
          </p>}
          <TrialReadingNote reading={reading} original={preview.baseline.content} candidate={preview.content}
            pieces={pieces} locate={canPick ? startPicking : undefined} />
          {full ? (
            <textarea readOnly aria-label="备份全文" value={preview.content} />
          ) : (
            <div className="round-changes">
              {changes.slice(0, 50).map((part, index) => (
                <label key={index}>
                  <div>
                    <section>
                      <b>{stale ? '打开时的底稿' : '当前稿'}</b>
                      <p>{part.before || '此处没有文字'}</p>
                    </section>
                    <section>
                      <b>{stale ? '备份' : '恢复后'}</b>
                      <p>{part.after || (stale ? '此处没有文字' : '此处文字将删除')}</p>
                    </section>
                  </div>
                </label>
              ))}
              {changes.length > 50 && <p>只展示前 50 处变化。可读备份全文，恢复将替换整个文件。</p>}
            </div>
          )}
          {!stale && (locked ? (
            <p>助手正在写这一章，交稿后再恢复。</p>
          ) : (
            changes.length > 0 && <p>恢复会替换并保存整个文件。当前稿将留在本地历史里，可以再次恢复。</p>
          ))}
          <div className="modal-actions">
            <button onClick={onClose} disabled={busy}>
              保留当前稿
            </button>
            <button
              disabled={busy || locked || !changes.length || stale}
              className="primary"
              onClick={() => void restore()}
            >
              备份当前稿并恢复
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="modal-lead">先比较，再决定是否恢复。这里只显示这台设备保存的版本。</p>
          <div className="recovery-list" ref={list}>
            {rows?.slice(0, limit).map((entry) => (
              <article key={entry.id}>
                <div>
                  <b>
                    {date(entry)} · {label(entry)}
                    {entry.legacy ? ' · 早期备份' : ''}
                  </b>
                  <span>{(entry.size / 1024).toFixed(1)} KB</span>
                </div>
                <button
                  disabled={busy}
                  data-backup={entry.id}
                  onClick={() => void inspect(entry)}
                  aria-label={'比较' + label(entry) + ' ' + date(entry)}
                >
                  {entry.contentHash === buffer.diskHash && buffer.state === 'saved'
                    ? '与当前稿相同 · 查看'
                    : '与当前稿比较'}
                </button>
                {buffer.path.startsWith('manuscript/') &&
                  !entry.legacy &&
                  buffer.state === 'saved' &&
                  buffer.diskHash !== entry.contentHash && (
                    <button
                      disabled={busy || locked}
                      aria-label={'匿名读两稿 ' + date(entry)}
                      onClick={() => void inspect(entry, true)}
                    >
                      匿名读两稿
                    </button>
                  )}
              </article>
            ))}
            {rows && rows.length > limit && (
              <button onClick={() => setLimit(limit + 32)}>显示更早的版本</button>
            )}
            {!entries && !error && <p>正在读取备份…</p>}
            {entries?.length === 0 && <p className="empty-copy">当前文件还没有本地备份。</p>}
          </div>
        </>
      )}
    </Modal>
  );
}
