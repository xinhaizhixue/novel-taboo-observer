import { FileHistory } from './file-history.js';
import { claimFile } from './claim-file.js';
import { lstat, mkdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { checkedPath, hashText, exists, uid } from './utils.js';
import type { AgentTaskRecord, NovelEvent, ProjectManifest } from '../../src/shared/types.js';
import {
  eventCitationFields,
  editableFile,
  locationGroup,
  eventBelongsToWork,
  eventScope,
} from '../../src/shared/work-scope.js';

type Move = { from: string; to: string };

function moveIn(manifest: ProjectManifest, row: NovelEvent) {
  if (row.type !== 'file.moved' || row.source !== 'author' || !row.payload || typeof row.payload !== 'object')
    return;
  const { from, to } = row.payload as unknown as Move;
  const group = locationGroup(manifest, from);
  if (
    group &&
    group === locationGroup(manifest, to) &&
    from !== to &&
    (eventBelongsToWork(manifest, row) ||
      (manifest.kind === 'series' && group !== 'manuscript' && !group.includes('/')))
  )
    return { from, to };
}

// Only structured file references follow a move. Keep quotations, instructions, author text,
// provenance of model input, IDs and the original grant intact. Never mutate event-store objects.
const scalar = new Set(['path', 'filePath', 'primaryFile', 'sourceFile', 'earlierReference']);
const lists = new Set([
  'requestedPaths',
  'alignmentPaths',
  'omittedPaths',
  'sourcePaths',
  'links',
  'scope',
  'changedFiles',
  'concurrentAuthorFiles',
  'concurrentAgentFiles',
  'writePaths',
  'readPaths',
]);
const maps = new Set([
  'deliveryHashes',
  'startHashes',
  'authorAcceptedHashes',
  'requestedHashes',
  'inspectedVersions',
]);
const nested = new Set<string>([...eventCitationFields, 'verifiedTextFiles']);

// Copy only changed ancestors. A move of a single chapter should not clone
// every quotation in the work's history on every append.
function mapChanged(items: unknown[], visit: (item: unknown) => unknown) {
  let result: unknown[] | undefined;
  for (let i = 0; i < items.length; i++) {
    const value = visit(items[i]);
    if (value !== items[i]) {
      result ??= items.slice();
      result[i] = value;
    }
  }
  return result ? Object.freeze(result) : items;
}

function relink(value: unknown, next: Map<string, string>): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return mapChanged(value, (item) => relink(item, next));
  let copy: Record<string, unknown> | undefined;
  const rename = (name: unknown) => (typeof name === 'string' ? next.get(name) ?? name : name);
  for (const [field, item] of Object.entries(value)) {
    let linked = item;
    if (scalar.has(field)) linked = rename(item);
    else if (lists.has(field) && Array.isArray(item)) linked = mapChanged(item, rename);
    else if (
      maps.has(field) &&
      item &&
      typeof item === 'object' &&
      Object.keys(item).some((name) => next.has(name))
    ) {
      // The source wins over any past use of the destination.
      const entries = Object.entries(item);
      linked = Object.freeze(
        Object.fromEntries([
          ...entries.filter(([p]) => !next.has(p)),
          ...entries.filter(([p]) => next.has(p)).map(([p, h]) => [next.get(p)!, h]),
        ])
      );
    } else if (nested.has(field)) linked = relink(item, next);
    if (linked !== item) {
      copy ??= { ...value };
      copy[field] = linked;
    }
  }
  return copy ? Object.freeze(copy) : value;
}

