import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { monitorCli, type ProviderDecoder } from './cli-output.js';
import { cliCandidates, cliEnvironment } from './discovery.js';
import type { AgentAdapterInfo } from '../../../src/shared/types.js';
import type { AdapterRunOptions, AdapterRunResult, AgentAdapter } from './adapter.js';
import { exec, now } from '../utils.js';

const decodeClaude: ProviderDecoder = (event) => {
  const result = event.type === 'result',
    assistant = event.type === 'assistant';
  return {
    sessionId: typeof event.session_id === 'string' ? event.session_id : undefined,
    type: assistant ? 'message' : result ? 'state' : 'raw',
    progress: result || assistant || (event.type === 'system' && event.subtype === 'thinking_tokens'),
    failed: result && !!event.is_error,
    message: result
      ? event.structured_output
        ? JSON.stringify(event.structured_output)
        : typeof event.result === 'string'
        ? event.result
        : undefined
      : undefined,
  };
};

export class ClaudeAdapter implements AgentAdapter {
  readonly id = 'claude' as const;
  private command: string;

  constructor(
    command = process.env.NOVEL_OBSERVER_CLAUDE_PATH || 'claude',
    private readonly checkAuthentication = true
  ) {
    this.command = command;
  }

  async info(): Promise<AgentAdapterInfo> {
    for (const candidate of await cliCandidates(this.command, 'claude')) {
      try {
        const { stdout } = await exec(candidate, ['--version'], undefined, 5_000, cliEnvironment(candidate));
        this.command = candidate;
        if (this.checkAuthentication && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
          try {
            const auth = JSON.parse(
              (await exec(candidate, ['auth', 'status', '--json'], undefined, 8_000, cliEnvironment(candidate)))
                .stdout
            ) as { loggedIn?: boolean; authMethod?: string };
            if (!auth.loggedIn) throw new Error('not logged in');
          } catch (error) {
            const loggedOut = error instanceof Error && error.message === 'not logged in';
            return {
              id: 'claude',
              name: 'Claude Code',
              command: candidate,
              available: false,
              version: stdout.trim(),
              authenticated: loggedOut ? false : undefined,
              checkedAt: now(),
              reason: loggedOut
                ? '已找到 Claude Code，但尚未登录。请先在 Claude Code 中登录。'
                : '暂时无法确认 Claude Code 的登录状态。请检查本机登录和网络连接，再重新检测。',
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
        return {
          id: 'claude',
          name: 'Claude Code',
          command: candidate,
          available: true,
          version: stdout.trim(),
          authenticated: true,
          diagnostic: 'CLI 已找到，认证有效；任务使用 CLI 自身配置',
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
      } catch {
        /* Try known user and package-manager locations. */
      }
    }
    return {
      id: 'claude',
      name: 'Claude Code',
      command: this.command,
      available: false,
      reason: '无法启动 Claude Code。请确认本机已安装并能正常运行，再重新检测。',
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
    const args = [
      '-p',
      ...(options.isolateTools
        ? [
            ...(!options.sessionId ? ['--no-session-persistence'] : []),
            '--disable-slash-commands',
            '--setting-sources',
            'user',
            '--settings',
            '{"disableAllHooks":true}',
          ]
        : [options.prompt]),
      ...(options.readOnly
        ? [
            '--tools',
            options.pureText
              ? ''
              : options.isolateTools
              ? options.networkAccess
                ? 'WebSearch,WebFetch'
                : ''
              : 'Read,Grep,Glob',
            '--strict-mcp-config',
            '--mcp-config',
            '{"mcpServers":{}}',
          ]
        : []),
      ...(options.pureText
        ? [
            '--system-prompt',
            '你是小说文字编辑。仅分析用户提供的正文，直接返回所要求的JSON，不写计划、不调用工具。',
          ]
        : []),
      ...(options.schemaPath ? ['--json-schema', readFileSync(options.schemaPath, 'utf8')] : []),
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      options.readOnly ? 'default' : 'acceptEdits',
      ...(options.reasoningEffort ? ['--effort', options.reasoningEffort] : []),
      ...(options.model ? ['--model', options.model] : []),
      ...(options.sessionId ? ['--resume', options.sessionId] : []),
    ];
    const child = spawn(this.command, args, {
      cwd: options.root,
      detached: process.platform !== 'win32',
      env: cliEnvironment(this.command, options.env ?? process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.isolateTools ? options.prompt : undefined);
    return monitorCli(child, options, decodeClaude);
  }
}
