import { useFileNames } from '../lib/file-names';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentTaskRecord, WorkbenchApi } from '../shared/types';
import { comparisonReady } from '../shared/change-review';
import { errorMessage, sha256 } from '../lib/format';
import { readingContext, restorePieces, roundDiff, type RoundPiece } from '../shared/round-diff';
import { Modal } from './Modal';
import { Select } from './Select';
import { VersionDiff } from './VersionDiff';

function Passage({
  parts,
  index,
  side,
  withContext,
}: {
  parts: RoundPiece[];
  index: number;
  side: 'before' | 'after';
  withContext: boolean;
}) {
  const text = parts[index][side];
  const empty = side === 'before' ? '原来没有这一段' : '本轮删除';
  const context = withContext ? readingContext(parts, index, side) : undefined;
  const surroundings = context && (context.lead || context.tail);
  return (
    <section>
      <b>
        {side === 'before' ? '改前' : '本轮交付'}
        {surroundings && !text ? ' · ' + empty : ''}
      </b>
      {context && surroundings ? (
        <p>
          {context.lead}
          {text ? <mark>{text}</mark> : <span className="round-join" aria-label="衔接处" />}
          {context.tail}
        </p>
      ) : (
        <p>{text || empty}</p>
      )}
    </section>
  );
}

export function RoundComparison({
  record,
  view,
  onRestore,
  onClose,
}: {
  record: AgentTaskRecord;
  view: import('../shared/types').ViewScope;
  onRestore(path: string, hash: string, content: string): Promise<void>;
  onClose(): void;
}) {
  const { chapterLabel } = useFileNames();
  const [file, setFile] = useState(
    record.changedFiles.find((file) => comparisonReady(record, file)) ?? record.changedFiles[0]
  );
  const [loaded, setVersions] = useState<Awaited<ReturnType<WorkbenchApi['runVersions']>>>();
  const versions = loaded?.path === file ? loaded : undefined;
  const [restore, setRestore] = useState(new Set<number>());
  const [error, setError] = useState('');
  const [applied, setApplied] = useState('');
  const [withContext, setWithContext] = useState(false);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [undone, setUndone] = useState(false);
  const returnButton = useRef<HTMLButtonElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef(false);
  useEffect(() => {
    if (busy || !pendingFocus.current) return;
    pendingFocus.current = false;
    const button = applyButton.current;
    (button && !button.disabled ? button : returnButton.current)?.focus({ preventScroll: true });
  }, [busy]);
  useEffect(() => {
    let cancelled = false;
    setVersions(undefined);
    setRestore(new Set());
    setApplied('');
    setError('');
    setUndone(false);
    setWithContext(false);
    void window.workbench
      .runVersions(record.id, file, view)
      .then((result) => {
        if (result.path !== file) throw Error('两稿与当前章节不符，请重新打开对照。');
        if (!cancelled) setVersions(result);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [file, record.id]);
  const parts = useMemo(
    () => (versions ? roundDiff(versions.oldContent, versions.newContent) : []),
    [versions]
  );
  const changed = parts.flatMap((part, i) => (part.changed ? [i] : []));

  const apply = async () => {
    if (!versions?.current || !versions.token || versions.path !== file || busy) return;
    setBusy(true);
    setError('');
    try {
      const next = applied ? versions.newContent : restorePieces(parts, restore);
      const restoredToken = applied ? '' : await sha256(next);
      await onRestore(file, applied || versions.token, next);
      setApplied(restoredToken);
      setUndone(!!applied);
      if (applied) setRestore(new Set());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      pendingFocus.current = true;
      setBusy(false);
    }
  };
  return (
    <Modal title="比较本轮改动" locked={busy} onClose={onClose}>
      <div className="round-comparison">
        {record.state === 'awaiting-author' && (
          <p>这轮任务未正常结束。对照展示当时观察到的变化，其中可能包含同时发生的其他编辑。</p>
        )}
        <div className="round-tools">
          <Select
            aria-label="比较章节"
            value={file}
            disabled={busy}
            onChange={(e) => setFile(e.target.value)}
            entries={record.changedFiles.map((name) => ({ value: name, label: chapterLabel(name) }))}
          />
          {versions && <span>共 {changed.length} 处改动</span>}
          {!full && changed.length > 0 && parts.length > 1 && (
            <button
              className="round-read"
              aria-pressed={withContext}
              onClick={() => setWithContext(!withContext)}
            >
              {withContext ? '只看改动' : '顺读前后文'}
            </button>
          )}
          <button disabled={busy || !versions} onClick={() => setFull(!full)}>
            {full ? '按段选择' : '看完整对照'}
          </button>
        </div>
        {versions && !versions.current && (
          <p className="warning-copy">此后稿件又有修改。这里只比较这一次交付，无法直接覆盖当前稿。</p>
        )}
        <div role="status" aria-live="polite">
          {applied
            ? '已恢复第 ' +
              changed.flatMap((index, n) => (restore.has(index) ? [n + 1] : [])).join('、') +
              ' 处并保存。已勾选处采用左侧原文，其余保留本轮交付。'
            : undone
            ? '已撤销恢复，重新保存了本轮交付的文字。'
            : ''}
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {!versions && !error && <p role="status">正在读取两稿…</p>}
        {versions &&
          (full ? (
            <VersionDiff versions={versions} />
          ) : (
            <div className="round-changes">
              {changed.map((index, n) => (
                <article key={index}>
                  <label>
                    <input
                      type="checkbox"
                      checked={restore.has(index)}
                      disabled={!versions.current || busy || !!applied}
                      onChange={(event) => {
                        const next = new Set(restore);
                        if (event.target.checked) next.add(index);
                        else next.delete(index);
                        setRestore(next);
                      }}
                    />
                    第 {n + 1} 处 ·{' '}
                    {applied ? (restore.has(index) ? '已恢复改前文字' : '已保留本轮交付') : '恢复改前文字'}
                  </label>
                  <div>
                    <Passage parts={parts} index={index} side="before" withContext={withContext} />
                    <Passage parts={parts} index={index} side="after" withContext={withContext} />
                  </div>
                </article>
              ))}
            </div>
          ))}
        <div className="modal-actions">
          {versions?.current && changed.length > 0 && !full && !applied && (
            <button
              disabled={busy}
              onClick={() => setRestore(new Set(restore.size === changed.length ? [] : changed))}
            >
              {restore.size === changed.length ? '清空选择' : '全选改动'}
            </button>
          )}
          {versions?.current && changed.length > 0 && (!full || applied) && (
            <button
              ref={applyButton}
              className="primary"
              disabled={busy || (!applied && !restore.size)}
              onClick={() => void apply()}
            >
              {applied ? '撤销刚才的恢复' : '恢复所选 ' + restore.size + ' 处并保存'}
            </button>
          )}
          <button ref={returnButton} onClick={onClose} disabled={busy}>
            返回
          </button>
        </div>
      </div>
    </Modal>
  );
}