// Older attempts captured digests and file names for the entire repository.
// They are not grants or evidence for this book. Keep the original events
// on disk, including their audit trail, while projecting only local paths.
function localChanges(row: NovelEvent, manifest: ProjectManifest): NovelEvent {
  if (row.type !== 'agent.task' && row.type !== 'task.upsert') return row;
  const values = row.payload as Record<string, unknown>;
  if (!values || typeof values !== 'object') return row;
  let copy: Record<string, unknown> | undefined;
  for (const field of maps) {
    const entries = values[field];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const names = Object.keys(entries);
    const keep = names.filter((name) => editableFile(manifest, name));
    if (keep.length !== names.length) {
      copy ??= { ...values };
      copy[field] = Object.freeze(
        Object.fromEntries(keep.map((name) => [name, (entries as Record<string, unknown>)[name]]))
      );
    }
  }
  for (const field of ['changedFiles', 'concurrentAuthorFiles', 'concurrentAgentFiles', 'verifiedTextFiles']) {
    const items = values[field];
    if (!Array.isArray(items) || !items.length) continue;
    const keep = items.filter((item) =>
      editableFile(manifest, field === 'verifiedTextFiles' ? item?.path : item)
    );
    if (keep.length !== items.length) {
      copy ??= { ...values };
      copy[field] = Object.freeze(keep);
    }
  }
  return copy ? Object.freeze({ ...row, payload: Object.freeze(copy) as NovelEvent['payload'] }) : row;
}

type Journal = {
  locate: ReturnType<FileHistory['snapshotResolver']>;
  rows: readonly NovelEvent[];
  ambiguous: number;
  chapterKeys: Readonly<Record<string, string>>;
  removedComments: ReadonlySet<string>;
};
const projections = new WeakMap<readonly NovelEvent[], { key: string; value: Journal }>();

export function currentLocations(events: readonly NovelEvent[], manifest: ProjectManifest) {
  return scopedJournal(events, manifest).rows;
}

/** View arrays and their contents are immutable inside EventStore. A new event
 * batch, disk replacement, or changed work boundary invalidates the projection. */
export function scopedJournal(events: readonly NovelEvent[], manifest: ProjectManifest): Journal {
  const key = JSON.stringify([
    manifest.projectId,
    manifest.kind,
    manifest.activeWorkId,
    manifest.works.map((w) => [w.id, w.manuscriptRoot]),
  ]);
  const prior = projections.get(events);
  if (prior?.key === key) return prior.value;
  const value = projectEvents(events, manifest);
  if (Object.isFrozen(events)) projections.set(events, { key, value });
  return value;
}

