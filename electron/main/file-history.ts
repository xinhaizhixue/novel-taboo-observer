import type { NovelEvent, ProjectManifest } from '../../src/shared/types.js';
import { locationGroup, within } from '../../src/shared/work-scope.js';
import { hashText } from './utils.js';

type Move = { from: string; to: string };
type Location = { path: string; detached?: true };
type Transition =
  | { kind: 'move'; time: string; move: Move }
  | { kind: 'trash' | 'restore'; time: string; paths: string[]; entry: string };

const token = (entry: string, path: string) => JSON.stringify([entry, path]);

/**
 * A name can belong to several successive documents. A move ends one use
 * of that name. Trash ends it too, but the original can return even after
 * other files have used and vacated the same name. Match by trash entry and
 * exact member path. Never use text equality to grant access to a new file.
 */
export class FileHistory {
  private transitions = new Map<number, Transition>();
  private keys = new Map<string, string>();
  private removedKeys = new Map<string, string>();
  private restores = new Map<string, Location>();
  private bySource = new Map<string, Array<{ at: string; target: Location }>>();
  readonly next = new Map<string, string>();
  readonly detached = new Set<string>();
  constructor(private readonly manifest: ProjectManifest) {}

  // Called chronologically, only for events in intact and in-scope groups.
  record(index: number, event: NovelEvent, current: boolean, move?: Move) {
    if (event.source !== 'author') return;
    const time = event.createdAt;
    if (move) {
      this.transitions.set(index, { kind: 'move', time, move });
      this.keys.set(move.to, this.retire(move.from, event));
      return;
    }
    if (event.type !== 'file.trashed' && event.type !== 'file.restored') return;
    const row = event.payload as unknown as {
      id?: string;
      filePaths?: unknown[];
      originalPath?: string;
      kind?: string;
    };
    // An entire series member keeps its identity while its directory is reserved.
    if (!row || !row.id || typeof row.id !== 'string' || !Array.isArray(row.filePaths) || row.kind === 'work')
      return;
    const paths = Array.from(
      new Set(
        row.filePaths.filter((name): name is string => {
          if (typeof name !== 'string' || (row.originalPath && !within(row.originalPath, name))) return false;
          const group = locationGroup(this.manifest, name);
          return (
            !!group &&
            (current || (this.manifest.kind === 'series' && group !== 'manuscript' && !group.includes('/')))
          );
        })
      )
    );
    if (!paths.length) return;
    if (
      current &&
      row.kind === 'volume' &&
      typeof row.originalPath === 'string' &&
      row.originalPath.startsWith('manuscript/')
    )
      paths.push(row.originalPath);
    const trash = event.type === 'file.trashed';
    // The status updates in a trash transaction still point at the old
    // document. Switch at the *end* of this group during reverse replay.
    const group = event.transaction;
    const boundary = trash && group ? index + group.size - group.index - 1 : index;
    this.transitions.set(boundary, { kind: trash ? 'trash' : 'restore', time, paths, entry: row.id });
    for (const path of paths) {
      const id = token(row.id, path);
      if (trash) this.removedKeys.set(id, this.retire(path, event));
      else {
        const original = this.removedKeys.get(id);
        if (original) this.keys.set(path, original);
        else this.retire(path, event);
        this.removedKeys.delete(id);
      }
    }
  }
  chapterKeys() {
    return Object.freeze(Object.fromEntries(this.keys));
  }
  private retire(path: string, event: NovelEvent) {
    const key = this.keys.get(path) ?? path;
    this.keys.set(path, 'replacement:' + hashText(JSON.stringify([event.id, path])));
    return key;
  }
  private location(path: string): Location {
    const target = this.next.get(path) ?? path;
    return this.detached.has(path) ? { path: target, detached: true } : { path: target };
  }
  private release(path: string) {
    this.next.delete(path);
    this.detached.delete(path);
  }
  private bind(path: string, at: string, target: Location) {
    this.next.set(path, target.path);
    if (target.detached) this.detached.add(path);
    else this.detached.delete(path);
    const versions = this.bySource.get(path) ?? [];
    versions.push({ at, target });
    this.bySource.set(path, versions);
  }
  // Called in reverse journal order, before projecting the row at index.
  rewind(index: number) {
    const change = this.transitions.get(index);
    if (!change) return;
    if (change.kind === 'move') {
      const { from, to } = change.move;
      this.bind(from, change.time, this.location(to));
      this.release(to);
      return;
    }
    for (const path of change.paths) {
      const id = token(change.entry, path);
      if (change.kind === 'restore') {
        this.restores.set(id, this.location(path));
        this.release(path);
      } else {
        const original = this.restores.get(id);
        this.bind(path, change.time, original ?? { path, detached: true });
        this.restores.delete(id);
      }
    }
  }
  // Recovery entries don't have event IDs. Find the first change after
  // the backup was made. The target already includes later moves/restores.
  snapshotResolver() {
    const bySource = this.bySource;
    for (const edges of bySource.values()) edges.reverse();
    return (entry: { createdAt: string; path: string }): Location => {
      const edge = bySource.get(entry.path)?.find((change) => change.at >= entry.createdAt);
      return edge ? { ...edge.target } : { path: entry.path };
    };
  }
}
