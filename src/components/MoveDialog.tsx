import { useState } from 'react';
import { Modal } from './Modal';
import { Select } from './Select';
import type { ProjectState, ProjectFile } from '../shared/types';
import { locationGroup, validRelativeFile } from '../shared/work-scope';
import { errorMessage } from '../lib/format';

export function MoveDialog({
  project,
  file,
  onClose,
  onMove,
}: {
  project: ProjectState;
  file: ProjectFile;
  onClose: () => void;
  onMove: (path: string) => Promise<void>;
}) {
  const root = locationGroup(project.manifest, file.path)!;
  const extension = file.name.slice(-file.extension.length);
  const [name, setName] = useState(file.name.slice(0, -extension.length));
  const folderOf = (path: string) => path.split('/').slice(0, -1).join('/');
  const [folder, setFolder] = useState(folderOf(file.path));
  const [sub, setSub] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const folders = new Set([root, folderOf(file.path)]);
  for (const entry of project.files) {
    if (locationGroup(project.manifest, entry.path) !== root) continue;
    const parts = folderOf(entry.path).split('/');
    for (let i = root.split('/').length + 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }
  const chapter = file.category === 'manuscript';
  const title = chapter ? '章节' : '资料';
  const label = (path: string) =>
    path === root
      ? chapter
        ? '未分卷'
        : '不分组'
      : path
          .slice(root.length + 1)
          .split('/')
          .join(' / ');
  const base = name.trim().replace(/\.(?:md|markdown|txt)$/i, '');
  const target = [folder, sub.trim(), base + extension].filter(Boolean).join('/');
  const invalid =
    !base.trim() ||
    base.includes('/') ||
    !validRelativeFile(target) ||
    locationGroup(project.manifest, target) !== root;
  const exists = target !== file.path && project.files.some((f) => f.path === target);
  const confirm = async () => {
    if (invalid || exists || busy || target === file.path) return;
    setBusy(true);
    setError('');
    try {
      await onMove(target);
    } catch (e) {
      setBusy(false);
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={'移动或重命名' + title} onClose={onClose} locked={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <label>
          {title}名称
          <input
            autoFocus
            value={name}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              setName(e.target.value);
              setError('');
            }}
          />
        </label>
        <label>
          {chapter ? '所在分卷' : '所在分组'}
          <Select
            aria-label={chapter ? '所在分卷' : '所在分组'}
            value={folder}
            onChange={(e) => {
              setFolder(e.target.value);
              setError('');
            }}
          >
            {[...folders].map((path) => (
              <option key={path} value={path}>
                {label(path)}
              </option>
            ))}
          </Select>
        </label>
        <label>
          {chapter ? '新建分卷' : '新建子分组'}（选填）
          <input
            value={sub}
            onChange={(e) => {
              setSub(e.target.value);
              setError('');
            }}
            placeholder={chapter ? '例如 第一卷' : '输入分组名'}
          />
        </label>
        <p className="modal-lead">
          只改目录中的名称和位置，保留文内标题、意见和历史。
          {chapter ? '调整章节顺序后，请重新核对跨章审阅。' : ''}
        </p>
        {(error || invalid || exists) && (
          <p role="alert" className="form-error">
            {error || (exists ? '已有同名文件，请换个名称。' : '请检查名称和位置。')}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || invalid || exists || target === file.path}
          >
            {busy ? '正在保存…' : folderOf(target) === folderOf(file.path) ? '确认改名' : '确认移动'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
