import { constants as fsConstants } from 'node:fs';
import { access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { cliCandidates, cliEnvironment } from './discovery.js';
import { monitorCli, type ProviderDecoder } from './cli-output.js';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapterInfo, AgentEvent } from '../../../src/shared/types.js';
import { reconnectNotice, type AdapterRunOptions, type AdapterRunResult, type AgentAdapter } from './adapter.js';
import { exec, now } from '../utils.js';

const decodeCodex: ProviderDecoder = (event) => {
  const type = String(event.type ?? 'raw');
  const item = event.item as { type?: string } | undefined;
  let mapped: AgentEvent['type'] = 'raw';
  if (type.includes('error') || type.includes('failed')) mapped = 'error';
  else if (item?.type === 'file_change') mapped = 'file-change';
  else if (type.includes('command') || item?.type === 'command_execution') mapped = 'command';
  else if (type.includes('message') || item?.type === 'agent_message') mapped = 'message';
  else if (type.includes('usage') || (type === 'turn.completed' && event.usage)) mapped = 'usage';
  const session = event.thread_id ?? event.session_id;
  return {
    type: mapped,
    reconnecting: reconnectNotice(event),
    failed: type === 'turn.failed',
    sessionId: typeof session === 'string' ? session : undefined,
    progress: ['message', 'command', 'file-change', 'usage'].includes(mapped) || item?.type === 'reasoning',
  };
};

function collectModelSlugs(value: unknown, result = new Set<string>()) {
  if (Array.isArray(value)) value.forEach((item) => collectModelSlugs(item, result));
  else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.slug === 'string') result.add(record.slug);
    Object.values(record).forEach((item) => collectModelSlugs(item, result));
  }
  return result;
}

function temporaryFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  const cause = (error.cause || error) as { killed?: boolean; code?: string };
  return cause.killed === true || ['EAGAIN','EMFILE','ENFILE','ETIMEDOUT'].includes(String(cause.code));
}

/** Retry at most once on a slow local check. Never resend a model request,
 * retry a login rejection or substitute another account. */
async function probe(command: string, args: string[], timeout: number) {
  const env=cliEnvironment(command);
  try {
    return await exec(command,args,undefined,timeout,env);
  } catch(e) {
    if(!temporaryFailure(e)) throw e;
    return exec(command,args,undefined,20_000,env);
  }
}

export class CodexAdapter implements AgentAdapter {
  readonly id: 'codex' | 'traex';
  private get displayName() {
    return this.id === 'traex' ? 'TraeX CLI' : 'Codex CLI';
  }
  private command: string;
  private models: string[] = [];

  constructor(
    command = process.env.NOVEL_OBSERVER_CODEX_PATH || 'codex',
    private readonly checkStateDirectory = true,
    private readonly stateDirectory = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    id: 'codex' | 'traex' = 'codex'
  ) {
    this.id = id;
    this.command = command;
  }

  private async resolveModels(command: string) {
    if (this.models.length) return;
    try {
      const { stdout } = await exec(command, ['debug', 'models', '--bundled'], undefined, 5_000);
      const available = collectModelSlugs(JSON.parse(stdout));
      this.models = [...available];
    } catch {
      /* Older Codex versions may not expose a bundled catalog; use their own default. */
    }
  }