/** Replay backwards. A new file created under a freed name owns its own subsequent events. */
function projectEvents(events: readonly NovelEvent[], manifest: ProjectManifest): Journal {
  const history = new FileHistory(manifest);
  const { next, detached } = history;
  const removedComments = new Set<string>();
  let ambiguous = 0;
  const rows: NovelEvent[] = [];
  // A malformed member may otherwise leave a task accepted but its review hidden.
  const blocked = new Set<string>();
  const scope = events.map((event) => {
    const current = eventScope(manifest, event);
    if (current === 'ambiguous') {
      ambiguous++;
      if (event.transaction) blocked.add(event.transaction.id);
    }
    return current;
  });
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (event.transaction && blocked.has(event.transaction.id)) continue;
    if (scope[i] !== 'ambiguous') history.record(i, event, scope[i] === 'current', moveIn(manifest, event));
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const original = events[i];
    if (original.transaction && blocked.has(original.transaction.id)) continue;
    history.rewind(i);
    if (scope[i] !== 'current') continue;
    const event = localChanges(original, manifest);
    if (!next.size || original.type === 'file.moved') {
      rows.push(event);
      continue;
    }
    if (!event.payload || typeof event.payload !== 'object') {
      rows.push(event);
      continue;
    }
    const originalPayload = event.payload as Record<string, unknown>;
    let payload = relink(event.payload, next) as Record<string, unknown>;
    if (detached.size) {
      const gone = (name: unknown): name is string => typeof name === 'string' && detached.has(name);
      // A comment is tied to its originating file, even if a late, legacy
      // status update arrived after the name was reused.
      if (event.type === 'comment.created' || event.type === 'comment.updated') {
        const anchor = originalPayload.anchor as { filePath?: string } | undefined;
        if (gone(anchor?.filePath) && typeof originalPayload.id === 'string')
          removedComments.add(originalPayload.id);
      }
      const markTask = (raw: Record<string, unknown>, linked: Record<string, unknown>) => {
        const sources = ['links', 'readPaths', 'writePaths'].flatMap((key) =>
          Array.isArray(raw[key]) ? raw[key] : []
        );
        const removedLinks = [...new Set(sources.filter(gone).map((path) => next.get(path) ?? path))];
        return removedLinks.length ? { ...linked, removedLinks: Object.freeze(removedLinks) } : linked;
      };
      if (event.type === 'task.upsert') payload = markTask(originalPayload, payload);
      if (event.type === 'fact.upsert' && originalPayload.followUp && payload.followUp) {
        const original = originalPayload.followUp as Record<string, unknown>;
        const followUp = markTask(original, payload.followUp as Record<string, unknown>);
        if (followUp !== payload.followUp) payload = { ...payload, followUp: Object.freeze(followUp) };
      }
      if (event.type === 'goal.upsert' && gone(originalPayload.filePath) && payload.status === 'active')
        payload = { ...payload, status: 'paused' };
      if (event.type === 'project.position' && gone(originalPayload.filePath)) {
        const { filePath: _lost, ...position } = payload;
        payload = position;
      }
      if (event.type === 'file.changed' && gone(originalPayload.path)) continue;
      if (
        event.type === 'fact.upsert' &&
        Array.isArray(originalPayload.evidence) &&
        Array.isArray(payload.evidence) &&
        originalPayload.evidence.some((row) => gone(row?.filePath))
      ) {
        const sources = originalPayload.evidence;
        const evidence = payload.evidence.map((row, index) =>
          gone(sources[index]?.filePath) ? Object.freeze({ ...row, sourceRemoved: true }) : row
        );
        payload = {
          ...payload,
          evidence: Object.freeze(evidence),
          status: payload.status === 'deprecated' ? 'deprecated' : 'conflict',
        };
      }
    }
    if (event.type === 'agent.task') {
      const run = event.payload as unknown as AgentTaskRecord;
      const references = [
        ...run.scope,
        ...(run.readPaths ?? []),
        ...(run.writePaths ?? []),
        run.primaryFile || '',
        ...(run.materialSummary ?? []).map((row) => row.source),
        ...(run.materialChoices ?? []).map((row) => row.source),
      ];
      const outputs = [
        ...run.changedFiles,
        ...(run.notes ?? []).map((note) => note.path),
        ...(run.role === 'observer' ? [...run.scope, run.primaryFile || ''] : []),
        ...(run.findings ?? []).flatMap((finding) => finding.sources.map((row) => row.filePath)),
      ];
      const affected = (path: string) => next.has(path);
      if (references.some(affected) || outputs.some(affected)) {
        // A removed reference invalidates permission to resume, but it does
        // not mean the separate chapter delivered by a Writer has disappeared.
        const removedInputs = [
          ...new Set(references.filter((path) => detached.has(path)).map((path) => next.get(path) ?? path)),
        ];
        const scope = run.retiredScope ?? {
          scope: run.scope,
          readPaths: run.readPaths,
          writePaths: run.writePaths,
        };
        const retiredScope = Object.freeze(
          removedInputs.length ? { ...scope, removedInputs: Object.freeze(removedInputs) } : scope
        );
        const { reviewKey: _expired, ...prior } = payload;
        payload = { ...prior, retiredScope, writePaths: Object.freeze([]), readPaths: Object.freeze([]) };
        if (detached.size) {
          const removed = [...new Set(outputs.filter((name) => detached.has(name)))];
          if (removed.length)
            payload = {
              ...payload,
              removedFiles: Object.freeze(removed.map((path) => next.get(path) ?? path)),
              changedFiles: Object.freeze(
                run.changedFiles.filter((path) => !detached.has(path)).map((path) => next.get(path) ?? path)
              ),
            };
        }
      }
    }
    if (event.type === 'review.report') {
      const raw = event.payload as unknown as {
        sources?: Array<{ filePath: string }>;
        requestedPaths?: string[];
        primaryFile?: string;
      };
      const paths = [
        ...(raw.sources ?? []).map((item) => item.filePath),
        ...(raw.requestedPaths ?? []),
        raw.primaryFile ?? '',
      ];
      const removedSources = [
        ...new Set(paths.filter((file) => detached.has(file)).map((file) => next.get(file) ?? file)),
      ];
      if (removedSources.length)
        payload = { ...payload, sourceRemoved: true, removedSources: Object.freeze(removedSources) };
      if ((payload.scope === 'sequence' || payload.earlierReference) && paths.some((file) => next.has(file)))
        payload = { ...payload, orderChanged: true };
    }
    rows.push(
      payload === event.payload
        ? event
        : Object.freeze({ ...event, payload: Object.freeze(payload) as NovelEvent['payload'] })
    );
  }
  return {
    rows: Object.freeze(rows.reverse()),
    ambiguous,
    chapterKeys: history.chapterKeys(),
    removedComments,
    locate: history.snapshotResolver(),
  };
}

