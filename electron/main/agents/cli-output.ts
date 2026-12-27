import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { readLimitedText } from '../limited-text.js';
import type { AgentEvent, JsonValue } from '../../../src/shared/types.js';
import { now } from '../utils.js';
import type { AdapterRunOptions, AdapterRunResult } from './adapter.js';
import { signalAgent } from './terminate.js';

interface Decoded {
  type: AgentEvent['type'];
  progress: boolean;
  reconnecting?: boolean;
  sessionId?: string;
  message?: string;
  failed?: boolean;
}
export type ProviderEvent = Record<string, JsonValue>;
export type ProviderDecoder = (event: ProviderEvent) => Decoded;

const outputTooLarge = '助手返回的内容过大，已停止接收。请缩小本轮范围后重试。';
const invalidReply = '助手的回复文件无效或已被替换，未采用其中的内容。';

/** A process exiting with code zero cannot undo a timeout or an invalid stream.
 * Bound the entire stream, even partial lines, and stop the whole process group. */
export function monitorCli(
  child: ChildProcessWithoutNullStreams,
  options: AdapterRunOptions,
  decode: ProviderDecoder,
  diagnostic?: (message: string) => void
): AdapterRunResult {
  const raw: string[] = [];
  const startup = options.startupTimeoutMs ?? 300_000;
  const idle = options.activityTimeoutMs ?? 600_000;
  const limit = options.outputLimitBytes ?? 16 * 1024 * 1024;
  let total = 0,
    buffer = '',
    sessionId = options.sessionId,
    finalMessage = '';
  let failed = false,
    reason: number | undefined,
    closed = false,
    responded = false,
    announced = false;
  let deadline: NodeJS.Timeout, force: NodeJS.Timeout | undefined;
  const emit = (type: AgentEvent['type'], payload: JsonValue) =>
    options.emit({ taskId: options.taskId, type, at: now(), payload });
  const remember = (line: string) => {
    raw.push(line);
    options.recordRaw?.(line);
  };
  const stop = (message: string, code: number) => {
    if (reason !== undefined) return;
    reason = code;
    clearTimeout(deadline);
    remember(message);
    emit('error', message);
    if (closed) return;
    signalAgent(child, 'SIGTERM');
    force = setTimeout(() => {
      if (!closed) signalAgent(child, 'SIGKILL');
    }, options.terminationGraceMs ?? 3_000);
    force.unref();
  };
  const progress = () => {
    if (closed || reason !== undefined) return;
    if (responded) {
      deadline.refresh();
      return;
    }
    responded = true;
    clearTimeout(deadline);
    deadline = setTimeout(
      () => stop('助手已连续 ' + Math.ceil(idle / 1000) + ' 秒没有新进展，正在停止本次任务。', 124),
      idle
    );
  };
  const grace = options.reconnectGraceMs ?? 0;
  let reconnecting = false;
  const timeout = (ms: number) =>
    stop('Agent 启动超过 ' + Math.ceil(ms / 1000) + ' 秒仍没有模型输出，正在停止本次任务。', 124);
  // Only a decoded provider event qualifies. Never refresh this absolute bound
  // on repeated reconnects, heartbeats, diagnostics, or malformed output.
  deadline = setTimeout(() => {
    if (reconnecting && !failed && grace > 0)
      deadline = setTimeout(() => timeout(startup + grace), grace);
    else timeout(startup);
  }, startup);
  const withinLimit = (chunk: string) => {
    if (reason !== undefined) return false;
    total += Buffer.byteLength(chunk);
    if (total <= limit && raw.length < 50_000) return true;
    stop(outputTooLarge, 125);
    return false;
  };
  const publish = (line: string) => {
    if (reason !== undefined || !line.trim()) return;
    if (raw.length >= 50_000) {
      stop(outputTooLarge, 125);
      return;
    }
    remember(line);
    let event: ProviderEvent;
    try {
      event = JSON.parse(line);
      if (!event || Array.isArray(event) || typeof event !== 'object') throw new Error();
    } catch {
      emit('raw', line);
      return;
    }
    const row = decode(event);
    if (!responded && row.reconnecting) reconnecting = true;
    if (!announced && row.sessionId && row.sessionId !== sessionId && row.sessionId.length <= 512) {
      announced = true;
      sessionId = row.sessionId;
      options.onSessionId?.(sessionId);
    }
    if (row.message !== undefined) finalMessage = row.message;
    if (row.failed) failed = true;
    if (row.progress) progress();
    emit(row.type, event);
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (!withinLimit(chunk)) return;
    const previous = buffer.length;
    buffer += chunk;
    let newline = buffer.indexOf('\n', previous);
    if (newline < 0) return;
    let offset = 0;
    while (newline !== -1 && reason === undefined) {
      publish(buffer.slice(offset, newline));
      offset = newline + 1;
      newline = buffer.indexOf('\n', offset);
    }
    buffer = buffer.slice(offset);
  });
  child.stderr.on('data', (message: string) => {
    if (!withinLimit(message)) return;
    remember(message);
    emit('raw', message);
    if (!responded) diagnostic?.(message);
  });
  const dispose = () => {
    closed = true;
    clearTimeout(deadline);
    clearTimeout(force);
  };
  const completed: AdapterRunResult['completed'] = new Promise((resolve, reject) => {
    child.once('error', (error) => {
      dispose();
      reject(error);
    });
    child.once('close', async (code, signal) => {
      dispose();
      if (buffer) publish(buffer);
      if (!reason && !failed && code === 0) {
        try {
          await options.validateOutput?.();
          if (!finalMessage)
            finalMessage = await readLimitedText(options.outputPath, {
              limit,
              invalid: invalidReply,
              tooLarge: outputTooLarge,
              optional: true,
              singleLink: true,
            });
          await options.validateOutput?.();
        } catch (error) {
          stop(error instanceof Error && error.message === outputTooLarge ? outputTooLarge : invalidReply, 125);
        }
      }
      const exitCode = reason ?? (failed ? 1 : signal === 'SIGTERM' ? 143 : code ?? 1);
      resolve({ sessionId, finalMessage: exitCode === 0 ? finalMessage : '', exitCode, raw });
    });
  });
  return { process: child, completed };
}
