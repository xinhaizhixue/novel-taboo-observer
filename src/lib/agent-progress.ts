import { readingPaths } from '../shared/review-state';
import { chapterLabel } from './format';
import type { AgentEvent, AgentTaskRecord, ReviewReport } from '../shared/types';

export function sortAgentTasksForDisplay(records: readonly AgentTaskRecord[]) {
  const order = (task: AgentTaskRecord) => task.state === 'running' || task.state === 'queued' ? 0 : 1;
  const stamp = (task: AgentTaskRecord) => task.endedAt ?? task.startedAt;
  return records.slice().sort((a, b) => order(a) - order(b) || stamp(b).localeCompare(stamp(a)));
}

export function agentEventText(events: AgentEvent[]) {
  for (const event of [...events].reverse()) {
    if (event.type === 'raw') {
      const rawText = typeof event.payload === 'string' ? event.payload : '';
      if (/failed to refresh available models:\s*timeout waiting for child process to exit/i.test(rawText))
        return '暂时没有取到模型列表，正在继续等待助手回复。';
      if (event.payload && !Array.isArray(event.payload) && typeof event.payload === 'object') {
        const payload = event.payload as Record<string, unknown>;
        const rawType = String(payload.type ?? '');
        if (rawType === 'system' && payload.subtype === 'thinking_tokens')
          return '模型正在分析正文，尚未返回结论。';
        if (rawType === 'thread.started') return '已连接助手，等待回复…';
        if (rawType === 'turn.started') return '已发送本轮材料，等待助手回复…';
      }
      continue;
    }
    if (!['message', 'command', 'error'].includes(event.type)) continue;
    if (typeof event.payload === 'string') return event.payload;
    if (!event.payload || Array.isArray(event.payload) || typeof event.payload !== 'object') continue;
    const payload = event.payload as Record<string, unknown>;
    const item =
      payload.item && typeof payload.item === 'object' && !Array.isArray(payload.item)
        ? (payload.item as Record<string, unknown>)
        : undefined;
    if (typeof item?.text === 'string') return item.text;
    if (item?.type === 'command_execution' && typeof item.command === 'string')
      return `${item.status === 'in_progress' ? '正在执行' : '已执行'}：${item.command.slice(0, 140)}`;
    if (typeof payload.message === 'string') return payload.message;
    if (typeof payload.error === 'string') return payload.error;
    const message = payload.message;
    if (message && typeof message === 'object' && !Array.isArray(message)) {
      const content = (message as Record<string, unknown>).content;
      if (!Array.isArray(content)) continue;
      const blocks = content.filter(
        (block): block is Record<string, unknown> =>
          Boolean(block) && typeof block === 'object' && !Array.isArray(block)
      );
      const text = blocks
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim();
      if (text) return text;
      const tool = blocks.find((block) => block.type === 'tool_use' && typeof block.name === 'string');
      if (tool) return `正在调用 ${tool.name}…`;
      if (blocks.some((block) => block.type === 'thinking')) return '模型正在分析正文，尚未返回结论。';
    }
  }
  return undefined;
}

export function readingTarget(record: AgentTaskRecord, report?: ReviewReport) {
  const names = report && readingPaths(report);
  return names?.length
    ? names.map(chapterLabel).join('、')
    : chapterLabel(report?.primaryFile || record.scope?.[0] || '');
}
export function readingTitle(record: AgentTaskRecord, report?: ReviewReport) {
  if (record.reusedReadingId || report?.reusedReadingId) return '资料复核';
  if (record.observation === 'explain') return '意见解释';
  if (record.readingLens) return record.readingLens === 'reader' ? '读者试读' : '编辑试读';
  if (record.readingQuestion) return '选段提问';
  if (record.checkedWriterId && record.observation === 'selection') return '改动附近';
  if (record.observation === 'selection') return '选段检查';
  if (record.observation === 'automatic') return '随写检查';
  if (report?.batchId) return '分组审阅';
  if (report?.scope === 'sequence') return '联合审读';
  return report?.sourceWriterTaskId ? '交付复查' : '本章精读';
}
export function readingProgress(record: AgentTaskRecord, report?: ReviewReport) {
  const titles = readingTarget(record, report);
  if (record.state === 'queued') return '等待开始 · ' + titles;
  if (record.reusedReadingId) return '沿用同稿首读 · 正在复核资料与证据 · ' + titles;
  if (record.observation === 'explain') return '正在解释意见 · ' + titles;
  if (record.readingLens) return readingTitle(record) + ' · 正在读本章，未核对前文 · ' + titles;
  if (record.readingQuestion) return '正在回答选段问题 · ' + titles;
  if (record.checkedWriterId && record.observation === 'selection') return '正在检查改动附近 · ' + titles;
  if (record.observation === 'selection') return '正在检查选段 · ' + titles;
  if (record.observation === 'automatic') return '正在检查改动 · ' + titles;
  return (
    (report ? (report.coldReading ? '第 2 遍 · 核对资料与证据' : '第 1 遍 · 独立阅读') : '正在检查') +
    ' · ' +
    titles
  );
}