  async info(): Promise<AgentAdapterInfo> {
    let delayed = false;
    for (const candidate of [
      ...new Set([
        this.command,
        ...(this.id === 'codex' ? ['/Applications/Codex.app/Contents/Resources/codex'] : []),
        ...(await cliCandidates(this.command, this.id)),
      ]),
    ]) {
      try {
        const { stdout } = await probe(candidate, ['--version'], 5_000);
        this.command = candidate;
        try {
          const login = await probe(candidate, ['login', 'status'], 8_000);
          if (this.checkStateDirectory) {
            try {
              await access(this.stateDirectory, fsConstants.W_OK);
            } catch {
              return {
                id: this.id,
                name: this.displayName,
                command: candidate,
                available: false,
                version: stdout.trim(),
                authenticated: true,
                checkedAt: now(),
                reason: `Codex 已登录，运行状态目录不可写。请检查本机用户的文件夹权限，再重新检测。`,
                diagnostic: '登录有效；运行前置检查失败：状态目录只读',
                capabilities: {
                  persistentSession: true,
                  resumeSession: true,
                  appendMessage: false,
                  cancel: true,
                  structuredOutput: true,
                  fileModification: true,
                  interAgentMessaging: false,
                  approvalEvents: false,
                  usage: true,
                },
              };
            }
          }
          if (this.id === 'codex') await this.resolveModels(candidate);
          return {
            id: this.id,
            name: this.displayName,
            command: candidate,
            available: true,
            models: this.models,
            version: stdout.trim(),
            authenticated: true,
            diagnostic: login.stdout.trim() || login.stderr.trim() || '登录状态正常',
            checkedAt: now(),
            capabilities: {
              persistentSession: true,
              resumeSession: true,
              appendMessage: false,
              cancel: true,
              structuredOutput: true,
              fileModification: true,
              interAgentMessaging: false,
              approvalEvents: false,
              usage: true,
            },
          };
        } catch (error) {
          const timedOut = temporaryFailure(error);
          return {
            id: this.id,
            name: this.displayName,
            command: candidate,
            available: false,
            version: stdout.trim(),
            authenticated: timedOut ? undefined : false,
            checkedAt: now(),
            reason: timedOut ? '本机登录检查没有及时完成，未发送请求。请稍后重新检测。' :
              '暂时无法确认 Codex 的登录状态。请在本机登录 Codex 后重新检测。',
            capabilities: {
              persistentSession: true,
              resumeSession: true,
              appendMessage: false,
              cancel: true,
              structuredOutput: true,
              fileModification: true,
              interAgentMessaging: false,
              approvalEvents: false,
              usage: true,
            },
          };
        }
      } catch (error) {
        if (temporaryFailure(error)) { delayed=true; break; }
        /* Try known macOS and package-manager locations. */
      }
    }
    return {
      id: this.id,
      name: this.displayName,
      command: this.command,
      available: false,
      reason: delayed ? '本机助手启动检查没有及时完成，未发送请求。请稍后重新检测。' :
        '无法启动 Codex。请确认本机已安装 Codex CLI 并能正常运行，再重新检测。',
      capabilities: {
        persistentSession: false,
        resumeSession: false,
        appendMessage: false,
        cancel: false,
        structuredOutput: false,
        fileModification: false,
        interAgentMessaging: false,
        approvalEvents: false,
        usage: false,
      },
    };
  }

  run(options: AdapterRunOptions): AdapterRunResult {
    const runtimeArgs = [
      '--disable',
      'chronicle',
      ...(options.pureText || options.isolateTools ? ['--skip-git-repo-check'] : []),
      ...(options.pureText || options.isolateTools
        ? [
            ...(!options.sessionId ? ['--ephemeral'] : []),
            '--disable',
            'hooks',
            '--disable',
            'memories',
            '--disable',
            'multi_agent_v2',
            '--disable',
            'browser_use_external',
            '--disable',
            'shell_tool',
            '--disable',
            'unified_exec',
            '--disable',
            'plugins',
            '--disable',
            'apps',
            '--disable',
            'computer_use',
            '--disable',
            'browser_use',
            '--disable',
            'image_generation',
            '--disable',
            'multi_agent',
            '--disable',
            'skill_mcp_dependency_install',
            '--enable',
            'skip_host_skill_discovery',
            '-c',
            'project_doc_max_bytes=0',
            '-c',
            'web_search="' + (options.networkAccess ? 'live' : 'disabled') + '"',
          ]
        : []),
      ...(options.ignoreUserConfig ? ['--ignore-user-config'] : []),
      ...(options.model ? ['--model', options.model] : []),
      ...(options.reasoningEffort ? ['-c', `model_reasoning_effort="${options.reasoningEffort}"`] : []),
      ...(options.networkAccess ? ['-c', 'sandbox_workspace_write.network_access=true'] : []),
    ];
    const args = options.sessionId
      ? [
          'exec',
          ...runtimeArgs,
          'resume',
          options.sessionId,
          '--json',
          ...(options.schemaPath ? ['--output-schema', options.schemaPath] : []),
          '-o',
          options.outputPath,
          '-',
        ]
      : [
          'exec',
          ...runtimeArgs,
          '--json',
          '--color',
          'never',
          '-s',
          options.readOnly ? 'read-only' : 'workspace-write',
          '-C',
          options.root,
          ...(options.schemaPath ? ['--output-schema', options.schemaPath] : []),
          '-o',
          options.outputPath,
          '-',
        ];
    const child = spawn(this.command, args, {
      cwd: options.root,
      detached: process.platform !== 'win32',
      env: cliEnvironment(this.command, options.env ?? process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {
      /* An early exit is handled by the process result. */
    });
    child.stdin.end(options.prompt);
    let warned = false;
    return monitorCli(child, options, decodeCodex, (message) => {
      if (
        warned ||
        !/failed to refresh available models:\s*timeout waiting for child process to exit/i.test(message)
      )
        return;
      warned = true;
      options.emit({
        taskId: options.taskId,
        type: 'message',
        at: now(),
        payload: { message: '暂时没有取到模型列表，正在继续等待助手回复。' },
      });
    });
  }
}
