import { isUtf8 } from 'node:buffer';
import { constants } from 'node:fs';
import { validatePayload } from './event-payload.js';
import { lstat, mkdir, open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_VERSION } from '../../src/shared/constants.js';
import type { EventSource, JsonValue, NovelEvent } from '../../src/shared/types.js';
import { revisionOf } from './text-index.js';
import { assertStorageId, checkedPath, now, SerialQueue, uid } from './utils.js';

// Decode intact logs in a single pass. Replacement decoding can silently turn
// damaged text inside a JSON string into a valid decision, fact or approval.
// In a damaged log, quarantine just the affected lines and their transactions.
function eventLines(bytes: Buffer) {
  if (isUtf8(bytes)) {
    const lines = bytes.toString('utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  }
  const lines: (string | null)[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset);
    const end = newline === -1 ? bytes.length : newline;
    const line = bytes.subarray(offset, end);
    lines.push(isUtf8(line) ? line.toString('utf8') : null);
    offset = end + 1;
  }
  return lines;
}

interface Log {
  stamp: string;
  events: NovelEvent[];
  warnings: string[];
  lineCount: number;
}
function immutable<T extends object>(value: T): T {
  const todo: object[] = [value];
  while (todo.length) {
    const item = todo.pop()!;
    Object.freeze(item);
    for (const next of Object.values(item)) if (next && typeof next === 'object') todo.push(next);
  }
  return value;
}

export interface EventChange {
  type: string;
  payload: JsonValue | object;
  source?: EventSource;
}

export function eventBatch(sessionId: string, workId: string | undefined, changes: readonly EventChange[]) {
  assertStorageId(sessionId);
  const createdAt = now();
  const token = changes.length > 1 ? uid('group') : undefined;
  const persisted = (type: string, value: EventChange['payload']) => {
    if (type === 'task.upsert' && value && typeof value === 'object' && 'removedLinks' in value) {
      const { removedLinks, ...rest } = value;
      return rest as JsonValue;
    }
    if (
      (type === 'comment.updated' || type === 'comment.created') &&
      value &&
      typeof value === 'object' &&
      'explanation' in value
    ) {
      const { explanation, ...rest } = value;
      return rest as JsonValue;
    }
    return value as JsonValue;
  };
  const drafts = changes.map(
    ({ type, payload, source }, index): NovelEvent => ({
      workId,
      schemaVersion: DATA_VERSION,
      id: uid('evt'),
      type,
      createdAt,
      sessionId,
      source: source ?? 'system',
      payload: persisted(type, payload),
      transaction: token ? { id: token, index, size: changes.length } : undefined,
    })
  );
  const lines = drafts.map((event) => JSON.stringify(event));
  const rows = lines.map((line) => {
    const row = JSON.parse(line) as NovelEvent;
    validatePayload(row);
    return row;
  });
  const month = createdAt.slice(0, 7);
  return { rows, lines, month, key: month + '/session-' + sessionId + '.jsonl' };
}

export class EventChanges {
  private readonly changes: EventChange[] = [];
  add(type: string, payload: EventChange['payload'], source: EventSource = 'system') {
    this.changes.push({ type, payload, source });
  }
  // Used to resolve records against a pending file restoration before
  // committing the restoration and its linked decisions atomically.
  preview(sessionId: string, workId?: string) {
    return eventBatch(sessionId, workId, this.changes).rows;
  }
  commit(store: EventStore, workId?: string) {
    return store.appendBatch(this.changes, workId);
  }
}

export class EventStore {
  private snapshot?: { key: string; rows: readonly NovelEvent[] };
  private warnings: string[] = [];
  private cache = new Map<string, Log>();
  private operations = new SerialQueue();
  private counters = { eventReads: 0, parsedLines: 0, eventBytes: 0 };
  constructor(
    private readonly root: string,
    readonly sessionId: string,
    private readonly workId: () => string | undefined = () => undefined,
    private readonly verifyRoot?: () => Promise<void>
  ) {}

  get diagnostics() {
    return [...this.warnings];
  }
  get stats() {
    return { ...this.counters };
  }

  private addLines(log: Log, key: string, lines: (string | null)[]) {
    let pending: NovelEvent[] = [];
    const discard = () => {
      if (!pending.length) return;
      log.warnings.push(key + ':' + log.lineCount + ' 一组关联操作不完整，已保留原文件，未采用其中的部分记录');
      pending = [];
    };
    for (const line of lines) {
      log.lineCount++;
      if (line !== null && !line.trim()) continue;
      this.counters.parsedLines++;
      try {
        if (line === null) throw new Error('UTF-8 编码损坏');
        const event = JSON.parse(line) as NovelEvent;
        if (
          typeof event?.id !== 'string' ||
          typeof event.type !== 'string' ||
          typeof event.createdAt !== 'string' ||
          !Number.isInteger(event.schemaVersion) ||
          (event.workId != null && typeof event.workId !== 'string')
        )
          throw new Error('缺少必要字段');
        if (event.schemaVersion > DATA_VERSION) {
          discard();
          log.warnings.push(
            key + ':' + log.lineCount + ' 使用了更高的数据版本 ' + event.schemaVersion + '，已跳过'
          );
          continue;
        }
        validatePayload(event);
        const group = event.transaction;
        if (!group) {
          discard();
          log.events.push(immutable(event));
          continue;
        }
        if (group.index === 0) discard();
        const start = pending[0];
        if (
          typeof group.id !== 'string' ||
          !group.id ||
          !Number.isSafeInteger(group.size) ||
          group.size < 2 ||
          group.index !== pending.length ||
          (start &&
            (group.id !== start.transaction?.id ||
              group.size !== start.transaction.size ||
              event.sessionId !== start.sessionId ||
              event.workId !== start.workId ||
              event.createdAt !== start.createdAt))
        )
          throw new Error('关联记录不连续');
        pending.push(immutable(event));
        if (pending.length === group.size) {
          for (const row of pending) log.events.push(row);
          pending = [];
        }
      } catch (cause) {
        discard();
        const reason = cause instanceof SyntaxError ? '格式损坏' : (cause as Error).message;
        log.warnings.push(key + ':' + log.lineCount + ' 无法读取（' + reason + '），已保留原文件并跳过该行');
      }
    }
    discard();
  }

  async append(type: string, payload: EventChange['payload'], source: EventSource = 'system', workId?: string) {
    return (await this.appendBatch([{ type, payload, source }], workId))[0];
  }

  /** Keep one event per line for old clients. New readers expose none of a torn action.
   * A single queued write and fsync also remove per-comment round trips. */
  async appendBatch(changes: readonly EventChange[], workId = this.workId()) {
    if (!changes.length) return [];
    const { rows, lines, month, key } = eventBatch(this.sessionId, workId, changes);
    return this.operations.run(async () => {
      await this.verifyRoot?.();
      const directory = await checkedPath(this.root, '.novel/events/' + month);
      await mkdir(directory, { recursive: true });
      const requested = '.novel/events/' + key;
      const file = await checkedPath(this.root, requested);
      // Unlike a draft, this file is written in place. A second link would
      // also receive our text. Check the opened file, not just its old name.
      const flags =
        constants.O_APPEND |
        constants.O_CREAT |
        constants.O_RDWR |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0);
      const handle = await open(file, flags, 0o600);
      try {
        const before = await handle.stat({ bigint: true });
        if (!before.isFile() || before.nlink !== 1n)
          throw new Error('工作记录不是独立文件或与其他文件共用硬链接，未追加。请检查作品目录。');
        const last = Buffer.alloc(1);
        if (before.size > 0n) await handle.read(last, 0, 1, Number(before.size) - 1);
        const prefix = before.size > 0n && last[0] !== 10 ? '\n' : '';
        const bytes = Buffer.from(prefix + lines.join('\n') + '\n');
        await this.verifyRoot?.();
        const current = await lstat(await checkedPath(this.root, requested), { bigint: true });
        if (current.nlink !== 1n || revisionOf(current) !== revisionOf(before))
          throw new Error('工作记录已变化，未追加。请刷新后再试。');
        await handle.appendFile(bytes);
        await handle.sync();
        const after = await handle.stat({ bigint: true });
        const published = await lstat(file, { bigint: true });
        if (
          after.nlink !== 1n ||
          after.size !== before.size + BigInt(bytes.length) ||
          revisionOf(published) !== revisionOf(after)
        ) {
          this.cache.delete(key);
          throw new Error('保存期间工作记录已变化，无法确认结果。请刷新核对后再继续。');
        }
        const log = this.cache.get(key);
        if (log && log.stamp === revisionOf(before) && !prefix) {
          this.addLines(log, key, lines);
          log.stamp = revisionOf(after);
        } else this.cache.delete(key);
      } finally {
        await handle.close();
      }
      return rows;
    });
  }

  private async readLog(key: string) {
    const target = await checkedPath(this.root, '.novel/events/' + key);
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await lstat(target, { bigint: true });
      if (!before.isFile()) throw new Error('记录位置不是普通文件。');
      const stamp = revisionOf(before);
      const cached = this.cache.get(key);
      if (cached?.stamp === stamp) return cached;
      const bytes = await readFile(target);
      this.counters.eventReads++;
      this.counters.eventBytes += bytes.length;
      if (stamp !== revisionOf(await lstat(target, { bigint: true }))) continue;
      const log: Log = { stamp, events: [], warnings: [], lineCount: 0 };
      this.addLines(log, key, eventLines(bytes));
      this.cache.set(key, log);
      return log;
    }
    throw new Error('工作记录正在变化，请稍后刷新。');
  }

  /** Export an independent copy only for callers that own mutable event lists. */
  async all(): Promise<NovelEvent[]> {
    return structuredClone(await this.view()) as NovelEvent[];
  }

  /** Only for immutable projections in the main process. The on-disk catalog is checked on every use. */
  async view(): Promise<readonly NovelEvent[]> {
    return this.operations.run(async () => {
      const base = await checkedPath(this.root, '.novel/events');
      const logs: Log[] = [];
      const stamps: Array<[string, string]> = [];
      const warnings: string[] = [];
      const live = new Set<string>();
      const months = await readdir(base, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return [];
      });
      for (const month of months
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()) {
        const directory = await checkedPath(this.root, path.join(base, month));
        const files = await readdir(directory);
        for (const name of files.filter((item) => item.endsWith('.jsonl')).sort()) {
          const key = month + '/' + name;
          const log = await this.readLog(key);
          live.add(key);
          logs.push(log);
          stamps.push([key, log.stamp]);
        }
      }
      for (const key of this.cache.keys()) if (!live.has(key)) this.cache.delete(key);
      const key = JSON.stringify(stamps);
      if (key === this.snapshot?.key) return this.snapshot.rows;
      const events: NovelEvent[] = [];
      for (const log of logs) {
        for (const event of log.events) events.push(event);
        for (const warning of log.warnings) warnings.push(warning);
      }
      this.warnings = warnings;
      const rows = Object.freeze(events.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
      this.snapshot = { key, rows };
      return rows;
    });
  }
}
