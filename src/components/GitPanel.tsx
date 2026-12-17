import { BackupLibrary, type OpenHistory } from './BackupLibrary';
import { viewScope } from '../shared/work-scope';
import { useEffect, useState, useMemo } from 'react';
import { Check, ChevronRight, GitBranch, LoaderCircle, RefreshCw } from 'lucide-react';
import type { GitFileStatus, GitFileVersions, ProjectState } from '../shared/types';
import { versionLabels } from '../lib/version-labels';
import { errorMessage } from '../lib/format';
import { compareNaturalPath } from '../shared/natural-sort';
import { VersionDiff } from './VersionDiff';
import { Modal } from './Modal';

function changeLabel(file: GitFileStatus) {
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(file.index + file.workingTree)) return '冲突';
  if (file.index === '?' || file.index === 'A') return '新增';
  if (file.workingTree === 'D' || file.index === 'D') return '删除';
  return '修改';
}

const origins: Record<GitFileStatus['origin'], string> = {
  author: '自己编辑',
  agent: 'AI 修改',
  external: '外部修改',
  'pre-existing': '打开前已有',
  unknown: '',
};

function FileGroup({
  title,
  files,
  selected,
  onSelect,
  collapsed = false,
  included,
  labels,
}: {
  title: string;
  files: GitFileStatus[];
  selected: string;
  onSelect(path: string): void;
  collapsed?: boolean;
  labels: Map<string, string>;
  included: Map<string, string>;
}) {
  const [open, setOpen] = useState(!collapsed);
  if (!files.length) return null;
  return (
    <div className="git-group">
      <button className="git-group-title" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight className={open ? 'rotate' : ''} size={14} />
        {title}
        <span>{files.length}</span>
      </button>
      {open &&
        [...files]
          .sort((a, b) => compareNaturalPath(a.path, b.path))
          .map((file) => (
            <button
              aria-current={selected === file.path ? 'true' : undefined}
              className={selected === file.path ? 'active' : ''}
              key={file.path}
              title={file.path}
              onClick={() => onSelect(file.path)}
            >
              {included.has(file.path) && <Check size={14} aria-label="已选" />}
              <span className="change-code">{changeLabel(file)}</span>
              <span>{labels.get(file.path)}</span>
              <small>{origins[file.origin]}</small>
            </button>
          ))}
    </div>
  );
}

