import { useFileNames } from '../lib/file-names';
import { useMemo, useState } from 'react';
import { revisionChapters, checkAuthorRevision, currentRevisionChapter } from '../shared/author-revision';
import type { ReviewReport, ProjectState, AgentTaskRecord } from '../shared/types';
import { errorMessage } from '../lib/format';
import { readabilityRewriteTask, type AuthorRevision } from '../lib/readability-task';
import { Modal } from './Modal';

export interface ReturnReading {
  report: ReviewReport;
  chapter?: string;
  writer?: AgentTaskRecord;
}

export function AuthorRevisionDialog({
  project,
  reading,
  prepare,
  close,
}: {
  project: ProjectState;
  reading: ReturnReading;
  prepare: (task: AuthorRevision, writer?: AgentTaskRecord) => Promise<void>;
  close: () => void;
}) {
  const { chapterLabel } = useFileNames();
  const { report, writer } = reading;
  const chapters = revisionChapters(report);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const allowed = useMemo(
    () => new Set(revisionChapters(report).filter((file) => currentRevisionChapter(project, report, file))),
    [report, project.files, project.reviews]
  );
  const [selected, setSelection] = useState(() => {
    const here = reading.chapter ?? report.primaryFile;
    return allowed.has(here) ? [here] : [];
  });
  const changed = selected.some((file) => !allowed.has(file));
  const canPrepare = !busy && !!reason.trim() && !!selected.length && !changed;
  const [rewrite, setRewrite] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title="按我的意见改稿" onClose={close} locked={busy}>
      <form
        className="author-revision"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canPrepare) return;
          setBusy(true);
          setError('');
          try {
            const task = readabilityRewriteTask(report, reason, selected, rewrite ? 'rewrite' : 'revise');
            checkAuthorRevision(
              project,
              { role: 'writer', mode: task.mode, authorReviewId: report.id },
              task.writePaths
            );
            await prepare(task, writer);
            close();
          } catch (cause) {
            setError(errorMessage(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          想改哪里，哪些地方要保留？
          <textarea
            autoFocus
            value={reason}
            disabled={busy}
            rows={4}
            onChange={(e) => setReason(e.target.value)}
            placeholder="例如，补清她为什么折返。留着最后那句问话，别写出答案。"
          />
        </label>
        {changed && (
          <p role="alert" className="form-error">
            稿件或审阅记录有变化。请重新选择要改的章节。
          </p>
        )}
        {chapters.length === 1 ? (
          <p>只改 · {chapterLabel(chapters[0])}</p>
        ) : (
          <fieldset disabled={busy}>
            <legend>允许改动的章节</legend>
            {chapters.map((path) => (
              <label key={path}>
                <input
                  type="checkbox"
                  disabled={!allowed.has(path)}
                  checked={allowed.has(path) && selected.includes(path)}
                  onChange={(e) => {
                    const remaining = selected.filter((v) => allowed.has(v) && v !== path);
                    setSelection(e.target.checked ? [...remaining, path] : remaining);
                  }}
                />
                {chapterLabel(path)}
                {!allowed.has(path) && ' · 请用较新的审阅记录或重新精读'}
              </label>
            ))}
          </fieldset>
        )}
        <label>
          <input
            type="checkbox"
            checked={rewrite}
            disabled={busy}
            onChange={(e) => setRewrite(e.target.checked)}
          />
          允许重写场景、调整叙述顺序
        </label>
        <p className="modal-lead">
          {rewrite ? '按重写准备。' : '只处理指出的问题，保留其他段落。'}下一步可先看材料，确认后助手才会动笔。
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" type="submit" disabled={!canPrepare}>
            准备改稿
          </button>
        </div>
      </form>
    </Modal>
  );
}
