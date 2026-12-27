import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { it, expect } from 'vitest';
import { ProjectService } from '../electron/main/project';
import { AgentHub } from '../electron/main/agents/hub';
import { revisionChoice } from '../electron/main/agents/revision-choice';
import { checkRevisionRequest, describeRevision } from '../electron/main/agents/revision-guard';
import { hashText } from '../electron/main/utils';
import { isDraftReason } from '../src/shared/backup';
import type { AgentRunRequest } from '../src/shared/types';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter';

const file = 'manuscript/第一章.md';
const before = '旧稿专用句',
  after = '修订专用句';
const content =
  '# 章题\n\n外侧秘密' +
  '甲'.repeat(1200) +
  '<!--隐藏说明-->附近只在这里。' +
  before +
  '。紧接句。' +
  '丙'.repeat(1200) +
  '尾部秘密';
const candidate = content.replace(before, after);

it('通读自修必须整章可见，不能绕过匿名比较、放宽到多章或从选段越界',()=>{
  const base={role:'writer',mode:'reread',scope:[file],writePaths:[file],compareRevision:true,
    contextPack:{items:[{kind:'current-buffer',included:true,content,source:file,hash:hashText(content)}]}} as AgentRunRequest;
  expect(()=>checkRevisionRequest(base)).not.toThrow();
  for (const patch of [{compareRevision:undefined},{compareRevision:false},{passage:{}},{writePaths:[file,'other']},
    {contextPack:undefined},{commentIds:['x']},{historyGrant:[]},{authorReviewId:'old'},{role:'editor'},
    ...[{included:false},{truncated:true},{content:'# 题目'},{hash:'wrong'},{source:'other'}].map(change=>({
      contextPack:{items:[{...base.contextPack!.items[0],...change}]},
    }))])
    expect(()=>checkRevisionRequest({...base,...patch} as AgentRunRequest)).toThrow();
});

it('阅读偏好和能否采用分开交代，左右互换、风险和非胜负票均按实际比较显示', () => {
  const record = {
    leftQuote: '甲', rightQuote: '乙', reason: '读到这里停了一下', stored: true, risk: '', adopt: false,
    originalHash: 'a', candidateHash: 'b', requestHash: 'c',
  };
  for (const contender of ['left', 'right'] as const) {
    const row = { ...record, contender, choice: contender };
    expect(describeRevision({ ...row, adopt: true })).toContain('偏向试改 · 采用试改');
    expect(describeRevision(row)).toContain('两处依据未说明实际差别');
    const risky = describeRevision({ ...row, risk: '前文失联' });
    expect(risky).toContain('偏向试改 · 保留原稿');
    expect(risky).toContain('尚需核对 · 前文失联');
    expect(risky).not.toContain('两处依据未说明实际差别');
    for (const [choice, label] of [
      [contender === 'left' ? 'right' : 'left', '偏向原稿'],
      ['tie', '两稿相当'], ['mixed', '各有所长'], ['neither', '两稿均不可接受'],
    ] as const) {
      const result = describeRevision({ ...row, choice });
      expect(result).toContain(label + ' · 保留原稿');
      expect(result).not.toContain('尚需核对');
    }
  }
});

