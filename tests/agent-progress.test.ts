import { initialReplyTimeout, progressForAuthor, reconnectGrace } from '../electron/main/agents/run-files.js';
import { describe, expect, it } from 'vitest';
import { agentEventText, readingProgress, readingTitle } from '../src/lib/agent-progress.js';
import type { AgentEvent, AgentTaskRecord } from '../src/shared/types.js';

const event = (type: AgentEvent['type'], payload: AgentEvent['payload']): AgentEvent => ({ type, payload, taskId: 'review-task', at: '2026-09-20T00:00:00Z' });

describe('会话面板中的真实 Agent 进度', () => {
  it('交稿后的整章试读、编辑试读与选段检查按实际范围显示', () => {
    const run = { observation: 'selection', state: 'running', scope: ['manuscript/第一章.md'] } as AgentTaskRecord;
    const delivered = { ...run, checkedWriterId: 'writer' };
    const reader = { ...delivered, readingLens: 'reader' } as const;
    expect(readingTitle(reader)).toBe('读者试读');
    expect(readingProgress(reader)).toContain('正在读本章，未核对前文');
    expect(readingTitle({ ...run, readingLens: 'editor' })).toBe('编辑试读');
    expect(readingTitle(run)).toBe('选段检查');
    expect(readingTitle(delivered)).toBe('改动附近');
    expect(readingProgress(delivered)).toContain('检查改动附近');
  });

  it('Claude 已返回分析进度时显示分析中，不泄露推理文本', () => {
    expect(agentEventText([event('raw', { type: 'system', subtype: 'thinking_tokens', thinking: '不应显示的内部推理' })])).toBe('模型正在分析正文，尚未返回结论。');
    expect(agentEventText([event('message', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '不应显示的内部推理' }] } })])).toBe('模型正在分析正文，尚未返回结论。');
  });

  it('显示 Claude 的公开消息或工具进度，后到的诊断不盖掉已有进展', () => {
    const progress = event('message', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '内部推理' }, { type: 'text', text: '已读完正文，正在核对人物位置。' }] } });
    expect(agentEventText([progress, event('raw', { type: 'system', subtype: 'diagnostic' })])).toBe('已读完正文，正在核对人物位置。');
    expect(agentEventText([event('message', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'manuscript/第10章.md' } }] } })])).toBe('正在调用 Read…');
  });

  it('保留 Codex 命令进度、跨遍审阅提示和最新错误', () => {
    const command = event('command', { item: { type: 'command_execution', command: 'read chapter', status: 'in_progress' } });
    expect(agentEventText([command])).toBe('正在执行：read chapter');
    expect(agentEventText([command, event('message', '第一遍正文阅读已保存，开始第二遍上下文审查。')])).toBe('第一遍正文阅读已保存，开始第二遍上下文审查。');
    expect(agentEventText([command, event('error', { error: '连接失败' })])).toBe('连接失败');
  });
});

it('深入写作时作者能看到确切的等待上限', () => {
  const log: AgentEvent[] = [];
  const ms = initialReplyTimeout({ role: 'writer', reasoningEffort: 'high' });
  expect(ms).toBe(18 * 60_000);
  expect(initialReplyTimeout({ role: 'writer', reasoningEffort: 'xhigh' })).toBe(ms);
  expect(initialReplyTimeout({ role: 'writer', reasoningEffort: 'medium' })).toBe(300_000);
  expect(initialReplyTimeout({ role: 'observer', reasoningEffort: 'high' })).toBe(300_000);
  progressForAuthor('writer', (e) => log.push(e), ms)(event('raw', { type: 'turn.started' }));
  expect(log.at(-1)?.payload).toContain('18 分钟');
});

