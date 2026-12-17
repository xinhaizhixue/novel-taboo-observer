import { useNavigationNames } from '../lib/file-names';
import { useState, useRef, useMemo, useEffect } from 'react';
import { viewScope } from '../shared/work-scope';
import { currentWorkTitle } from '../shared/creative-actions';
import { errorMessage } from '../lib/format';
import { ReplacementReview } from './ReplacementReview';
import { Select } from './Select';
import {
  replacementIssue,
  type ReplacementReceipt,
  type ReplacementPreview,
  type ReplacementDecision,
  type ReplacementResult,
  type ReplaceRange,
} from '../shared/manuscript-replace';
import type { ProjectState } from '../shared/types';
import './replacement.css';

type Props = {
  project: ProjectState;
  initial: string;
  dirty: boolean;
  onSave(): Promise<boolean>;
  onLock(value: boolean): void;
  onChanged(): Promise<void>;
  onClose(): void;
};
function ChapterList({ paths }: { paths: string[] }) {
  const { chapterLabel } = useNavigationNames();
  return (
    <ul className="replace-files" aria-label="涉及章节" tabIndex={0}>
      {paths.map((name) => (
        <li key={name}>{chapterLabel(name)}</li>
      ))}
    </ul>
  );
}
function Previous({ last, open }: { last: ReplacementReceipt; open: () => void }) {
  return (
    <div className="replace-previous">
      <div>
        <b>上次替换</b> · {last.paths.length} 章 · {last.count} 处
        <p>
          {last.find} → {last.replacement}
        </p>
        {last.unavailable && <p className="replace-note">{last.unavailable}</p>}
      </div>
      {!last.unavailable && (
        <button className="text-action" onClick={open}>
          查看撤销范围
        </button>
      )}
    </div>
  );
}

