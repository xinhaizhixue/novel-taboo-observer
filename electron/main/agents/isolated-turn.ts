import type { AgentTaskRecord } from '../../../src/shared/types.js';
import { hashText, now, uid } from '../utils.js';
import type { AgentAdapter } from './adapter.js';
import { adapterFailure } from './outcome.js';
import { initialReplyTimeout, reconnectGrace, RunFiles } from './run-files.js';
import { signalAgent } from './terminate.js';
import { measuredRun } from './usage.js';

export interface IndependentTurn {
  adapter: AgentAdapter;
  base: string;
  projectId: string;
  signal: AbortSignal;
  role: 'writer' | 'observer' | 'editor' | 'architect';
  model: string;
  effort: 'medium' | 'high';
  stage: string;
  version: string;
  prompt: string;
  schema?: unknown;
}

/** No project cwd, session inheritance, user memories, external tools or write access.
 * Callers own publication and keep a receipt even if the response fails validation. */
export async function independentTurn<T>(
  input: IndependentTurn,
  parse: (message: string) => T,
  report: (record: AgentTaskRecord) => Promise<void>
) {
  const { adapter, base, projectId, signal, role, stage, model, effort, prompt, schema, version } = input;
  signal.throwIfAborted();
  const record: AgentTaskRecord = {
    id: uid('turn'),
    adapterId: adapter.id,
    role,
    state: 'running',
    model,
    reasoningEffort: effort,
    objective: stage,
    scope: [],
    completionCriteria: [],
    startedAt: now(),
    startHashes: {},
    changedFiles: [],
    promptVersion: version,
    inputHash: hashText(prompt),
    promptCharacters: prompt.length,
  };
  await report(record);
  let runtime: RunFiles | undefined;
  try {
    const info = await adapter.info();
    if (!info.available || info.authenticated === false)
      throw new Error(info.reason || '请检查本机助手和登录状态。');
    runtime = await RunFiles.create(base, projectId, record.id);
    const paths = await runtime.prepare(schema);
    signal.throwIfAborted();
    const run = measuredRun(
      adapter,
      {
        ...paths,
        taskId: record.id,
        model,
        reasoningEffort: effort,
        prompt,
        pureText: true,
        readOnly: true,
        isolateTools: true,
        ignoreUserConfig: true,
        networkAccess: false,
        startupTimeoutMs: role === 'writer' ? initialReplyTimeout(record) : 300_000,
        reconnectGraceMs: adapter.id === 'codex' ? reconnectGrace(record) : 0,
        activityTimeoutMs: 480000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        validateOutput: runtime.check,
        recordRaw: runtime.record,
        emit: () => {},
      },
      record,
      stage
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      const stop = (name: NodeJS.Signals) => {
        try {
          signalAgent(run.process, name);
        } catch {
          /* still wait for process exit */
        }
      };
      if (timer) return;
      stop('SIGTERM');
      timer = setTimeout(() => stop('SIGKILL'), 3000);
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const [publication, reply] = await Promise.allSettled([
        report(record).catch((err) => {
          abort();
          throw err;
        }),
        run.completed,
      ]);
      if (publication.status === 'rejected') throw publication.reason;
      if (reply.status === 'rejected') throw reply.reason;
      const result = reply.value;
      signal.throwIfAborted();
      if (result.exitCode !== 0) throw new Error(adapterFailure(result.exitCode, result.raw));
      await runtime.check();
      signal.throwIfAborted();
      if (!result.finalMessage.trim()) throw new Error('助手没有返回完整文字。');
      const value = parse(result.finalMessage);
      record.state = 'completed';
      return value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  } finally {
    await runtime?.close();
    if (record.state !== 'completed') record.state = signal.aborted ? 'cancelled' : 'failed';
    record.endedAt = now();
    await report(record);
  }
}
