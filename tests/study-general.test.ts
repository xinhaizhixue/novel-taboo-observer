import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it, expect, afterEach } from 'vitest';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter';
import { revisionChoice } from '../electron/main/agents/revision-choice';
import { WritingWorkshop } from '../electron/main/study/workshop';
import { Notebooks } from '../electron/main/study/notebooks';
import { hashText } from '../electron/main/utils';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const intent = '【试写】X 题目\n【要求】改动文字\n【资料】外部资料甲\n【前文】前文乙\n【原稿】前缀原文后缀';
const local = intent + '\n【选段】原文\n【写法】润色';
async function fixture(reply: (n: number, prompt: string) => string, source = local) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'general-'));
  roots.push(base);
  const calls: AdapterRunOptions[] = [];
  const adapter: AgentAdapter = {
    id: 'codex',
    info: async () => ({
      id: 'codex',
      name: 'test',
      command: 'test',
      available: true,
      capabilities: {} as never,
    }),
    run(input) {
      calls.push(input);
      const finalMessage = reply(calls.length, input.prompt);
      return {
        process: {} as never,
        completed: Promise.resolve({
          exitCode: 0,
          raw: ['{"type":"turn.completed","usage":{"input_tokens":4,"output_tokens":5}}'],
          finalMessage,
        }),
      };
    },
  };
  const service = new WritingWorkshop(new Notebooks(base), adapter);
  const { book } = await service.register('测试', source);
  const launch = async (
    method: 'A' | 'B' | 'D' | 'noLookup' | 'noMemory' | 'noPreference',
    retry = false
  ) => {
    await service.start({
      id: book!.id,
      method,
      observer: true,
      model: 'mock',
      effort: 'medium',
      numbers: ['X'],
      retry,
    });
    await service.idle();
    return (await service.state()).book!.items[0].attempts.at(-1)!;
  };
  return { calls, launch };
}
const vote = (left: string, right: string, choice = 'left', risk = '') =>
  JSON.stringify({ leftQuote: left, rightQuote: right, reason: '比较', choice, risk });