export function ReplacementForm({ project, initial, dirty, onSave, onChanged, onLock, onClose }: Props) {
  const { chapterLabel } = useNavigationNames();
  const [rule, setRule] = useState<ReplaceRange>({ find: initial, replacement: '' });
  const [range, setRange] = useState(false);
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<ReplacementPreview>();
  const [undo, setUndo] = useState(false);
  const [result, setResult] = useState<ReplacementResult & { restored: boolean }>();
  const [last, setLast] = useState<ReplacementReceipt | null>(null);
  const [error, setError] = useState('');
  const [historyWarning, warn] = useState('');
  const working = useRef(false);
  const composing = useRef(false);
  const live = useRef(true);
  const historyRequest = useRef(0);
  const scope = useMemo(
    () => viewScope(project),
    [project.root, project.localCopyId, project.manifest.activeWorkId, project.manifest.projectId]
  );
  const chapters = useMemo(
    () =>
      project.files
        .filter((f) => f.category === 'manuscript')
        .map((f) => ({ value: f.path, label: chapterLabel(f.path) })),
    [project.files, chapterLabel]
  );
  const checkHistory = () => {
    const id = ++historyRequest.current;
    void window.workbench
      .lastReplacement(scope)
      .then((receipt) => {
        if (live.current && id === historyRequest.current) {
          setLast(receipt);
          warn('');
        }
      })
      .catch(() => {
        if (live.current && id === historyRequest.current)
          warn('暂时无法读取上次替换记录，可到「版本」查看本机备份。');
      });
  };
  useEffect(() => {
    live.current = true;
    checkHistory();
    return () => {
      live.current = false;
      historyRequest.current++;
    };
  }, [scope]);
  const edit = (change: Partial<ReplaceRange>) => {
    setError('');
    setRule({ ...rule, ...change });
  };
  const showUndo = () => {
    setError('');
    setUndo(true);
  };
  const back = () => {
    setPreview(undefined);
    setResult(undefined);
    setError('');
    setUndo(false);
  };
  const run = async (decision?: ReplacementDecision) => {
    if (working.current) return;
    if (!decision) {
      const issue = replacementIssue(rule);
      if (issue) {
        setError(issue);
        return;
      }
    }
    working.current = true;
    setPending(true);
    setError('');
    if (decision) {
      historyRequest.current++;
      onLock(true);
    }
    try {
      if (!decision) {
        if (!(await onSave())) throw new Error('还有未保存或冲突的文字。请先回到正文处理，再预览。');
        if (!live.current) return;
        const next = await window.workbench.previewReplacement(rule, scope);
        if (live.current) setPreview(next);
      } else {
        if (dirty) throw new Error('还有未保存的文字，请先回到正文核对。');
        const updated = await window.workbench.applyReplacement(decision, scope);
        if (!live.current) return;
        setResult({ ...updated, restored: decision.action === 'undo' });
        setLast(updated.undo ?? null);
        setPreview(undefined);
        setUndo(false);
        warn('');
      }
    } catch (error) {
      if (live.current) {
        setError(errorMessage(error));
        setPreview(undefined);
        setUndo(false);
        setResult(undefined);
        if (decision) checkHistory();
      }
    } finally {
      if (decision) {
        try {
          await onChanged();
        } catch {
          if (live.current) warn('未能刷新书稿，请先查看当前稿再继续。');
        }
        onLock(false);
      }
      working.current = false;
      if (live.current) setPending(false);
    }
  };
  return (
    <div className="replace-book" aria-busy={pending}>
      <div className="replace-title">
        {currentWorkTitle(project.manifest)} · {chapters.length} 章
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {historyWarning && (
        <p role="status" className="replace-note">
          {historyWarning}
        </p>
      )}
      {undo && last ? (
        <>
          <h4>
            撤销 {last.paths.length} 章的 {last.count} 处替换
          </h4>
          <div className="replace-proposal">
            <del>{last.replacement}</del> → <ins>{last.find}</ins>
          </div>
          <p className="replace-note">
            {new Date(last.createdAt).toLocaleString('zh-CN', { hour12: false })}{' '}
            的替换。将核对整批章节，只要有一章又改过，就不会覆盖任何一章。
          </p>
          <ChapterList paths={last.paths} />
          <div className="modal-actions">
            <button disabled={pending} onClick={back}>
              返回
            </button>
            <button
              disabled={pending || dirty}
              className="primary"
              onClick={() => void run({ action: 'undo', id: last.id })}
            >
              {pending ? '正在核对并恢复…' : '确认整批撤销'}
            </button>
          </div>
          {dirty && (
            <p role="alert" className="form-error">
              请先保存编辑器里的文字，再核对能否撤销。
            </p>
          )}
        </>
      ) : result ? (
        <>
          <h4 role="status">
            {result.restored ? '已整批撤销' : '已替换'} · {result.paths.length} 章 · {result.count} 处
          </h4>
          <p className="replace-note">正文已保存。可到「版本」逐章找回备份，到「审改」核对当前稿的阅读记录。</p>
          {result.warning && (
            <p role="alert" className="warning-copy">
              {result.warning}
            </p>
          )}
          <ChapterList paths={result.paths} />
          <div className="modal-actions">
            {last && (
              <button disabled={pending} onClick={showUndo}>
                撤销本次替换
              </button>
            )}
            <button disabled={pending} onClick={back}>
              继续查找
            </button>
            <button disabled={pending} className="primary" onClick={onClose}>
              完成
            </button>
          </div>
        </>
      ) : preview ? (
        <ReplacementReview
          preview={preview}
          pending={pending}
          onBack={back}
          onApply={(chosen) => void run({ action: 'apply', id: preview.id, chosen })}
        />
      ) : (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!composing.current) void run();
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
          >
            <p className="replace-note">
              逐字查找本部正文，含章内标题。区分大小写和全半角，不改隐藏批注、资料和文件名。
            </p>
            <div className="replace-fields">
              <label>
                查找
                <input
                  value={rule.find}
                  aria-label="跨章查找"
                  autoFocus={!initial}
                  disabled={pending}
                  onChange={(event) => edit({ find: event.target.value })}
                />
              </label>
              <label>
                替换为
                <input
                  value={rule.replacement}
                  aria-label="跨章替换为"
                  autoFocus={!!initial}
                  disabled={pending}
                  onChange={(event) => edit({ replacement: event.target.value })}
                />
              </label>
            </div>
            <label className="replace-range">
              <input
                type="checkbox"
                checked={range}
                disabled={pending}
                onChange={(event) => {
                  setRange(event.target.checked);
                  edit({ from: undefined, to: undefined });
                }}
              />
              指定起止章节
            </label>
            {range && (
              <div className="replace-fields">
                <div>
                  从
                  <Select
                    collection="章节"
                    aria-label="替换起始章节"
                    entries={chapters}
                    disabled={pending}
                    value={rule.from ?? chapters[0]?.value}
                    onChange={(e) => edit({ from: e.target.value })}
                  />
                </div>
                <div>
                  到
                  <Select
                    collection="章节"
                    aria-label="替换结束章节"
                    entries={chapters}
                    disabled={pending}
                    value={rule.to ?? chapters.at(-1)?.value}
                    onChange={(e) => edit({ to: e.target.value })}
                  />
                </div>
              </div>
            )}
            <div className="modal-actions">
              <button type="button" onClick={onClose}>
                取消
              </button>
              <button
                className="primary"
                type="submit"
                disabled={pending || !chapters.length || !rule.find || !rule.replacement}
              >
                {pending ? '正在查找…' : dirty ? '保存当前稿并预览' : '预览替换'}
              </button>
            </div>
          </form>
          {last && !pending && <Previous last={last} open={showUndo} />}
        </>
      )}
    </div>
  );
}
