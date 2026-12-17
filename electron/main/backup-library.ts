import path from 'node:path';
import { dialog } from 'electron';
import { requireEditableFile } from '../../src/shared/work-scope.js';
import type { BackupRef } from '../../src/shared/types.js';
import type { RecoveryStore } from './recovery.js';
import type { ProjectService } from './project.js';
import { snapshotLocation } from './relocation.js';
import { saveNewCopy } from './export-file.js';

/** A missing or unreadable chapter cannot be used as the baseline for
 * an in-place restore. The author can still read a verified local snapshot. */
export async function readBackup(project: ProjectService, store: RecoveryStore, ref: BackupRef) {
  const { activeManifest: manifest, localCopyId, eventStore } = project;
  if (!ref?.id || !ref.path || !ref.contentHash) throw new Error('请选择要读取的本机备份。');
  requireEditableFile(manifest, ref.path);
  const [{ entry, content }, events] = await Promise.all([
    store.restore(manifest.projectId, ref.id, localCopyId),
    eventStore.view(),
  ]);
  const location = snapshotLocation(events, manifest, entry);
  if (
    project.localCopyId !== localCopyId ||
    project.activeManifest.activeWorkId !== manifest.activeWorkId ||
    project.eventStore !== eventStore ||
    entry.contentHash !== ref.contentHash ||
    !entry.localCopyId !== !!ref.legacy ||
    location.path !== ref.path ||
    !!location.detached !== !!ref.detached
  )
    throw new Error('备份或文件位置有变化，请重新打开本机备份。');
  return content;
}

export async function exportBackup(project: ProjectService, store: RecoveryStore, ref: BackupRef) {
  await readBackup(project, store, ref);
  const stem = path.basename(ref.path, path.extname(ref.path));
  const { filePath, canceled } = await dialog.showSaveDialog({
    title: '另存本机备份',
    defaultPath: stem + ' 备份.txt',
    filters: [{ name: '原样文本', extensions: ['txt', 'md', 'markdown'] }],
  });
  if (canceled || !filePath) return null;
  if (!path.isAbsolute(filePath) || !/\.(?:txt|md|markdown)$/i.test(filePath))
    throw new Error('请选择新的 TXT 或 Markdown 文件。');
  const text = await readBackup(project, store, ref);
  await saveNewCopy(filePath, project.activeRoot, text, () => project.verifyDirectory(true));
  return filePath;
}