const review = JSON.stringify({ revise: true, reading: '测试建议' });
it('通用直写只有一次并且不带前文或资料', async () => {
  const { calls, launch } = await fixture(() => '替换');
  const run = await launch('A');
  expect(run.state).toBe('completed');
  expect(calls).toHaveLength(1);
  expect(calls[0].prompt).toContain('前缀原文后缀');
  expect(calls[0].prompt).not.toMatch(/外部资料甲|前文乙|Skill|叙舟/);
  expect(run.steps[0].text).toBe('# 第2章\n\n前缀替换后缀');
});
it('独立通读及试改仍只写选段，含所有原始资料，核实定稿、取舍与用量', async () => {
  const { calls, launch } = await fixture((n, prompt) => {
    if (n !== 4) return ['新选段', review, '再修改'][n - 1];
    return prompt.indexOf('新选段') < prompt.indexOf('再修改')
      ? vote('新选段', '再修改', 'right')
      : vote('再修改', '新选段');
  });
  const run = await launch('B');
  expect(run.state, run.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(new Set(calls.map((c) => c.root)).size).toBe(4);
  for (const call of calls) {
    expect(call.prompt).toContain('外部资料甲');
    expect(call.prompt).toContain('前文乙');
    expect(call.prompt).not.toMatch(/叙舟|Skill|通用组/);
    expect(call).toMatchObject({
      model: 'mock',
      reasoningEffort: 'medium',
      networkAccess: false,
      isolateTools: true,
      ignoreUserConfig: true,
      readOnly: true,
    });
    expect(call.sessionId).toBeUndefined();
  }
  expect(calls[3].prompt).not.toContain('测试建议');
  expect(run.finalHash).toBe(hashText('# 第2章\n\n前缀再修改后缀'));
  expect(run.steps[1].reviewedHash).toBe(run.steps[0].hash);
  expect(run.steps[3].reviewedHash).toBe(run.finalHash);
  expect(run.steps[3].comparison?.adopt).toBe(true);
  expect(run.steps[0].copy).not.toBe(run.steps[2].copy);
  expect(run.steps.every((s) => s.task.usage?.outputTokens === 5)).toBe(true);
});
it('引文错误不授奖，重试复用初稿、审读与试改，不再生成一遍', async () => {
  const { calls, launch } = await fixture(
    (n) => ['初稿', review, '修改', vote('虚构', '原文'), vote('前缀', '前缀', 'tie')][n - 1],
    intent
  );
  const original = await launch('B');
  expect(original.state).toBe('failed');
  expect(original.steps[3].task.usage?.inputTokens).toBe(4);
  const run = await launch('B', true);
  expect(run.state, run.problem).toBe('completed');
  expect(calls).toHaveLength(5);
  expect(calls[4].prompt).toBe(calls[3].prompt);
  expect(run.steps.filter((s) => s.inherited)).toHaveLength(3);
  expect(run.finalHash).toBe(original.steps[0].hash);
  expect(run.steps[0].text).toBe('# 第2章\n\n前缀原文后缀\n\n初稿');
  expect(run.steps[2].text).toBe('# 第2章\n\n前缀原文后缀\n\n修改');
});
it('可不改，只有原稿的有效审读，没有虚构复查', async () => {
  const { calls, launch } = await fixture((n) =>
    n === 1 ? '原文' : JSON.stringify({ revise: false, reading: '合适' })
  );
  const run = await launch('B');
  expect(run.state).toBe('completed');
  expect(calls).toHaveLength(2);
  expect(run.finalHash).toBe(run.steps[1].reviewedHash);
});
it.each([true, false])('随机交换后仍然只接受有明确收益且无风险的修改 %s', (flip) => {
  const check = revisionChoice('初', '改', '原始资料', flip);
  const pos = flip ? 'left' : 'right';
  const v = (choice: string, risk = '') => vote(flip ? '改' : '初', flip ? '初' : '改', choice, risk);
  expect(check.parse(v(pos)).adopt).toBe(true);
  expect(check.parse(v(pos, '遗漏')).adopt).toBe(false);
  for (const x of ['mixed', 'tie', 'neither', flip ? 'right' : 'left'])
    expect(check.parse(v(x)).adopt).toBe(false);
  expect(() => check.parse(vote('缺', '失'))).toThrow();
});

it('同一长篇原件，双方都有一次点选前文的机会，并可另测关闭主动检索的初稿', async () => {
  const history = Array.from(
    { length: 51 },
    (_, i) =>
      '【前文】' +
      (i === 1 ? '远处特写甲。' : i === 50 ? '停笔处乙。' : '材料' + (i + 1) + '。') +
      '日常'.repeat(260)
  ).join('\n');
  const prompt = '【试写】X 长篇\n【要求】往下写\n【资料】共同设定原文。\n' + history;
  const b = await fixture(
    (n) =>
      [
        '{"terms":["远处特写"],"chapters":[2],"order":"first"}',
        '通用测试结果。',
        '{"revise":false,"reading":"保留。"}',
      ][n - 1],
    prompt
  );
  const d = await fixture(
    (_, question) =>
      question.includes('这里只点要看的内容')
        ? '{"terms":["远处特写"],"chapters":[2],"order":"first"}'
        : '{"action":"write","text":"写作测试结果。"}',
    prompt
  );
  const runB = await b.launch('B');
  const runD = await d.launch('D');
  expect(runB.state, runB.problem).toBe('completed');
  expect(runD.state, runD.problem).toBe('completed');
  expect(b.calls).toHaveLength(3);
  expect(d.calls).toHaveLength(2);
  for (const calls of [b.calls, d.calls]) {
    expect(calls[0].prompt).toContain('1–51');
    expect(calls[1].prompt).toContain('共同设定原文');
    expect(calls[1].prompt).toContain('远处特写甲');
    expect(calls[1].prompt).toContain('停笔处乙');
  }
  expect(runB.steps[0].task.historyReading?.pages).toEqual(runD.steps[0].task.historyReading?.pages);
  const ablation = await d.launch('noLookup');
  expect(ablation.state, ablation.problem).toBe('completed');
  expect(d.calls).toHaveLength(3);
  expect(d.calls[2].prompt).not.toContain('远处特写甲');
}, 20000);

it('两组共享确认过的写法和原句。删除一项记忆的对照仍保留其余材料，隔离副本互不继承', async () => {
  const brief =
    '【试写】X 书名\n【要求】写程雪取物\n【本书偏好】让动作带出人物的迟疑。\n【前文】钥匙落在小仓库了。\n【原句记录】1｜知情范围｜程雪｜当晚｜程雪｜小田\n钥匙落在小仓库了。\n仓管只告诉了一个人。';
  const d = await fixture(() => JSON.stringify({ action: 'write', text: '测试交稿。' }), brief);
  for (const method of ['D', 'noPreference', 'noMemory'] as const) {
    const result = await d.launch(method);
    expect(result.state, result.problem).toBe('completed');
  }
  const b = await fixture((n) => (n === 1 ? '通用交稿。' : '{"revise":false,"reading":"保留"}'), brief);
  expect((await b.launch('B')).state).toBe('completed');
  for (const call of [...b.calls, d.calls[0]]) {
    expect(call.prompt).toContain('动作带出人物的迟疑');
    expect(call.prompt).toContain('只告诉了一个人');
    expect(call.prompt).toContain('此时不知情 · 小田');
  }
  expect(d.calls[1].prompt).not.toContain('动作带出人物的迟疑');
  expect(d.calls[1].prompt).toContain('此时不知情 · 小田');
  expect(d.calls[2].prompt).toContain('动作带出人物的迟疑');
  expect(d.calls[2].prompt).not.toContain('只告诉了一个人');
  for (const c of d.calls) expect(c.prompt).toContain('钥匙落在小仓库了。');
});
