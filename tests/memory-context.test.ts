import { expect, it } from 'vitest';
import { memoryContext } from '../electron/main/agents/memory-context';
import { feedbackForPrompt, includedFeedback } from '../electron/main/agents/author-memory';
import { addAuthorContextNote } from '../src/lib/context-pack';
import { editingTask } from '../src/shared/creative-actions';
import type { ProjectState, AgentTaskRecord } from '../src/shared/types';
function state() {
  const comments = Array.from({ length: 53 }, (_, i) => ({
    id: 'c-' + i,
    summary: '旧审阅',
    anchor: { quote: '选择 ' + i, filePath: 'manuscript/1.md' },
    status: 'intentional',
    messages: [
      {
        id: 'r-' + i,
        source: 'author',
        intent: 'decision',
        body: i >= 25 ? '接受建议' : '我想留白 ' + i,
        hasReason: i < 25,
        createdAt: new Date(i * 1000).toISOString(),
      },
    ],
  }));
  return { comments, manifest: { activeWorkId: 'one', projectId: 'p' } } as unknown as ProjectState;
}
const request = { task: '整理', role: 'memory-curator' as const };
it('先排除流程按钮再截取最近二十个独立决定，作者补充不计入支持数', () => {
  const project = state();
  const pack = memoryContext(project, request, 28000);
  const sources = includedFeedback(pack);
  expect(sources).toHaveLength(20);
  expect(sources[0].id).toBe('c-24');
  const updated = addAuthorContextNote(pack, '这项习惯只看对话', 'added').pack;
  updated.items[1].included = false;
  const next = memoryContext(project, request, 28000, updated);
  expect(includedFeedback(next)).toHaveLength(19);
  expect(next.items.find((row) => row.kind === 'author-note')?.content).toBe('这项习惯只看对话');
  expect(includedFeedback(next).some((row) => row.id === 'c-23')).toBe(false);
  expect(next.inputHash).not.toBe(pack.inputHash);
  expect(next.characters).toBe(
    feedbackForPrompt(next).reduce((total, text) => total + text.length, 0) + '这项习惯只看对话'.length
  );
});
it('预览后新增或变动的解释不自动发送，换作品不带上轮手记。超预算不切断理由', () => {
  const project = state();
  const old = addAuthorContextNote(memoryContext(project, request, 28000), '只对老书说', 'a').pack;
  project.comments[24].messages[0].body = '另一个理由';
  project.comments[25].messages[0].hasReason = true;
  project.comments[25].messages[0].body = '刚刚才写的理由';
  const next = memoryContext(project, request, 28000, old);
  expect(includedFeedback(next)).toHaveLength(18);
  expect(includedFeedback(next).every((row) => !['c-24', 'c-25'].includes(row.id))).toBe(true);
  project.manifest.activeWorkId = 'two';
  const other = memoryContext(project, request, 300, old);
  expect(JSON.stringify(other)).not.toContain('只对老书说');
  expect(other.characters).toBeLessThanOrEqual(300);
  expect(other.gaps.join('')).toContain('超过材料上限');
  expect(includedFeedback(other)[0].id).toBe('c-25');
});
it('只读研究不锁文件，授权写资料与写小说都只锁各自文件', () => {
  const run = {
    role: 'researcher',
    state: 'running',
    scope: ['research'],
    readPaths: ['manuscript/1.md'],
  } as AgentTaskRecord;
  expect(editingTask([run], 'research/1.md')).toBeUndefined();
  run.writePaths = ['research/1.md'];
  expect(editingTask([run], 'research/1.md')).toBe(run);
  expect(editingTask([run], 'research/2.md')).toBeUndefined();
  expect(editingTask([run], 'manuscript/1.md')).toBeUndefined();
  expect(
    editingTask([{ ...run, role: 'writer', scope: ['manuscript'], writePaths: undefined }], 'manuscript/1.md')
  ).toBeTruthy();
});

it('复查之后原始取舍仍准确关联做决定时的原句，历史记录也不会套在新句上', () => {
  const project = state();
  const byId = (id: string) =>
    includedFeedback(memoryContext(project, request, 28000)).find((row) => row.id === id);
  const item = project.comments[24];
  item.originalQuote = '最早讨论的句子';
  item.anchor.quote = '新稿另一句';
  item.status = 'partial';
  expect(byId(item.id)?.anchor.quote).toBe('最早讨论的句子');
  Object.assign(item.messages[0], { decisionQuote: '作者第二次作决定时读到的句子' });
  expect(byId(item.id)?.anchor.quote).toBe('作者第二次作决定时读到的句子');
});

