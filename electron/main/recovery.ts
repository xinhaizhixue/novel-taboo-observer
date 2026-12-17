import { requireEditableText } from '../../src/shared/text-position.js';
import { isDraftReason } from '../../src/shared/backup.js';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { readdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { ReplaceRule } from '../../src/shared/manuscript-replace.js';
import type { AuthorReplacement, ProjectService } from './project.js';
import { snapshotLocator } from './relocation.js';
import { requireEditableFile } from '../../src/shared/work-scope.js';
import type { Settings } from '../../src/shared/types.js';
import {
  assertStorageId,
  SerialQueue,
  checkedPath,
  atomicWrite,
  ensureDir,
  hashText,
  now,
  readJson,
  uid,
  writeJson,
} from './utils.js';

const zip = promisify(gzip);
const unzip = promisify(gunzip);

export interface ReplacementScope {
  repositoryId: string;
  localCopyId: string;
  workId?: string;
}
interface Marker {
  job: string;
  workId?: string;
  members: number;
  chapterKey: string;
  positions: number[];
  afterHash: string;
  revision?: string;
  rule?: ReplaceRule;
  undone?: boolean;
}
interface RecoveryEntry {
  replacement?: Marker;
  localCopyId?: string;
  id: string;
  repositoryId: string;
  path: string;
  contentHash: string;
  createdAt: string;
  reason: string;
  size: number;
  sessionEnd: boolean;
}

// Protect the latest copies on both sides of an outside edit independently
// of later saves and of a merge the author typed. Compressed data is still
// shared by hash when one of those texts matches an earlier draft.
function copyKind(reason: string) {
  if (reason === 'merge-interrupted') return 'merge';
  if (reason === 'before-conflict-resolution') return 'mine';
  if (reason === 'before-conflict-external') return 'external';
  return 'edit';
}

function protectedSnapshots(entries: RecoveryEntry[]) {
  const latest = new Map<string, RecoveryEntry>();
  const ends = new Map<string, RecoveryEntry>();
  for (const item of entries) {
    const copy = item.localCopyId ?? 'legacy';
    const key = copy + '/' + copyKind(item.reason) + '/' + item.path;
    latest.set(key, item);
    // A later checkpoint for a different chapter must not make this
    // chapter's last unsaved exit copy disposable.
    if (item.sessionEnd) ends.set(key, item);
  }
  const keep = new Set([...latest.values(), ...ends.values()]);
  // Keep an entire active replacement, including while the next one is
  // being prepared. Later single-file backups do not break batch undo.
  const last = new Map<string, string>();
  for (const { localCopyId, replacement: m } of entries) {
    if (m?.job) last.set(JSON.stringify([localCopyId, m.workId, m.revision ? 'published' : 'prepared']), m.job);
  }
  const jobs = new Set(last.values());
  for (const item of entries)
    if (item.replacement && !item.replacement.undone && jobs.has(item.replacement.job)) keep.add(item);
  return keep;
}

function withinBudget(entries: RecoveryEntry[], keep: Set<RecoveryEntry>, limit: number) {
  let bytes = entries.reduce((n, item) => n + item.size, 0);
  const dropped = new Set<RecoveryEntry>();
  if (bytes > limit) {
    for (const entry of [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      if (bytes <= limit) break;
      if (!keep.has(entry)) {
        dropped.add(entry);
        bytes -= entry.size;
      }
    }
  }
  return dropped;
}

function repositoryRoot(base: string, repositoryId: string) {
  assertStorageId(repositoryId);
  return path.join(base, 'recovery', repositoryId);
}
function indexPath(base: string, repositoryId: string) {
  return path.join(repositoryRoot(base, repositoryId), 'index.json');
}

async function readEntries(base: string, repositoryId: string) {
  const index = indexPath(base, repositoryId);
  await checkedPath(base, index);
  const entries = await readJson<RecoveryEntry[]>(index, []);
  if (
    !Array.isArray(entries) ||
    new Set(entries.map((item) => item?.id)).size !== entries.length ||
    entries.some(
      (item) =>
        !item ||
        item.repositoryId !== repositoryId ||
        (item.localCopyId !== undefined &&
          (typeof item.localCopyId !== 'string' || !/^[a-f0-9]{64}$/.test(item.localCopyId))) ||
        typeof item.id !== 'string' ||
        !item.id ||
        typeof item.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(item.createdAt)) ||
        typeof item.path !== 'string' ||
        !Number.isFinite(item.size) ||
        item.size < 0 ||
        typeof item.contentHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(item.contentHash)
    )
  )
    throw new Error('本地版本目录无法识别。已保留备份，请检查恢复索引。');
  return entries;
}

async function readBlob(base: string, repositoryId: string, hash: string) {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('本轮版本编号无效。');
  const compressed = await readFile(
    await checkedPath(base, path.join(repositoryRoot(base, repositoryId), 'blobs', hash + '.gz'))
  ).catch(() => null);
  if (!compressed) throw new Error('此设备上找不到这一稿的本地快照。可以查看已保留的版本。');
  const content = (await unzip(compressed)).toString('utf8');
  if (hashText(content) !== hash) throw new Error('本地版本与记录不符。');
  return content;
}

/** The same project ID may exist in multiple local folders. A hash from an
 * imported task is not sufficient authority to read another copy's backup.
 * Legacy snapshots remain available through explicit history preview. */
export async function comparisonReader(base: string, project: ProjectService) {
  const { activeManifest: manifest, localCopyId: copy, eventStore: journal } = project;
  const check = () => {
    if (
      !copy ||
      copy !== project.localCopyId ||
      journal !== project.eventStore ||
      manifest.activeWorkId !== project.activeManifest.activeWorkId ||
      manifest.projectId !== project.activeManifest.projectId
    )
      throw new Error('作品已切换，请重新查看版本。');
  };
  check();
  const [entries, events] = await Promise.all([readEntries(base, manifest.projectId), journal.view()]);
  check();
  const locate = snapshotLocator(events, manifest);
  const byHash = new Map<string, RecoveryEntry[]>();
  for (const entry of entries) {
    if (entry.localCopyId !== copy) continue;
    const group = byHash.get(entry.contentHash) ?? [];
    group.push(entry);
    byHash.set(entry.contentHash, group);
  }
  return async (file: string, hash: string) => {
    check();
    requireEditableFile(manifest, file);
    if (
      !byHash.get(hash)?.some((entry) => {
        const location = locate(entry);
        return !location.detached && location.path === file;
      })
    )
      throw new Error('当前作品的这份稿件没有对应备份。可到本地历史核对早期备份。');
    const content = await readBlob(base, manifest.projectId, hash);
    check();
    return content;
  };
}

export class RecoveryStore {
  comparisonReader(project: ProjectService) {
    return comparisonReader(this.base, project);
  }

  constructor(private readonly base: string, private readonly settings: () => Promise<Settings>) {}

  private readonly writes = new SerialQueue();

  async create(
    repositoryId: string,
    filePath: string,
    content: string,
    reason: string,
    sessionEnd = false,
    localCopyId?: string
  ) {
    return this.writes.run(() =>
      this.createSnapshot(repositoryId, filePath, content, reason, sessionEnd, localCopyId)
    );
  }

  private async ensureBlob(root: string, contentHash: string, content: string) {
    const blob = await checkedPath(this.base, path.join(root, 'blobs', contentHash + '.gz'));
    await ensureDir(path.dirname(blob));
    // A previous crash may have left an empty or corrupt blob behind a valid index.
    const previous = await readFile(blob).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const bytes = previous && (await unzip(previous).catch(() => null));
    if (!bytes || hashText(bytes) !== contentHash) await atomicWrite(blob, await zip(Buffer.from(content)));
  }

  // One queue slot, one read and one atomic index update for all
  // chapters. A failure before the index is durable aborts publication.
  async protectReplacement(
    scope: ReplacementScope,
    edits: AuthorReplacement[],
    batch?: { id: string; rule: ReplaceRule; positions: number[][] }
  ) {
    return this.writes.run(async () => {
      const { repositoryId, localCopyId, workId } = scope;
      if (!/^[a-f0-9]{64}$/.test(localCopyId) || !edits.length) throw new Error('未能确认本地备份的位置。');
      const entries = await readEntries(this.base, repositoryId);
      const root = repositoryRoot(this.base, repositoryId);
      const createdAt = now(),
        verified = new Set<string>();
      for (const [i, edit] of edits.entries()) {
        requireEditableText(edit.before);
        if (edit.hash !== hashText(edit.before)) throw new Error('原稿已变，未能备份。');
        if (!verified.has(edit.hash)) {
          await this.ensureBlob(root, edit.hash, edit.before);
          verified.add(edit.hash);
        }
        entries.push({
          id: uid('recovery'),
          repositoryId,
          localCopyId,
          path: edit.path,
          contentHash: edit.hash,
          createdAt,
          size: Buffer.byteLength(edit.before),
          reason: batch ? 'before-manuscript-edit' : 'before-manuscript-undo',
          sessionEnd: false,
          replacement: batch
            ? {
                job: batch.id,
                workId,
                members: edits.length,
                chapterKey: edit.chapterKey,
                positions: batch.positions[i],
                afterHash: hashText(edit.after),
                rule: i === 0 ? batch.rule : undefined,
              }
            : undefined,
        });
      }
      await writeJson(indexPath(this.base, repositoryId), entries);
      await this.cleanup(repositoryId, entries);
    });
  }

  async markReplacement(
    scope: ReplacementScope,
    id: string,
    result: Map<string, string> | 'undone' | 'cancelled'
  ) {
    return this.writes.run(async () => {
      const entries = await readEntries(this.base, scope.repositoryId);
      const affected = entries.filter(
        (e) =>
          e.localCopyId === scope.localCopyId &&
          e.replacement?.job === id &&
          e.replacement.workId === scope.workId
      );
      if (!affected.length || affected[0].replacement!.members !== affected.length)
        throw new Error('替换前的备份不完整。');
      for (const item of affected) {
        if (result === 'cancelled') delete item.replacement;
        else if (result === 'undone') item.replacement!.undone = true;
        else {
          const revision = result.get(item.path);
          if (!revision) throw new Error('未能记录替换后的章节版本。');
          item.replacement!.revision = revision;
        }
      }
      await writeJson(indexPath(this.base, scope.repositoryId), entries);
    });
  }

  async lastReplacement(scope: ReplacementScope) {
    const entries = await readEntries(this.base, scope.repositoryId);
    const group = entries.filter(
      (e) => e.localCopyId === scope.localCopyId && e.replacement?.job && e.replacement.workId === scope.workId
    );
    const marker = group.at(-1)?.replacement;
    if (!marker || marker.undone) return;
    const files = group.filter((e) => e.replacement?.job === marker.job);
    if (
      !files.length ||
      files.length !== marker.members ||
      new Set(files.map((f) => f.path)).size !== files.length ||
      files.some(
        (e) =>
          e.reason !== 'before-manuscript-edit' ||
          e.replacement!.members !== files.length ||
          e.replacement!.undone
      )
    )
      throw new Error('本次替换的备份不完整，请到版本中逐章核对。');
    return {
      id: marker.job,
      createdAt: files[0].createdAt,
      rule: files[0].replacement!.rule,
      files: files.map((item) => ({
        path: item.path,
        marker: item.replacement!,
        read: () => readBlob(this.base, scope.repositoryId, item.contentHash),
      })),
    };
  }

  private async createSnapshot(
    repositoryId: string,
    filePath: string,
    content: string,
    reason: string,
    sessionEnd: boolean,
    localCopyId?: string
  ) {
    if (
      typeof content !== 'string' ||
      !filePath ||
      typeof filePath !== 'string' ||
      typeof reason !== 'string' ||
      typeof sessionEnd !== 'boolean' ||
      (localCopyId !== undefined && (typeof localCopyId !== 'string' || !/^[a-f0-9]{64}$/.test(localCopyId)))
    )
      throw new Error('本机备份信息不完整，已保留原有记录。');
    requireEditableText(content);
    const contentHash = hashText(content);
    const root = repositoryRoot(this.base, repositoryId);
    const entries = await readEntries(this.base, repositoryId);
    const newest = [...entries]
      .reverse()
      .find(
        (item) =>
          item.path === filePath &&
          item.localCopyId === localCopyId &&
          copyKind(item.reason) === copyKind(reason)
      );
    await this.ensureBlob(root, contentHash, content);
    // A later user edit may restore the exact text stored as a Writer baseline.
    // Still record that it was unsaved, or the recovery prompt would never fire.
    if (
      newest?.contentHash === contentHash &&
      !sessionEnd &&
      (isDraftReason(newest.reason) || !isDraftReason(reason))
    )
      return;
    entries.push({
      id: uid('recovery'),
      localCopyId,
      repositoryId,
      path: filePath,
      contentHash,
      createdAt: now(),
      reason,
      size: Buffer.byteLength(content),
      sessionEnd,
    });
    await writeJson(indexPath(this.base, repositoryId), entries);
    await this.cleanup(repositoryId, entries);
  }

  async list(repositoryId: string, filePath?: string, localCopyId?: string, draftsOnly = false) {
    const entries = await readEntries(this.base, repositoryId);
    return entries
      .slice()
      .reverse() // Newest first even for two snapshots in one millisecond.
      .filter(
        (item) =>
          (!draftsOnly || (item.localCopyId === localCopyId && isDraftReason(item.reason))) &&
          (!filePath || item.path === filePath) &&
          (!localCopyId || !item.localCopyId || item.localCopyId === localCopyId)
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ repositoryId: _repo, sessionEnd: _end, localCopyId: copy, replacement: _marker, ...item }) => ({
        ...item,
        ...(localCopyId && !copy ? { legacy: true } : {}),
      }));
  }

  async restore(repositoryId: string, id: string, localCopyId?: string) {
    const entries = await readEntries(this.base, repositoryId);
    const entry = entries.find(
      (item) => item.id === id && (!localCopyId || !item.localCopyId || item.localCopyId === localCopyId)
    );
    if (!entry) throw new Error('恢复点不存在或已被清理');
    const content = await readBlob(this.base, repositoryId, entry.contentHash);
    const { replacement: _marker, ...snapshot } = entry;
    return { entry: snapshot, content };
  }

  private async cleanup(repositoryId: string, entries: RecoveryEntry[]) {
    const settings = await this.settings();
    const oldest = Date.now() - settings.recovery.retentionDays * 86_400_000;
    const keep = protectedSnapshots(entries);
    const fresh = entries.filter((item) => keep.has(item) || Date.parse(item.createdAt) >= oldest);
    const over = withinBudget(fresh, keep, settings.recovery.perRepositoryBytes);
    const next = fresh.filter((item) => !over.has(item));
    if (entries.length !== next.length) await this.prune(repositoryId, next);
    await this.cleanupGlobal(settings.recovery.globalBytes, repositoryId, next);
  }

  private async prune(repositoryId: string, entries: RecoveryEntry[]) {
    await writeJson(indexPath(this.base, repositoryId), entries);
    await this.removeUnreferencedBlobs(repositoryId, new Set(entries.map((item) => item.contentHash)));
  }

  private async removeUnreferencedBlobs(repositoryId: string, used: Set<string>) {
    const directory = await checkedPath(this.base, path.join(repositoryRoot(this.base, repositoryId), 'blobs'));
    let files: string[] = [];
    try {
      files = await readdir(directory);
    } catch {
      return;
    }
    await Promise.all(
      files
        .filter((file) => /^[a-f0-9]{64}\.gz$/.test(file) && !used.has(file.slice(0, -3)))
        .map((file) => unlink(path.join(directory, file)).catch(() => {}))
    );
  }

  private async cleanupGlobal(limit: number, activeId: string, current: RecoveryEntry[]) {
    const root = path.join(this.base, 'recovery');
    const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
    const groups = new Map([[activeId, current]]);
    for (const dir of dirs) {
      if (!dir.isDirectory() || dir.name === activeId) continue;
      // Never modify an unreadable, malformed or unrelated directory to satisfy a quota.
      try {
        groups.set(dir.name, await readEntries(this.base, dir.name));
      } catch {
        continue;
      }
    }
    const keep = new Set([...groups.values()].flatMap((group) => [...protectedSnapshots(group)]));
    const over = withinBudget([...groups.values()].flat(), keep, limit);
    if (!over.size) return;
    for (const [id, items] of groups) {
      const next = items.filter((item) => !over.has(item));
      if (items.length !== next.length) await this.prune(id, next);
    }
  }
}
