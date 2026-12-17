import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { it, expect } from 'vitest';
import { ProjectService } from '../electron/main/project';
import { AgentHub } from '../electron/main/agents/hub';
import { revisionChoice } from '../electron/main/agents/revision-choice';
import { checkRevisionRequest } from '../electron/main/agents/revision-guard';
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

async function run(choice: 'new' | 'old' | 'bad' | 'tie' | 'risk' | 'changed' | 'writer-keeps') {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'revise-'));
  try {
    const project = new ProjectService('fixture');
    await project.create({ root: path.join(tmp, 'book'), kind: 'novel', title: '试验' });
    await project.writeFile(file, content);
    const hash = hashText(content);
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
              : JSON.stringify({ action: 'write', text: after });
          if (calls.length === 2) {
            expect((await project.readFile(file)).content).toBe(content);
            expect(captured).toEqual([candidate]);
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
      mode: 'polish',
      objective: '请让语气自然。',
      compareRevision: true,
      scope: [file],
      writePaths: [file],
      expectedHashes: { [file]: hash },
      completionCriteria: [],
      passage: { filePath: file, quote: before, hash, start, end: start + before.length },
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
