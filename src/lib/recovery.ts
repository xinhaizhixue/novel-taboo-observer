import { isDraftReason } from '../shared/backup.js';
import type { AgentTaskRecord, BackupEntry, BackupRef, ProjectFile, FileReadResult } from '../shared/types';
import type { BufferState } from './document-session';
import { visibleQuote } from '../shared/manuscript';

const labels: Record<string, string> = {
  'periodic-dirty-buffer': '编辑时自动备份',
  'save-failed': '保存失败时的编辑稿',
  'window-blur': '离开窗口前',
  'renderer-reload': '写作界面中断时',
  'session-end': '结束写作时',
  'late-editor-input': '换稿时的输入',
  'before-external-conflict': '外部修改冲突前',
  'before-agent-conflict': '写稿冲突前',
  'before-conflict-resolution': '合并前的编辑稿',
  'before-conflict-external': '合并前的外部稿',
  'unreadable-disk': '外部文件不可读时的编辑稿',
  'before-manuscript-edit': '跨章替换前',
  'before-manuscript-undo': '撤销跨章替换前',
  'before-move': '移动或改名前',
  'before-writer': '助手动笔前',
  'after-writer': '助手交稿后',
  'revision-candidate': '独立比较前的试改',
  'writer-opening': '分次写作的前段（未交稿）',
  'before-round-restore': '撤回本轮改动前',
  'before-history-restore': '恢复旧稿前',
  'merge-interrupted': '上次未完成的合并',
};
export function recoveryLabel(entry: Pick<BackupEntry, 'reason'>) {
  return typeof entry.reason === 'string' && Object.hasOwn(labels, entry.reason)
    ? labels[entry.reason]
    : '本地备份';
}

type DiskStamp = Pick<FileReadResult, 'hash' | 'modifiedAt'>;

function newer(file: DiskStamp, entry: BackupEntry) {
  return (
    !entry.legacy &&
    !entry.detached &&
    isDraftReason(entry.reason) &&
    file.hash !== entry.contentHash &&
    Date.parse(entry.createdAt) > Date.parse(file.modifiedAt)
  );
}

export function hasNewerRecovery(file: DiskStamp, entries: BackupEntry[]) {
  return entries.some((entry) => newer(file, entry));
}

export function backupRef({ path, id, contentHash, legacy, detached }: BackupRef): BackupRef {
  return {
    path,
    id,
    contentHash,
    ...(legacy ? { legacy: true } : {}),
    ...(detached ? { detached: true } : {}),
  };
}

export function matchingBackup(first: BackupRef, second: BackupRef) {
  return (
    first.path === second.path &&
    first.id === second.id &&
    first.contentHash === second.contentHash &&
    !!first.legacy === !!second.legacy &&
    !!first.detached === !!second.detached
  );
}

export interface TrialRef {
  runId?: string;
  path: string;
  candidateHash: string;
  originalHash: string;
}

export type DraftRef = TrialRef | { path: string; openingHash: string };

export function matchesDraft(entry: BackupEntry, ref: DraftRef) {
  if ('candidateHash' in ref) return matchesTrial(entry, ref);
  return entry.reason === 'writer-opening' && !entry.legacy && !entry.detached &&
    entry.path === ref.path && !!ref.openingHash && entry.contentHash === ref.openingHash;
}

export function matchesTrial(entry: BackupEntry, ref: Pick<TrialRef, 'path' | 'candidateHash'>) {
  return entry.reason === 'revision-candidate' && !entry.legacy && !entry.detached &&
    entry.path === ref.path && !!ref.candidateHash && entry.contentHash === ref.candidateHash;
}

export type TrialReading = NonNullable<AgentTaskRecord['revisionVerdict']> | 'stale' | undefined;

/** Resolve in the active book only. A single backup can be the result of
 * several runs. A task link names the run; the general history may not guess. */
export function trialReading(
  records: AgentTaskRecord[], entry: BackupEntry, buffer: BufferState, candidate: string, link?: TrialRef
): TrialReading {
  if (!entry.path.startsWith('manuscript/') || entry.path !== buffer.path ||
      !matchesTrial(entry, { path: buffer.path, candidateHash: entry.contentHash })) return;
  const source = link && matchesTrial(entry, link) ? link : undefined;
  const eligible = records.filter(r =>
    r.workId === buffer.workId && r.role === 'writer' && r.state === 'kept' &&
    !r.retiredScope && !r.removedFiles?.length && r.writePaths?.length === 1 && r.writePaths[0] === entry.path &&
    r.revisionVerdict?.stored && !r.revisionVerdict.adopt && r.revisionVerdict.candidateHash === entry.contentHash &&
    r.startHashes[entry.path] === r.revisionVerdict.originalHash &&
    (!source || ((!source.runId || source.runId === r.id) && source.originalHash === r.revisionVerdict.originalHash))
  );
  const original = source?.originalHash ?? (eligible.length === 1 ? eligible[0].revisionVerdict?.originalHash : undefined);
  if (!original) return;
  if (original !== buffer.diskHash || buffer.state !== 'saved' || buffer.composing || buffer.unverifiedBase ||
      buffer.savedContent !== buffer.content) return 'stale';
  if (eligible.length !== 1) return;
  const row = eligible[0].revisionVerdict!;
  const left = row.contender === 'left';
  if (visibleQuote(buffer.content, left ? row.rightQuote : row.leftQuote) &&
      visibleQuote(candidate, left ? row.leftQuote : row.rightQuote)) return row;
}

/** One actionable notice per readable chapter or story file, ignoring generated
 * checkpoints. Orphaned files and older unscoped copies stay available by request. */
export function draftReminders(files: ProjectFile[], entries: BackupEntry[], skip?: string) {
  const current = new Map(files.map((file) => [file.path, file]));
  const suggestions = new Map<string, BackupEntry>();
  for (const entry of entries) {
    if (skip === entry.path) continue;
    const file = current.get(entry.path);
    if (!file?.hash || file.unreadable || !newer({ hash: file.hash, modifiedAt: file.modifiedAt }, entry))
      continue;
    const saved = suggestions.get(entry.path);
    if (!saved || Date.parse(saved.createdAt) < Date.parse(entry.createdAt)) suggestions.set(entry.path, entry);
  }
  return [...suggestions.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Closing the window also blurs it. Keep the two independent recovery IDs
 * addressable, but show the author one version for that exact exit draft.
 * Input is newest first and already scoped to this local copy. */
export function recoveryList(entries: readonly BackupEntry[]) {
  const nextByPath = new Map<string, BackupEntry>();
  const paired = new Map<string, string>();
  const rows = entries.filter((row) => {
    const next = nextByPath.get(row.path);
    nextByPath.set(row.path, row);
    if (
      !next ||
      next.reason !== 'session-end' ||
      row.reason !== 'window-blur' ||
      next.legacy ||
      row.legacy ||
      next.detached ||
      row.detached ||
      !row.contentHash ||
      next.contentHash !== row.contentHash ||
      next.size !== row.size
    )
      return true;
    const elapsed = Date.parse(next.createdAt) - Date.parse(row.createdAt);
    if (!(elapsed >= 0 && elapsed <= 1000)) return true;
    paired.set(row.id, next.id);
    return false;
  });
  return { rows, paired };
}
