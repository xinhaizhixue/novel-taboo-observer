import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AgentAdapterInfo, AgentEvent } from '../../../src/shared/types.js';

export function reconnectNotice(frame?: { type?: unknown; message?: unknown } | null) {
  return frame?.type === 'error' && typeof frame.message === 'string' && /^Reconnecting\b/i.test(frame.message);
}

export interface AdapterRunOptions {
  pureText?: boolean;
  /** All production tasks run outside the project. Only the workbench may publish verified changes. */
  isolateTools?: boolean;
  model?: string;
  taskId: string;
  root: string;
  prompt: string;
  readOnly: boolean;
  schemaPath?: string;
  outputPath: string;
  validateOutput?: () => Promise<void>;
  sessionId?: string;
  env?: NodeJS.ProcessEnv;
  /** Maximum time to wait for the first meaningful model output before terminating a stuck startup. */
  startupTimeoutMs?: number;
  /** One fixed grace period for a confirmed reconnect before the first output.
   * Never restarts the adapter or extends an active response. */
  reconnectGraceMs?: number;
  /** Restarted only by structured progress, never by a heartbeat on stderr. */
  activityTimeoutMs?: number;
  terminationGraceMs?: number;
  outputLimitBytes?: number;
  /** Use a latency-oriented reasoning level for roles such as Observer without changing global Agent settings. */
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  /** Isolate read-only roles from unrelated user MCP/plugin configuration while preserving Agent authentication. */
  ignoreUserConfig?: boolean;
  /** Grant network access only for the current task when the adapter supports a scoped override. */
  networkAccess?: boolean;
  /** Observe incoming frames for metering. Persistent diagnostics exclude the raw content. */
  recordRaw?: (line: string) => void;
  /** Surface a resumable session as soon as the CLI announces it, before the process exits. */
  onSessionId?: (sessionId: string) => void;
  emit: (event: AgentEvent) => void;
}

export interface AdapterRunResult {
  process: ChildProcessWithoutNullStreams;
  completed: Promise<{ sessionId?: string; finalMessage: string; exitCode: number; raw: string[] }>;
}

export interface AgentAdapter {
  readonly id: AgentAdapterInfo['id'];
  info(): Promise<AgentAdapterInfo>;
  run(options: AdapterRunOptions): AdapterRunResult;
}