it('深入写作遇到明确重连才延长一次，显示总等待上限而非从现在计时', () => {
  const log: AgentEvent[] = [];
  const w = {role:'writer',reasoningEffort:'high'} as const;
  const grace = reconnectGrace(w);
  expect(grace).toBe(480_000);
  expect(reconnectGrace({...w,reasoningEffort:'xhigh'})).toBe(grace);
  expect(reconnectGrace({...w,role:'observer'})).toBe(0);
  expect(reconnectGrace({...w,reasoningEffort:'medium'})).toBe(0);
  const publish = progressForAuthor('s',e=>log.push(e),initialReplyTimeout(w),grace);
  publish(event('raw',{type:'turn.started'}));
  expect(log[0].payload).toMatch(/18 分钟.*8 分钟/);
  publish(event('error',{type:'error',message:'Reconnecting... 2/5 private'}));
  expect(log[1].payload).toContain('从发出请求起最多等待 26 分钟');
  expect(JSON.stringify(log)).not.toContain('private');
});
it('多章精读两遍各自等待首次答复，单章只有手动深入复核才等十分钟', () => {
  const reader = { role: 'observer', reasoningEffort: 'high' } as const;
  const ms = initialReplyTimeout(reader, 'sequence');
  expect(ms).toBe(600_000);
  expect(initialReplyTimeout({ ...reader, reasoningEffort: 'xhigh' }, 'sequence')).toBe(ms);
  expect(initialReplyTimeout({ ...reader, reasoningEffort: 'medium' }, 'sequence')).toBe(180_000);
  expect(initialReplyTimeout(reader, 'chapter')).toBe(300_000);
  expect(initialReplyTimeout(reader, 'chapter', true)).toBe(600_000);
  expect(initialReplyTimeout({...reader, reasoningEffort:'xhigh'}, 'chapter', true)).toBe(600_000);
  expect(initialReplyTimeout({...reader, reasoningEffort:'medium'}, 'chapter', true)).toBe(180_000);
  expect(initialReplyTimeout({...reader, role:'editor'}, 'chapter', true)).toBe(300_000);
  expect(initialReplyTimeout(reader)).toBe(300_000);
  expect(initialReplyTimeout({ ...reader, role: 'editor' }, 'sequence')).toBe(300_000);
  const log: AgentEvent[] = [];
  progressForAuthor('audit', e => log.push(e), ms)(event('raw', { type: 'turn.started' }));
  expect(log.at(-1)?.payload).toContain('10 分钟');
});

it('深入推演全书方向可能一次交回多条路，单章建议与其他任务保持原时限', () => {
  const full = {role:'architect', navigationScope:'work'} as const;
  const ms = initialReplyTimeout({...full,reasoningEffort:'high'});
  expect(ms).toBe(600_000);
  expect(initialReplyTimeout({...full,reasoningEffort:'xhigh'})).toBe(ms);
  expect(initialReplyTimeout({...full,reasoningEffort:'medium'})).toBe(180_000);
  expect(initialReplyTimeout({role:'architect',reasoningEffort:'high'})).toBe(300_000);
  expect(initialReplyTimeout({...full,role:'navigator',reasoningEffort:'high'})).toBe(300_000);
  const log: AgentEvent[] = [];
  progressForAuthor('route',e=>log.push(e),ms)(event('raw',{type:'turn.started'}));
  expect(log.at(-1)?.payload).toContain('10 分钟');
});

it('首次等待按实际推理强度设置。作者看到的是本轮上限，重连时不泄漏服务原话', () => {
  const ms = initialReplyTimeout({ role: 'canon-keeper', reasoningEffort: 'high' });
  expect(ms).toBe(300000);
  expect(initialReplyTimeout({ role: 'writer', reasoningEffort: 'low' })).toBe(ms);
  expect(initialReplyTimeout({ role: 'style-coach', reasoningEffort: 'low' })).toBe(180000);
  const log: AgentEvent[] = [];
  const trace = progressForAuthor('my', (e) => log.push(e), ms);
  trace(event('raw', { type: 'turn.started' }));
  expect(log.at(-1)?.payload).toContain('5 分钟');
  const reconnect = event('error', { type: 'error', message: 'Reconnecting... 1/5 private-provider' });
  trace(reconnect);
  trace(reconnect);
  expect(log).toHaveLength(2);
  expect(log.at(-1)?.payload).toContain('重连');
  expect(log.at(-1)?.payload).toContain('5 分钟');
  trace(event('message', { type: 'item.completed', item: { type: 'agent_message', text: 'private-body' } }));
  trace(reconnect);
  expect(log.at(-1)?.payload).not.toContain('5 分钟');
  trace(event('error', { type: 'turn.failed' }));
  expect(log.at(-1)?.payload).toContain('中断');
  expect(JSON.stringify(log)).not.toContain('private');
});
