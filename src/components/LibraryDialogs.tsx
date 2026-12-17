import { activeWork, viewScope } from '../shared/work-scope';
import { LibraryBin } from './LibraryBin';
import { RecentWorks } from './RecentWorks';
import { useEffect, useState } from 'react';
import { Archive, CircleAlert, Copy, FolderOpen, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { contentObjectLabel } from '../lib/content-labels';
import { errorMessage } from '../lib/format';
import type { ProjectState, RepositoryInfo, TrashSummary, TrashImpact, TrashKind } from '../shared/types';
import { Modal } from './Modal';
import { StartBook, type StartMode, type CreateBook } from './Welcome';

export function ProjectHubModal({
  mode,
  project,
  onMode,
  onCreate,
  onOpen,
  onReveal,
  onRestore,
  onTrashRepository,
  onClose,
}: {
  mode: 'home' | StartMode;
  project: ProjectState;
  onMode(mode: 'home' | StartMode): void;
  onCreate: CreateBook;
  onOpen(root?: string): void;
  onReveal(): void;
  onRestore(entry: TrashSummary): Promise<void>;
  onTrashRepository(): void;
  onClose(): void;
}) {
  const [repository, setRepository] = useState<RepositoryInfo>();
  const [inspect, setInspect] = useState(false);
  const [versionError, setVersionError] = useState('');
  useEffect(() => {
    if (!inspect || mode !== 'home') return;
    let current = true;
    setVersionError('');
    setRepository(undefined);
    void window.workbench
      .repositoryInfo(viewScope(project))
      .then((value) => {
        if (current) setRepository(value);
      })
      .catch((cause) => {
        if (current) setVersionError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [inspect, mode, project.root, project.localCopyId, project.manifest.activeWorkId]);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState('');
  const [failure, setFailure] = useState('');
  async function restore(entry: TrashSummary) {
    if (busy) return;
    setBusy(entry.id);
    setFailure('');
    try {
      await onRestore(entry);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy('');
    }
  }
  if (mode !== 'home') return <StartBook mode={mode} onClose={() => onMode('home')} onCreate={onCreate} />;
  return (
    <Modal title="打开作品库" locked={!!busy} onClose={onClose}>
      <div className="repository-card">
        <div>
          <span>
            {project.manifest.kind === 'series' ? '当前系列 · ' + project.manifest.title : '当前作品'}
          </span>
          <h4>
            {project.manifest.kind === 'series' ? activeWork(project.manifest).title : project.manifest.title}
          </h4>
        </div>
        <p className="library-location">{project.root}</p>
        <details onToggle={(event) => setInspect(event.currentTarget.open)}>
          <summary>
            版本详情 · {project.git.clean ? '无改动' : project.git.files.length + ' 项未存为版本'}
          </summary>
          {versionError ? (
            <p className="form-error" role="alert">
              暂时无法读取版本信息。{versionError}
            </p>
          ) : repository ? (
            <dl>
              <div>
                <dt>分支 / 版本</dt>
                <dd>
                  {repository.branch}
                  {repository.head ? ' · ' + repository.head : ''}
                </dd>
              </div>
              <div>
                <dt>远程地址</dt>
                <dd>{repository.remote || '未连接，仅保存在本机'}</dd>
              </div>
            </dl>
          ) : (
            <p role="status">正在读取版本信息…</p>
          )}
        </details>
        <div className="repository-actions">
          <button onClick={onReveal}>
            <FolderOpen size={14} />
            打开所在文件夹
          </button>
          <button
            onClick={async () => {
              try {
                await window.workbench.copyText(project.root);
              } catch (error) {
                setFailure(errorMessage(error));
                return;
              }
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            <Copy size={14} />
            {copied ? '已复制' : '复制路径'}
          </button>
        </div>
      </div>
      <div className="project-hub-actions">
        <button className="primary" onClick={() => onMode('create')}>
          <Plus size={15} />
          新建小说
        </button>
        <button onClick={() => onOpen()}>
          <Archive size={15} />
          打开其他作品
        </button>
        <button onClick={() => onMode('import')}>导入稿件</button>
      </div>
      <RecentWorks active={project.root} onOpen={onOpen} />
      {failure && (
        <p className="form-error" role="alert">
          {failure}
        </p>
      )}
      <LibraryBin key={JSON.stringify(viewScope(project))} project={project} busy={busy} onRestore={restore} />
      <section className="repository-danger">
        <div>
          <b>移走整个作品目录</b>
          <span>整个目录和版本历史将移入系统废纸篓，本地恢复点保留。</span>
        </div>
        <button onClick={onTrashRepository}>
          <Trash2 size={14} />
          移到废纸篓…
        </button>
      </section>
    </Modal>
  );
}

export function TrashDialog({
  project,
  target,
  onClose,
  onTrash,
  unsentCount,
}: {
  project: ProjectState;
  unsentCount?: number;
  target: { kind: TrashKind; path: string };
  onClose(): void;
  onTrash(confirmation: string, token?: string): Promise<void>;
}) {
  const [impact, setImpact] = useState<TrashImpact | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setImpact(null);
    setConfirmation('');
    setError('');
    void window.workbench
      .analyzeTrash(target, viewScope(project))
      .then((value) => {
        if (current) setImpact(value);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [target.kind, target.path, attempt, project.root, project.localCopyId, project.manifest.activeWorkId]);
  const objectLabel = impact ? contentObjectLabel(impact.kind, impact.category) : '内容';
  return (
    <Modal title={`移走${objectLabel}`} locked={submitting} onClose={onClose}>
      {!impact && !error && (
        <div className="modal-loading">
          <LoaderCircle className="spin" />
          正在核对范围和相关资料…
        </div>
      )}
      {impact && (
        <>
          <p className="warning-copy">
            {objectLabel}会移入工作台回收站，之后可以恢复。原位置有同名稿件时不会覆盖。
          </p>
          <div className="delete-impact">
            <div>
              <span>文件</span>
              <b>{impact.files.length}</b>
            </div>
            <div>
              <span>内容</span>
              <b>{impact.characters.toLocaleString()} 字</b>
            </div>
            <div>
              <span>相关事实</span>
              <b>{impact.linkedFacts}</b>
            </div>
            <div>
              <span>任务 / 评论</span>
              <b>
                {impact.linkedTasks} / {impact.linkedComments}
              </b>
            </div>
            <div>
              <span>助手记录</span>
              <b>{impact.linkedAgents}</b>
            </div>
          </div>
          {!!unsentCount && <p className="impact-warning">这里还有 {unsentCount} 份未发送的文字。移走文件会清除这些意图和补充，回收站只恢复文件。要保留文字，请先取消并在写作首页查看。</p>}
          {impact.warnings.map((warning) => (
            <p className="impact-warning" key={warning}>
              <CircleAlert size={14} />
              {warning}
            </p>
          ))}
          <details className="delete-file-list">
            <summary>查看将移走的 {impact.files.length} 个文件</summary>
            {impact.files.map((file) => (
              <code key={file}>{file}</code>
            ))}
          </details>
          <label>
            输入 <b>{impact.title}</b> 确认
            <input autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
          </label>
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}{' '}
          <button disabled={submitting} onClick={() => setAttempt((value) => value + 1)}>
            重新检查
          </button>
        </p>
      )}
      <div className="modal-actions">
        <button disabled={submitting} onClick={onClose}>
          取消
        </button>
        <button
          className="danger-confirm"
          disabled={!impact || confirmation !== impact.title || submitting}
          onClick={async () => {
            if (!impact) return;
            setSubmitting(true);
            setError('');
            try {
              await onTrash(confirmation, impact.token);
            } catch (cause) {
              setError(errorMessage(cause));
              setSubmitting(false);
            }
          }}
        >
          {submitting ? '正在移入回收站…' : '移入回收站'}
        </button>
      </div>
    </Modal>
  );
}

export function RepositoryTrashDialog({
  title,
  root,
  onClose,
  onConfirm,
}: {
  title: string;
  root: string;
  onClose(): void;
  onConfirm(confirmation: string): Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  return (
    <Modal title="移走整部作品" locked={submitting} onClose={onClose}>
      <p className="warning-copy">
        将把 <code>{root}</code> 整个目录移入系统废纸篓，包括正文、资料、版本历史和目录里的其他文件。
        本机恢复点和叙舟回收站会保留。要撤销，请在系统废纸篓中放回这个目录。
      </p>
      <label>
        输入作品名 <b>{title}</b> 确认
        <input autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button disabled={submitting} onClick={onClose}>
          取消
        </button>
        <button
          className="danger-confirm"
          disabled={confirmation !== title || submitting}
          onClick={async () => {
            setSubmitting(true);
            setError('');
            try {
              await onConfirm(confirmation);
            } catch (cause) {
              setError(errorMessage(cause));
              setSubmitting(false);
            }
          }}
        >
          {submitting ? '正在移动…' : '移到系统废纸篓'}
        </button>
      </div>
    </Modal>
  );
}