export function GitPanel({
  project,
  onRefresh,
  onHistory,
}: {
  project: ProjectState;
  onRefresh(): Promise<void>;
  onHistory?: OpenHistory;
}) {
  const [backups, showBackups] = useState(false);
  const files = project.git.files;
  const labels = useMemo(
    () =>
      versionLabels(
        files.map((f) => f.path),
        project.manifest.works
      ),
    [files, project.manifest.works]
  );
  const [selection, setSelected] = useState('');
  const selected =
    files.find((file) => file.path === selection) ??
    files.find((file) => file.category === 'manuscript') ??
    files[0];
  const [snapshot, setSnapshot] = useState<GitFileVersions>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState('');
  const [included, setIncluded] = useState(new Map<string, string>());
  const [nonce, setNonce] = useState(0);
  const localOnly = project.manifest.gitPolicy === 'local-only';
  const current = snapshot?.path === selected?.path ? snapshot : undefined;
  const stamp = project.files.find((file) => file.path === selected?.path)?.modifiedAt;
  const stale = !!(current && included.has(current.path) && included.get(current.path) !== current.token);
  useEffect(() => {
    if (!selected) {
      setSnapshot(undefined);
      return;
    }
    let cancelled = false;
    setSnapshot(undefined);
    setLoading(true);
    setError('');
    void window.workbench
      .gitFileVersions(selected.path, viewScope(project))
      .then((value) => {
        if (!cancelled) setSnapshot(value);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.root, selected?.path, selected?.index, selected?.workingTree, stamp, nonce]);

  const toggle = (file: string, token?: string) => {
    const updated = new Map(included);
    if (token && updated.get(file) !== token) updated.set(file, token);
    else updated.delete(file);
    setIncluded(updated);
  };

  const commit = async () => {
    if (busy || !message.trim() || !included.size || localOnly || stale) return;
    setBusy(true);
    try {
      const result = await window.workbench.gitCommit(
        {
          message: message.trim(),
          paths: [...included.keys()],
          previews: Object.fromEntries(included),
          explicitAuthorization: true,
        },
        viewScope(project)
      );
      setReceipt(result.warning || '已在本机保留版本 · ' + result.hash.slice(0, 8));
      setMessage('');
      setIncluded(new Map());
      await onRefresh();
    } catch (err) {
      setReceipt(errorMessage(err));
      setIncluded(new Map());
      setNonce((n) => n + 1);
    } finally {
      setBusy(false);
      setReview(false);
    }
  };
  const common = { labels, selected: selected?.path || '', onSelect: setSelected, included };
  return (
    <div className="git-page">
      <aside>
        <header>
          <GitBranch size={18} />
          <div>
            <b>保留这一稿</b>
            <span>
              {project.git.branch} · {files.length} 项改动
            </span>
          </div>
          <button className="backup-access" type="button" onClick={() => showBackups(true)}>
            找回本机备份
          </button>
        </header>
        {backups && (
          <BackupLibrary project={project} onHistory={onHistory} onClose={() => showBackups(false)} />
        )}
        {localOnly && (
          <p className="git-policy-note">已关闭版本提交。你的稿件仍会保存在本机，随时可在设置中更改。</p>
        )}
        <div className="git-files">
          <FileGroup {...common} title="正文" files={files.filter((file) => file.category === 'manuscript')} />
          <FileGroup
            {...common}
            title="故事资料"
            files={files.filter((file) => !['manuscript', 'system', 'other'].includes(file.category))}
          />
          <FileGroup
            {...common}
            title="其他文件"
            files={files.filter((file) => file.category === 'other')}
            collapsed
          />
          <FileGroup
            {...common}
            title="系统记录"
            files={files.filter((file) => file.category === 'system')}
            collapsed
          />
        </div>
        <footer>
          <button
            className="commit-button"
            disabled={!included.size || localOnly || stale || busy}
            onClick={() => setReview(true)}
          >
            <GitBranch size={16} />
            {localOnly ? '仅本地，不提交' : '保留选中版本（' + included.size + '）'}
          </button>
          <p className="git-policy-note" role="status">
            {receipt || '先查看修改，再将需要保留的文件逐个加入。只在本机创建版本，不会上传。'}
          </p>
        </footer>
      </aside>
      <section className="diff-view">
        {selected ? (
          <>
            <div className="diff-title">
              <div>
                <b title={selected.path}>{labels.get(selected.path)}</b>
                <span>{changeLabel(selected)} · 对比上次保留的版本</span>
              </div>
              <button
                type="button"
                title="重新预览"
                aria-label="重新预览"
                onClick={() => setNonce((n) => n + 1)}
              >
                <RefreshCw size={14} />
              </button>
              {!localOnly && (
                <button
                  type="button"
                  disabled={!current?.token || current.binary || loading || !!error}
                  onClick={() => current && toggle(current.path, current.token)}
                >
                  {stale ? '已变化，重新加入' : included.has(selected.path) ? '移出本次版本' : '加入本次版本'}
                </button>
              )}
            </div>
            {loading ? (
              <div className="diff-empty">
                <LoaderCircle className="spin" />
                正在比较两稿…
              </div>
            ) : error ? (
              <div className="diff-empty error">{error}</div>
            ) : (
              current && <VersionDiff versions={current} />
            )}
          </>
        ) : (
          <div className="empty-editor">
            <GitBranch size={30} />
            <h2>没有待保留的改动</h2>
            <p>下次保存正文后，可以在这里比较两稿。</p>
          </div>
        )}
      </section>
      {review && (
        <Modal title="在本机创建版本" locked={busy} onClose={() => setReview(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void commit();
            }}
          >
            <p>只提交下面看过的文件。预览后再次变化的稿件会停下来请你重新确认。</p>
            <div className="commit-files">
              {[...included.keys()].map((file) => (
                <label key={file}>
                  <input type="checkbox" checked disabled={busy} onChange={() => toggle(file)} />
                  <span>
                    <b>{labels.get(file) || file}</b>
                    <small>{file}</small>
                  </span>
                </label>
              ))}
            </div>
            <label>
              这次改了什么
              <input
                autoFocus
                required
                value={message}
                disabled={busy}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="留一句方便将来查找的说明"
              />
            </label>
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={() => setReview(false)}>
                返回比较
              </button>
              <button
                className="primary"
                type="submit"
                disabled={!included.size || busy || !message.trim() || stale}
              >
                {busy ? '正在保留…' : '确认提交到本机'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
