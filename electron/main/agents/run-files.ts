import { mkdir, open, rmdir, stat, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { AgentEvent, AgentTaskRecord, ReviewScope } from '../../../src/shared/types.js';
import { assertStorageId, checkedPath, now, writeJson } from '../utils.js';
import { reconnectNotice } from './adapter.js';

// Only allow known protocol labels into local diagnostics. An arbitrary
// provider field may include a prompt, a whole chapter or account details.
const events = new Set([
  'thread.started',
  'turn.started',
  'turn.completed',
  'turn.failed',
  'item.started',
  'item.completed',
  'message',
  'system',
  'assistant',
  'result',
  'error',
]);
// Classify only an explicit provider reconnect. Keep the provider's words
// out of diagnostics and the progress panel (even a URL can contain secrets).
const reconnectLabels = {
  idle: '等候数据超时',
  send: '请求发送中断',
  closed: '回复还没传完，连接已关闭',
  rate: '服务暂时限制请求频率',
  upstream: '服务暂时无法响应',
  unknown: '连接中断',
};
function reconnectReason(value: unknown): keyof typeof reconnectLabels {
  const msg = typeof value === 'string' ? value.slice(0, 1024) : '';
  if (/\bidle timeout waiting for (?:SSE|data|stream)\b/i.test(msg)) return 'idle';
  if (/\b(?:unexpected status|HTTP(?: status)?)[: ]+429\b|\btoo many requests\b/i.test(msg)) return 'rate';
  if (/\b(?:unexpected status|HTTP(?: status)?)[: ]+50[0234]\b/i.test(msg)) return 'upstream';
  if (/\berror sending request\b/i.test(msg)) return 'send';
  if (/\bstream closed before\b/i.test(msg)) return 'closed';
  return 'unknown';
}
function receipt(line: string) {
  const bytes = Buffer.byteLength(line);
  let event = 'diagnostic';
  let reason: keyof typeof reconnectLabels | undefined;
  if (line.startsWith('{')) {
    event = 'response';
    if (bytes <= 16384) {
      try {
        const frame = JSON.parse(line);
        if (events.has(frame?.type)) event = frame.type;
        if (reconnectNotice(frame)) {
          event = 'reconnecting';
          reason = reconnectReason(frame.message);
        }
      } catch {
        /* Keep the byte count only. */
      }
    }
  }
  return JSON.stringify({ at: now(), event, bytes, reason }) + '\n';
}

// In-depth reading can stay silent throughout the first reasoning pass.
// The separate idle timeout applies once the assistant starts responding.
export function initialReplyTimeout(
  record: Pick<AgentTaskRecord, 'role' | 'reasoningEffort' | 'navigationScope'>,
  reviewScope?: ReviewScope,
  manualVerification = false
) {
  // A whole chapter may arrive in a single event after several minutes of
  // silent drafting. Use the same deadline in the studio and isolated trials.
  if (record.reasoningEffort === 'high' || record.reasoningEffort === 'xhigh') {
    if (record.role === 'writer') return 18 * 60_000;
    // A sequence covers each chapter. A manual second pass has to deliver
    // the evidence, dispositions and original quotes together in one reply.
    if (record.role === 'observer' && (reviewScope === 'sequence' || manualVerification)) return 10 * 60_000;
    // Whole-book directions can arrive together as one structured reply.
    if (record.role === 'architect' && record.navigationScope === 'work') return 10 * 60_000;
  }
  return record.reasoningEffort === 'high' || record.role === 'writer' || record.role === 'researcher'
    ? 300_000
    : 180_000;
}

export function reconnectGrace(record: Pick<AgentTaskRecord, 'role' | 'reasoningEffort'>) {
  return record.role === 'writer' && (record.reasoningEffort === 'high' || record.reasoningEffort === 'xhigh')
    ? 8 * 60_000 : 0;
}

/** A CLI cannot publish saves, reviews, task status or arbitrary text into
 * the renderer. The main process emits those only after checking the result. */
export function progressForAuthor(
  taskId: string,
  notify: (event: AgentEvent) => void,
  startupTimeoutMs: number,
  reconnectGraceMs = 0
) {
  const until = '若 ' + Math.ceil(startupTimeoutMs / 60_000) + ' 分钟内没有进展，会自动停止。' +
    (reconnectGraceMs ? '遇到重连，首次等待最多延长 ' + Math.ceil(reconnectGraceMs / 60_000) + ' 分钟。' : '');
  const reconnect = reconnectGraceMs
    ? '本次从发出请求起最多等待 ' + Math.ceil((startupTimeoutMs + reconnectGraceMs) / 60_000) + ' 分钟，不重复延长。'
    : until;
  let previous = '',
    responded = false;
  return (event: AgentEvent) => {
    const value = event.payload;
    const data = value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    const item = data?.item;
    const thinking =
      (data?.type === 'system' && data?.subtype === 'thinking_tokens') ||
      (item && typeof item === 'object' && !Array.isArray(item) && item.type === 'reasoning');
    if (thinking || ['message', 'command', 'usage', 'file-change'].includes(event.type)) responded = true;
    let message = '';
    if (thinking) message = '正在阅读材料，尚未返回结论。';
    else if (data?.type === 'thread.started') message = '已连接助手。';
    else if (data?.type === 'turn.started') {
      message = '已发送本轮材料，等待回复。' + (responded ? '' : until);
    } else if (data?.type === 'result' || event.type === 'usage') message = '已收到回复，正在核对。';
    else if (event.type === 'message') {
      message =
        data?.message === '暂时没有取到模型列表，正在继续等待助手回复。'
          ? data.message
          : '正在整理回复，尚未交付。';
    } else if (event.type === 'error') {
      if (data?.type === 'turn.failed') message = '本次回复中断，正在核对结果。';
      else if (reconnectNotice(data))
        message = reconnectLabels[reconnectReason(data?.message)] + '，助手正在重连。' + (responded ? '' : reconnect);
      else message = '助手返回了异常提示，尚未交付。' + (responded ? '' : until);
    }
    if (!message || message === previous) return;
    previous = message;
    notify({ taskId, type: 'message', payload: message, at: now() });
  };
}

export class RunFiles {
  private writes = Promise.resolve();
  private received = 0;
  private closed = false;

  private constructor(
    private readonly base: string,
    readonly directory: string,
    private readonly identity: string,
    private readonly log: FileHandle
  ) {}

  static async create(base: string, projectId: string, id: string) {
    assertStorageId(projectId);
    assertStorageId(id);
    const folder = path.join('agents', projectId);
    await mkdir(await checkedPath(base, folder), { recursive: true, mode: 0o700 });
    const directory = await checkedPath(base, path.join(folder, id));
    await mkdir(directory, { mode: 0o700 });
    const owner = await this.identityOf(base, directory);
    const log = await open(path.join(directory, 'events.jsonl'), 'wx', 0o600);
    return new RunFiles(base, directory, owner, log);
  }
  private static async identityOf(base: string, dir: string) {
    const data = await stat(await checkedPath(base, dir), { bigint: true });
    if (!data.isDirectory()) throw new Error('找不到本轮的临时目录。');
    return [data.dev, data.ino, data.birthtimeNs].join('/');
  }
  readonly check = async () => {
    if (this.identity !== (await RunFiles.identityOf(this.base, this.directory)))
      throw new Error('本轮临时目录已经变化，未采用回复。');
  };
  readonly record = (line: string) => {
    if (this.closed || this.received >= 192) return;
    this.received++;
    const data = receipt(line);
    this.writes = this.writes.then(() => this.log.writeFile(data)).catch(() => {});
  };

  async prepare(schema: unknown, cold: boolean | 'opening' = false) {
    await this.check();
    const label = cold === 'opening' ? 'opening' : cold ? 'reading' : '';
    const root = path.join(this.directory, label || 'workspace');
    await mkdir(root, { mode: 0o700 });
    const outputPath = path.join(this.directory, (label || 'final') + '.txt');
    const schemaPath = schema
      ? path.join(this.directory, label ? label + '-schema.json' : 'schema.json')
      : undefined;
    if (schemaPath) await writeJson(schemaPath, schema);
    return { root, outputPath, schemaPath };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.writes;
    await this.log.close().catch(() => {});
    // These paths are temporary adapter handoffs, never the source of
    // edits or review history. Leave all pre-existing runs untouched.
    try {
      await this.check();
    } catch {
      return;
    }
    for (const name of ['final.txt', 'reading.txt', 'opening.txt'])
      await unlink(path.join(this.directory, name)).catch(() => {});
    for (const name of ['reading', 'workspace', 'opening']) await rmdir(path.join(this.directory, name)).catch(() => {});
  }
}