import { taskPrompt } from '../electron/main/agents/prompts';
import { acceptStyleResult } from '../electron/main/agents/structured-result';
import { planAttempt } from '../electron/main/agents/attempt-plan';

function sourcePlan() {
  const pack = memoryContext(state(), request, 28000);
  pack.items.forEach((item, i) => {
    item.included = i === 1 || i === 4;
  });
  const input = {
    adapterId: 'codex' as const,
    role: 'memory-curator' as const,
    scope: [],
    objective: '整理',
    contextPack: pack,
    completionCriteria: [],
  };
  const prompt = taskPrompt(input);
  const { schema, record } = planAttempt({
    id: 'read',
    input,
    prompt,
    startHashes: {},
    writable: false,
    structured: 'style',
  });
  const read = (evidence: string[] | null) => {
    record.finalMessage = JSON.stringify({
      summary: evidence ? '重复选择支持一条' : '两处没有共同要求',
      rules: evidence ? [{ category: 'voice', text: '只适用于停顿', evidence }] : [],
    });
    acceptStyleResult(input, record);
    return record;
  };
  return { prompt, schema, read };
}
it('每一份实际发送的取舍只有一个当轮代号，提示、允许值及保存的两端引用一致', () => {
  const { prompt, schema, read } = sourcePlan();
  expect(prompt).not.toMatch(/c-24|r-24|c-23|r-23|r-20|c-20|我想留白 24/);
  expect(prompt).toContain('我想留白 23');
  expect(prompt).toContain('我想留白 20');
  expect(prompt).toContain('"evidenceId":"F1"');
  expect(prompt).toContain('"evidenceId":"F2"');
  expect(schema).toMatchObject({
    properties: { rules: { items: { properties: { evidence: { items: { enum: ['F1', 'F2'] } } } } } },
  });
  const run = read(['F2', 'F1']);
  expect(prompt).toContain('旧事留在依据里');
  expect(prompt).toContain('不泛化为全书习惯');
  expect(run.promptVersion).toContain('preferences-2');
  expect(run.promptDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(run.styleProposals).toEqual([
    {
      category: 'voice',
      text: '只适用于停顿',
      feedback: [
        { commentId: 'c-20', messageId: 'r-20' },
        { commentId: 'c-23', messageId: 'r-23' },
      ],
    },
  ]);
  expect(run.finalMessage).toContain('1 条');
});
it.each([
  ['r-23', 'r-20'],
  ['c-23', 'c-20'],
  ['F1', 'F1'],
  ['F1', 'F3'],
  ['F1', 'F2', 'F3'],
])('不能定位的偏好建议不能显示已交付或声称作者没有偏好。错误引文 %s %s', (...refs) => {
  expect(() => sourcePlan().read(refs)).toThrow(/依据|对应|引用/);
});
it('明确没有共同偏好是有效的只读结果，保留原因，不声称证据校验失败', () => {
  const record = sourcePlan().read(null);
  expect(record.styleProposals).toEqual([]);
  expect(record.finalMessage).toContain('两处没有共同要求');
  expect(record.finalMessage).not.toMatch(/引用失败|没有足够独立|请重试/);
});

it('旧版矛盾回执只陈述已知结果，不篡改原记录或其他角色答复', async () => {
  const { savedAdvice } = await import('../src/shared/author-decisions');
  const finalMessage = '建议按两处选择提炼。没有足够独立的反馈支持新规则，本轮没有录入。';
  const record = { role: 'memory-curator' as const, finalMessage, styleProposals: [] };
  expect(savedAdvice(record)).toContain('这次没有保存偏好候选');
  expect(savedAdvice(record)).not.toContain('没有足够独立');
  expect(record.finalMessage).toBe(finalMessage);
  expect(savedAdvice({ ...record, role: 'writer' })).toBe(finalMessage);
});

it('临时编号只给引用字段。人名和赛车术语来自原句时不会被误判', async () => {
  const { readablePreference } = await import('../src/shared/preference-scope');
  const { prompt } = sourcePlan();
  expect(prompt).toMatch(/text.*一两句/);
  expect(prompt).toMatch(/编号.*只.*evidence/);
  const old = {
    id: 'suggestion-1',
    proposedBy: 'job',
    status: 'candidate' as const,
    text: '她只说动词。F1保留口音，F2也如此。',
    evidence: ['一', '二'],
  };
  expect(readablePreference(old)).toBe(false);
  expect(readablePreference({ ...old, text: 'Ｆ１和 F2 提到的做法' })).toBe(false);
  expect(readablePreference({ ...old, text: 'F1 车手下车后用方言', evidence: ['原来是 F1 的车手。'] })).toBe(
    true
  );
  expect(readablePreference({ ...old, id: 'manual', proposedBy: undefined })).toBe(true);
});
