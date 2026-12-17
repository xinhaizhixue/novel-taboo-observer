import { expect, it } from 'vitest';
import { classifyOutcome, adapterFailure } from '../electron/main/agents/outcome.js';
import type { AgentTaskRecord } from '../src/shared/types.js';

const path = 'manuscript/一.md',
  outside = 'manuscript/二.md';
const endHashes = { [path]: 'delivered', [outside]: 'other' };

it.each([0, 1, 143, 124])('即使退出码为 %d，未能确认的修改仍要优先提示核对，错误不能直接诱导重试', (exit) => {
  const record = {
    changedFiles: [path, outside],
    state: 'running',
    deliveryHashes: { [path]: 'delivered' },
  } as AgentTaskRecord;
  classifyOutcome(record, [path], endHashes, exit, ['账号原文 unauthorized']);
  expect(record.state).toBe('awaiting-author');
  expect(record.error).toContain('无法确认');
  expect(record.error).not.toMatch(/重试|账号原文/);
  expect(record.changedFiles).toEqual([path, outside]);
});
it.each([0, 143])('交付后发现当前版本变化，即使同一章变化已有作者归因也保留两稿入口 %d', (exit) => {
  const record = {
    changedFiles: [],
    state: 'running',
    deliveryHashes: { [path]: 'before-external-edit' },
  } as unknown as AgentTaskRecord;
  classifyOutcome(record, [path], endHashes, exit, []);
  expect(record.state).toBe('awaiting-author');
  expect(record.changedFiles).toEqual([path]);
});
it('已确认的交付正常完成，普通失败按可操作原因提示，不在日志消息中回显原文', () => {
  const record = {
    changedFiles: [path],
    state: 'running',
    deliveryHashes: { [path]: 'delivered' },
  } as AgentTaskRecord;
  classifyOutcome(record, [path], endHashes, 0, []);
  expect(record.state).toBe('completed');
  expect(adapterFailure(2, ['对话内容 loan', 'authentication denied'])).toContain('尚未登录');
  expect(adapterFailure(2, ['对话内容 loan', 'unused'])).not.toContain('loan');
  expect(adapterFailure(2, ['connection reset'])).toContain('连接中断');
});

it.each(['kept','needs-input'] as const)('模型提出 %s 但检测到来源不明的改动、模型失败或停止，先处理异常',advice=>{
 const attempt=(exit:number,changedFiles:string[])=>{
  const record={state:'running',changedFiles} as AgentTaskRecord;
  classifyOutcome(record,[path],endHashes,exit,[],advice);
  return record.state;
 };
 expect(attempt(0,[path])).toBe('awaiting-author');
 expect(attempt(1,[])).toBe('failed');
 expect(attempt(143,[])).toBe('cancelled');
 expect(attempt(0,[])).toBe(advice);
});

it('区分尚未拿到正文答复和中途停滞，超时时不猜登录失效，也不显示原始返回', () => {
  const error = adapterFailure(124, [
    '连接内部信息',
    'Agent 启动超过 300 秒仍没有模型输出，正在停止本次任务。',
  ]);
  expect(error).toContain('5 分钟');
  expect(error).toContain('尚未收到');
  expect(error).not.toMatch(/连接内部信息|登录状态/);
  expect(adapterFailure(124, ['助手已连续 600 秒没有新进展，正在停止本次任务。'])).toContain('没有新进展');
});