export function snapshotLocator(events: readonly NovelEvent[], manifest: ProjectManifest) {
  return scopedJournal(events, manifest).locate;
}
export function snapshotLocation(
  events: readonly NovelEvent[],
  manifest: ProjectManifest,
  entry: { createdAt: string; path: string }
) {
  return snapshotLocator(events, manifest)(entry);
}

/** Keep an original name or a verified copy until the journal entry is durable.
 * Claim the destination exclusively. If a different source appeared during the operation
 * put it back without overwriting any subsequent edit. */
export async function moveDocument(
  root: string,
  manifest: ProjectManifest,
  from: string,
  to: string,
  expectedHash: string | undefined,
  commit: (hash: string) => Promise<void>
) {
  const group = locationGroup(manifest, from);
  if (!group || group !== locationGroup(manifest, to))
    throw new Error('请在当前作品同一类正文或资料中移动，不可改变分部和共享范围。');
  const source = await checkedPath(root, from);
  const target = await checkedPath(root, to);
  if (await exists(target)) throw new Error('同名文件已经存在，未覆盖任何内容。');
  const initial = await lstat(source, { bigint: true });
  if (!initial.isFile()) throw new Error('只能移动普通文件。');
  const hash = hashText(await readFile(source));
  const conflict = new Error('文件已经改变，请刷新后再移动。');
  if (expectedHash && expectedHash !== hash) throw conflict;
  await mkdir(path.dirname(target), { recursive: true });
  const pending = path.join(path.dirname(source), '.' + uid('move') + '.tmp');
  let destination = initial;
  const unchanged = async (name: string) => {
    const expected = name === target ? destination : initial;
    const info = await lstat(name, { bigint: true });
    return (
      info.isFile() &&
      info.ino === expected.ino &&
      info.dev === expected.dev &&
      hashText(await readFile(name)) === hash
    );
  };
  await checkedPath(root, to);
  if (!(await unchanged(source))) throw conflict;
  const copied = (await claimFile(source, target)) === 'copied';
  if (copied) destination = await lstat(target, { bigint: true });
  let staged = false;
  try {
    if (!(await unchanged(target))) throw conflict;
    await rename(source, pending);
    staged = true;
    if (!(await unchanged(pending)) || !(await unchanged(target))) throw conflict;
    await commit(hash);
  } catch (error) {
    if (staged) {
      try {
        await claimFile(pending, source);
        await unlink(pending);
      } catch {
        throw new Error('另一个程序改动了原位置，已保留两份文件。请检查 ' + to + ' 和 ' + pending);
      }
    }
    if ((await unchanged(target).catch(() => false)) && (await exists(source))) await unlink(target);
    throw error;
  }
  // Never delete the last copy if an outside app removed or replaced the new file.
  const now = await lstat(target, { bigint: true }).catch(() => undefined);
  if (
    !now ||
    destination.ino !== now.ino ||
    destination.dev !== now.dev ||
    (copied && (!(await unchanged(target)) || !(await unchanged(pending))))
  )
    throw new Error('新位置已变化，原件保留在 ' + pending);
  await unlink(pending);
  return hash;
}
