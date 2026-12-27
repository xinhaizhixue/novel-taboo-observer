import { useFileNames } from '../lib/file-names';
import { LocalReminders } from './LocalReminders';
import { proofHints } from '../shared/proofreading';
import { StageRecap } from './StageRecap';
import { locateRecap, locateManuscriptQuote } from '../shared/stage-recap';
import { useEffect, useMemo, useState, useLayoutEffect, useRef } from 'react';
import { Clipboard, Download, RefreshCw } from 'lucide-react';
import { commentNeedsAction } from '../shared/comments';
import { errorMessage } from '../lib/format';
import { currentWorkTitle } from '../shared/creative-actions';
import { volumeOf } from '../shared/review-plan';
import { readingCoverage, latestReadingByChapter, previousReadings } from '../shared/review-state';
import { openThread, usableFact } from '../shared/story';
import { activeWork, viewScope } from '../shared/work-scope';
import type { SubmissionPreview, SubmissionScope } from '../shared/submission';
import type { ProjectState } from '../shared/types';
import { Modal } from './Modal';

interface Props {
  project: ProjectState;
  refresh?(): Promise<void>;
  onOpen(file: string): void;
  onClose(): void;
  onReview(): void;
  onStory(): void;
}

export function SubmissionDialog({ project, onOpen, onClose, onReview, onStory, refresh }: Props) {
  const { fileTitle } = useFileNames();
  const { manifest } = project;
  const work = activeWork(manifest);
  const files = project.files.filter((file) => file.category === 'manuscript');
  const compactName = (file: string) =>
    file.slice(work.manuscriptRoot.length + 1).replace(/\.(txt|markdown|md)$/i, '');
  const volumes = [...new Set(files.map((file) => volumeOf(file.path)))];
  const [selection, select] = useState('');
  const [index, open] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [destination, setDestination] = useState('');
  const [status, setStatus] = useState('');
  const [version, reload] = useState(0);
  const [preview, show] = useState<SubmissionPreview>();
  const scope = useMemo<SubmissionScope & import('../shared/types').ViewScope>(
    () => ({
      ...viewScope(project),
      volume: selection.startsWith('v:') ? selection.slice(2) : undefined,
      chapter: selection.startsWith('c:') ? selection.slice(2) : undefined,
    }),
    [project.root, project.localCopyId, manifest.projectId, manifest.activeWorkId, selection]
  );
  useEffect(() => {
    let live = true;
    setStatus('');
    setError('');
    show(undefined);
    open(0);
    void window.workbench
      .previewSubmission(scope)
      .then((value) => {
        if (live) {
          show(value);
          open(
            Math.max(
              0,
              value.chapters.findIndex((ch) => ch.text)
            )
          );
        }
      })
      .catch((cause) => {
        if (live) setError(errorMessage(cause));
      });
    return () => {
      live = false;
    };
  }, [scope, version]);

  const chapters = preview?.chapters ?? [];
  const previewText = useRef<HTMLTextAreaElement>(null);
  const [location, locate] = useState<{
    index: number;
    quote: string;
    offset?: number;
    sourceStart?: number;
    preview: SubmissionPreview;
  }>();
  const present = chapters.filter((ch) => ch.text);
  const visible = new Set(chapters.map((ch) => ch.path));
  const total = present.reduce((count, row) => count + row.characters, 0);
  const latest = useMemo(() => latestReadingByChapter(project.reviews ?? []), [project.reviews]);
  const evidence = useMemo(() => readingCoverage(project.files), [project.files]);
  const previous = useMemo(
    () => previousReadings(project.reviews ?? [], latest, evidence),
    [project.reviews, latest, evidence]
  );
  const earlier = present.filter((ch) => previous.has(ch.path)).length;
  const inspected = present.filter((ch) => evidence(latest.get(ch.path)) === 'current').length;
  const inReview = present.filter((ch) => latest.get(ch.path)?.status === 'running').length;
  const updates = present.filter((ch) => evidence(latest.get(ch.path)) === 'changed').length;
  const comments = project.comments.filter((row) => visible.has(row.anchor.filePath));
  const pending = comments.filter(
    (row) =>
      commentNeedsAction(row) ||
      row.version === 'needs-review' ||
      (row.version === 'current' && row.status === 'deferred')
  );
  const threads = project.facts.filter(openThread);
  const uncertain = project.facts.filter((fact) => fact.status !== 'deprecated' && !usableFact(fact));
  const flagged = chapters.map((row, i) => ({ row, i })).filter((item) => item.row.warnings.length);
  const chapter = chapters[index];
  const local = useMemo(
    () => (chapter?.warnings.length ? proofHints(chapter.text, 'submission') : []),
    [chapter]
  );
  const selected = files.filter(
    (file) =>
      (!scope.volume || volumeOf(file.path) === scope.volume) && (!scope.chapter || scope.chapter === file.path)
  );
  const stale =
    !!preview &&
    (selected.length !== chapters.length ||
      selected.some(
        (file, i) =>
          file.unreadable || file.path !== chapters[i]?.path || !file.hash || file.hash !== chapters[i]?.hash
      ));
  const running = project.agentTasks.some(
    (run) =>
      ['running', 'queued'].includes(run.state) &&
      run.role === 'writer' &&
      run.scope.some((path) => visible.has(path))
  );

  useLayoutEffect(() => {
    if (!location) return;
    const field = previewText.current;
    if (!field || stale || running || location.index !== index || preview !== location.preview) {
      locate(undefined);
      return;
    }
    let active = true;
    const finish = (spot: ReturnType<typeof locateRecap>) => {
      if (!active || field !== previewText.current) return;
      locate(undefined);
      if (spot.start === undefined) {
        setStatus(spot.message);
        field.setSelectionRange(0, 0);
      } else {
        setStatus('');
        field.setSelectionRange(spot.start, spot.end);
      }
      field.focus();
    };
    const { sourceStart, quote } = location;
    if (sourceStart === undefined) {
      finish(locateRecap(field.value, quote, location.offset));
      return;
    }
    // A later chapter choice or a new preview cancels this lookup.
    const target = location.preview.chapters[index];
    void window.workbench
      .readFile(target.path, viewScope(project))
      .then((disk) => {
        if (!active) return;
        if (disk.hash !== target.hash || disk.path !== target.path)
          finish({ message: '正文已有变化，请刷新交稿预览。' });
        else finish(locateManuscriptQuote(field.value, disk.content, quote, sourceStart));
      })
      .catch((cause) => finish({ message: errorMessage(cause) }));
    return () => {
      active = false;
    };
  }, [index, location, preview, stale, running, scope]);

  async function save(target: 'file' | 'copy') {
    if (!preview || busy || stale || running) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const response = await window.workbench.exportSubmission({
        ...scope,
        token: preview.token,
        target,
        destination: target === 'file' ? destination.trim() || undefined : undefined,
      });
      if (response) setStatus(response);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={'复盘与交稿 · ' + currentWorkTitle(manifest)} onClose={onClose} locked={busy}>
      <div className="submission">
        <div className="submission-scope">
          <select
            aria-label="交稿范围"
            disabled={busy}
            value={selection}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">整部作品</option>
            {volumes.length > 1 && (
              <optgroup label="分卷">
                {volumes.map((name) => (
                  <option value={'v:' + name} key={name}>
                    {name === work.manuscriptRoot ? '未分卷' : compactName(name)}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="单章">
              {files.map((file) => (
                <option key={file.path} value={'c:' + file.path}>
                  {compactName(file.path)}
                </option>
              ))}
            </optgroup>
          </select>
          <span>
            {preview
              ? present.length + ' 章 · ' + total.toLocaleString() + ' 字'
              : error
              ? ''
              : '正在整理正文…'}
          </span>
          <button onClick={() => reload((value) => value + 1)} disabled={busy}>
            <RefreshCw size={14} />
            刷新预览
          </button>
        </div>
        {preview && (
          <>
            <div className="submission-summary">
              <button
                disabled={busy}
                onClick={() => {
                  onClose();
                  onReview();
                }}
              >
                {running ? (
                  '写作中，稍后再核对审阅记录'
                ) : stale ? (
                  '预览已过期，前往审改'
                ) : (
                  <>
                    最近一次精读完成且符合现稿 {inspected}/{present.length} 章 · {pending.length} 条意见待看
                    {!!earlier && <> · 另有 {earlier} 章可回看同版精读</>}
                    {!!inReview && <> · {inReview} 章正在精读，暂不计入已读</>}
                    {!!updates && <> · 另有 {updates} 章的设定或约定有更新</>}
                  </>
                )}
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  onClose();
                  onStory();
                }}
              >
                全作有 {threads.length} 条伏笔或承诺未收，{uncertain.length} 条资料需重核
              </button>
            </div>
            {!stale && !running && (
              <StageRecap
                key={preview.token}
                project={project}
                chapters={chapters}
                latest={latest}
                refresh={refresh}
                busy={busy}
                onLocate={(index, quote, sourceStart) => {
                  open(index);
                  locate({ index, quote, sourceStart, preview });
                }}
              />
            )}
            {threads.length > 0 && (
              <details>
                <summary>回看全作未结的线索</summary>
                <ul>
                  {threads.map((fact) => (
                    <li key={fact.id}>
                      {fact.subject} · {fact.statement}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {flagged.length > 0 && (
              <details>
                <summary>{flagged.length} 章值得再看 · 空章跳过，其余提醒保留原文</summary>
                <div className="submission-warnings">
                  {flagged.map(({ row, i }) => (
                    <button
                      key={row.path}
                      onClick={() => {
                        open(i);
                        const first = proofHints(row.text, 'submission')[0];
                        if (first) locate({ index: i, quote: first.quote, offset: first.start, preview });
                      }}
                    >
                      {compactName(row.path)} · {row.warnings.join('、')}
                    </button>
                  ))}
                </div>
              </details>
            )}
            {chapter && (
              <>
                <div className="submission-navigate">
                  <button disabled={index === 0} onClick={() => open(index - 1)}>
                    上一章
                  </button>
                  <select
                    value={index}
                    aria-label="查看交稿正文"
                    onChange={(e) => open(Number(e.target.value))}
                  >
                    {chapters.map((item, i) => (
                      <option key={item.path} value={i}>
                        {compactName(item.path)}
                        {item.warnings.length ? ' · 有提醒' : ''}
                      </option>
                    ))}
                  </select>
                  <button disabled={index === chapters.length - 1} onClick={() => open(index + 1)}>
                    下一章
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      onClose();
                      onOpen(chapter.path);
                    }}
                  >
                    去编辑
                  </button>
                </div>
                {chapter.warnings.length > 0 && (
                  <p className="submission-warning">{chapter.warnings.join(' · ')}</p>
                )}
                {!stale && !running && local.length > 0 && (
                  <details className="submission-local">
                    <summary>定位本章的 {local.length} 处提醒</summary>
                    <LocalReminders
                      hints={local}
                      preview
                      locate={(hint) => locate({ index, quote: hint.quote, offset: hint.start, preview })}
                    />
                  </details>
                )}
                <textarea
                  ref={previewText}
                  key={chapter.path}
                  aria-label={'交稿预览 ' + fileTitle(chapter.path)}
                  readOnly
                  value={chapter.text}
                  placeholder="空章已跳过"
                />
              </>
            )}
            <p>
              按目录合并章题和正文，章间空一行。去掉隐藏注释和常见排版标记。请核对预览，另存到作品目录外。
            </p>
          </>
        )}
        <details
          onToggle={(e) => {
            if (!e.currentTarget.open) setDestination('');
            else e.currentTarget.scrollIntoView?.({ block: 'nearest' });
          }}
        >
          <summary>指定新文件位置（可选）</summary>
          <label className="local-path">
            <input
              aria-label="交稿文件位置"
              value={destination}
              disabled={busy}
              placeholder="填写包含 .txt 文件名的完整位置"
              onChange={(e) => {
                setDestination(e.target.value);
                setStatus('');
                setError('');
              }}
            />
          </label>
          <small>留空时使用系统窗口。已有文件不会被替换。</small>
        </details>
        <div className="submission-receipt">
          {stale && <p role="alert">章节或内容有变化，请刷新预览。</p>}
          {running && <p role="status">助手正在修改所选稿件，结束后请刷新。</p>}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div role="status" aria-live="polite" aria-atomic="true">
            {busy ? '正在整理交稿正文…' : status}
          </div>
          <div className="modal-actions">
            <button disabled={busy} onClick={onClose}>
              关闭
            </button>
            <button disabled={busy || stale || !present.length || running} onClick={() => void save('copy')}>
              <Clipboard size={15} />
              复制正文
            </button>
            <button
              className="primary"
              disabled={busy || stale || !present.length || running}
              onClick={() => void save('file')}
            >
              <Download size={15} />
              {destination.trim() ? '保存到指定位置' : '另存为 TXT'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