const wholeDraft = '# 章题\n\n原来。' + before + '。紧接句。';
async function run(choice: 'new' | 'old' | 'bad' | 'tie' | 'risk' | 'changed' | 'writer-keeps', full = false) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'revise-'));
  const source = full ? wholeDraft : content;
  const trial = source.replace(before, after);
  try {
    const project = new ProjectService('fixture');
    await project.create({ root: path.join(tmp, 'book'), kind: 'novel', title: '试验' });
    await project.writeFile(file, source);
    const hash = hashText(source);
    const captured: string[] = [];
    const calls: AdapterRunOptions[] = [];
    const adapter: AgentAdapter = {
      id: 'codex',
      info: async () => ({
        id: 'codex',
        name: 'adapter',
        command: 'test',
        available: true,
        capabilities: {} as never,
      }),
      run(options) {
        calls.push(options);
        const result = async () => {
          let text =
            choice === 'writer-keeps'
              ? JSON.stringify({ action: 'keep', text: '原文合适' })
              : JSON.stringify({ action: 'write', text: full ? trial.split('\n\n')[1] : after });
          if (calls.length === 2) {
            expect((await project.readFile(file)).content).toBe(source);
            expect(captured).toEqual([trial]);
            expect(options.prompt).not.toMatch(/外侧秘密|尾部秘密|隐藏说明|action|上轮建议|读取工具/);
            expect(options.prompt).toContain('紧接句');
            const newLeft = options.prompt.indexOf(after) < options.prompt.indexOf(before);
            const select = (choice !== 'old') === newLeft ? 'left' : 'right';
            if (choice === 'changed') await project.writeFile(file, '作者新改。');
            text = JSON.stringify({
              choice: choice === 'tie' ? 'tie' : select,
              leftQuote: choice === 'bad' ? '根本不存在' : newLeft ? after : before,
              rightQuote: newLeft ? before : after,
              reason: '读感依据',
              risk: choice === 'risk' ? '引入新事实' : '',
            });
          }
          return {
            raw: ['{"type":"turn.completed","usage":{"input_tokens":2,"output_tokens":2}}'],
            exitCode: 0,
            finalMessage: text,
          };
        };
        return { process: {} as never, completed: result() };
      },
    };
    const hub = new AgentHub(tmp, project, [adapter]);
    hub.preserveCandidate = async (edit) => {
      captured.push(edit.after);
    };
    const start = content.indexOf(before);
    const row = await hub.runTask({
      role: 'writer',
      adapterId: 'codex',
      mode: full ? 'reread' : 'polish',
      objective: '请让语气自然。',
      compareRevision: true,
      scope: [file],
      writePaths: [file],
      expectedHashes: { [file]: hash },
      completionCriteria: [],
      passage: full ? undefined : { filePath: file, quote: before, hash, start, end: start + before.length },
    });
    await hub.waitForTask(row.id);
    const record = (await project.state()).agentTasks.find((t) => t.id === row.id)!;
    const saved = (await project.readFile(file)).content;
    return { calls, captured, record, saved };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
it.each(['new', 'old', 'bad', 'tie', 'risk', 'changed', 'writer-keeps'] as const)(
  '整章通读沿用写入前的独立比较，保留整章试稿 · %s',
  async choice => {
    const { calls, record, saved, captured } = await run(choice, true);
    const trial = wholeDraft.replace(before, after);
    expect(calls[0].prompt).toContain('独立取舍');
    expect(calls[0].prompt).toContain(wholeDraft);
    expect(record.writerFormat).toBe('chapter');
    expect(record.appliedSkills).toEqual(['通读改一版']);
    expect(record.state, record.error).toBe(choice === 'new' ? 'completed'
      : ['bad', 'changed'].includes(choice) ? 'failed' : 'kept');
    expect(saved).toBe(choice === 'new' ? trial : choice === 'changed' ? '作者新改。' : wholeDraft);
    expect(captured).toEqual(choice === 'writer-keeps' ? [] : [trial]);
    expect(calls).toHaveLength(choice === 'writer-keeps' ? 1 : 2);
    if (calls.length === 2) {
      expect(calls[1].prompt).not.toContain('独立取舍');
      expect(calls[1].sessionId).toBeUndefined();
      expect(calls[1].readOnly).toBe(true);
    }
  }
);
it.each(['new', 'old', 'bad', 'tie', 'risk', 'changed', 'writer-keeps'] as const)(
  '写入前匿名比较并保留选择依据 · %s',
  async (choice) => {
    const { calls, record, saved, captured } = await run(choice);
    if (choice === 'writer-keeps') {
      expect(record.state, record.error).toBe('kept');
      expect(calls).toHaveLength(1);
      expect(captured).toHaveLength(0);
      return;
    }
    expect(calls).toHaveLength(2);
    expect(calls[0].root).not.toBe(calls[1].root);
    expect(calls[1].sessionId).toBeUndefined();
    expect(calls[1].readOnly).toBe(true);
    expect(record.calls?.map((s) => s.phase)).toEqual(['写作交付', '匿名比较']);
    expect(record.usage?.outputTokens).toBe(4);
    if (choice === 'bad' || choice === 'changed') {
      expect(record.state, record.error).toBe('failed');
      expect(record.revisionVerdict).toBeUndefined();
      expect(saved).toBe(choice === 'bad' ? content : '作者新改。');
      return;
    }
    expect(record.state, record.error).toBe(choice === 'new' ? 'completed' : 'kept');
    expect(record.revisionVerdict).toMatchObject({
      originalHash: hashText(content),
      candidateHash: hashText(candidate),
      reason: '读感依据',
      adopt: choice === 'new',
      stored: true,
    });
    expect(saved).toBe(choice === 'new' ? candidate : content);
  }
);
it('没有区分两稿的依据不覆盖，多章、开篇与未获授权任务不允许借此增发请求', () => {
  const c = revisionChoice('左边相同', '右边相同', '目标', true);
  expect(
    c.parse(
      JSON.stringify({ choice: 'left', leftQuote: '相同', rightQuote: '相同', reason: '看法', risk: '' })
    ).adopt
  ).toBe(false);
  for (const input of [
    { role: 'writer', mode: 'continue', writePaths: [file] },
    { role: 'writer', mode: 'revise', writePaths: [file, 'other'] },
    { role: 'editor' },
  ]) {
    expect(() => checkRevisionRequest({ ...input, compareRevision: true } as AgentRunRequest)).toThrow(
      '单章'
    );
  }
  expect(isDraftReason('revision-candidate')).toBe(false);
});

it('比较给左右稿各自编号，按收到的稿件取证，交换顺序不改变采用规则', () => {
  const first = '# 标题\n\n两边都有。\r\n原句带引号“乙”。\nR2';
  const second = '# 标题\n\n两边都有。\n换句带括号（丙）。\nL2';
  const make = (leftQuote: string, rightQuote: string, choice = 'right') =>
    JSON.stringify({ leftQuote, rightQuote, choice, risk: '', reason: '具体阅读感受' });
  for (const flip of [false, true]) {
    const c = revisionChoice(first, second, 'R9 只是设定', flip);
    expect(c.prompt).toContain('〔L1〕两边都有。');
    expect(c.prompt).not.toContain('〔L1〕#');
    const { adopt, vote } = c.parse(make('L2', 'R2', c.contender));
    expect(adopt).toBe(true);
    expect(vote.leftQuote).toBe(flip ? '换句带括号（丙）。' : '原句带引号“乙”。');
    expect(vote.rightQuote).toBe(flip ? '原句带引号“乙”。' : '换句带括号（丙）。');
    expect(c.parse(make('L1', 'R1', c.contender)).adopt).toBe(false);
    for (const [l, r] of [
      ['R2', 'L2'],
      ['L02', 'R2'],
      ['L1', 'R9'],
      ['L0', 'R1'],
    ]) {
      expect(() => c.parse(make(l, r))).toThrow('引文');
    }
  }
});
