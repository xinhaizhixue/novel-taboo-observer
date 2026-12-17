import type { ProjectState } from './types.js';

export interface ProjectSnapshot {
  version: string;
  state: ProjectState;
}
type Field = keyof ProjectState;
interface Rows {
  field: Field;
  length: number;
  updates: Array<[number, unknown]>;
}
export type ProjectUpdate =
  | ProjectSnapshot
  | {
      base: string;
      version: string;
      fields: Partial<ProjectState>;
      rows: Rows[];
    };

function sameWork(a: ProjectState, b: ProjectState) {
  return (
    a.root === b.root && a.localCopyId===b.localCopyId &&
    a.manifest.projectId === b.manifest.projectId &&
    a.manifest.activeWorkId === b.manifest.activeWorkId &&
    a.manifest.kind === b.manifest.kind
  );
}

// Plain records only. Most fields share immutable event references across consecutive reads.
// Do not infer equality just from ID, time, size or status. A relocated anchor can change alone.
function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]));
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys)
    if (
      !Object.hasOwn(b, key) ||
      !equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
    )
      return false;
  return true;
}

/** One main-process baseline. Missing a response, reloading a window or changing work forces a full snapshot. */
export class ProjectUpdates {
  private previous?: ProjectSnapshot;
  private sequence = 0;
  constructor(private readonly session: string) {}
  clear() {
    this.previous = undefined;
  }
  next(state: ProjectState, base?: string): ProjectUpdate {
    const previous = this.previous;
    const version = this.session + '-' + ++this.sequence;
    this.previous = { state, version };
    if (!previous || !base || base !== previous.version || !sameWork(previous.state, state))
      return this.previous;
    const fields: Partial<ProjectState> = {};
    const rows: Rows[] = [];
    const keys = new Set([...Object.keys(previous.state), ...Object.keys(state)] as Field[]);
    for (const field of keys) {
      const old = previous.state[field],
        current = state[field];
      if (current === old) continue;
      if (!Array.isArray(current) || !Array.isArray(old)) {
        if (!equal(old, current)) Object.assign(fields, { [field]: current });
        continue;
      }
      const updates: Rows['updates'] = [];
      for (let i = 0; i < current.length; i++) if (!equal(old[i], current[i])) updates.push([i, current[i]]);
      if (updates.length || current.length !== old.length)
        rows.push({ field, length: current.length, updates });
    }
    return { base, version, fields, rows };
  }
}

/** Keep unchanged list references so background refreshes do not recreate the editor or selection. */
export function applyProjectUpdate(
  previous: ProjectSnapshot | undefined,
  update: ProjectUpdate
): ProjectSnapshot {
  if ('state' in update) return update;
  if (!previous || previous.version !== update.base) throw new Error('工作记录版本已变化，请重新读取。');
  if (!update.rows.length && !Object.keys(update.fields).length)
    return { version: update.version, state: previous.state };
  const state = { ...previous.state, ...update.fields };
  if (!sameWork(previous.state, state)) throw new Error('作品已切换，请重新读取。');
  for (const { field, length, updates } of update.rows) {
    const before = previous.state[field];
    if (!Array.isArray(before)) throw new Error('工作记录需要重新读取。');
    const items: unknown[] = before.slice(0, length);
    for (const [i, value] of updates) items[i] = value;
    if (items.length !== length) throw new Error('工作记录不完整，请重新读取。');
    Object.assign(state, { [field]: items });
  }
  return { version: update.version, state };
}
