import { it, expect, vi } from 'vitest';
import { checkKeptLines, validKeptLines, linesFromSelection } from '../src/shared/kept-lines';
import { hashText } from '../electron/main/utils';
import { deliveryInstructions, prepareDelivery, captureTargets } from '../electron/main/agents/delivery';
import { checkIntent } from '../electron/main/agents/intent';
import { invocationPreview, previewFor } from '../electron/main/agents/invocation';
import { planAttempt } from '../electron/main/agents/attempt-plan';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { followupPlan } from '../src/lib/agent-followup';
import type {
  AgentRunRequest,
  AgentTaskRecord,
  ContextPack,
  FileReadResult,
  Passage,
  ProjectState,
} from '../src/shared/types';
const path = 'manuscript/第1章.md';
const another = 'manuscript/第2章.md';
const content = '第1章\r\n样本𠮷。「甲，」示例。乙！\n丙。';
const file = { path, content, hash: hashText(content), size: content.length, modifiedAt: '1' };
const source = new Map([[path, file]]);
function pick(quote: string): Passage {
  const start = content.indexOf(quote);
  return { filePath: path, start, end: start + quote.length, quote, hash: file.hash };
}
const a = pick('「甲，」'),
  b = pick('乙！');
const writer: AgentRunRequest = {
  adapterId: 'codex',
  role: 'writer',
  mode: 'rewrite',
  objective: '测试',
  completionCriteria: [],
  writePaths: [path],
  scope: [path],
  keepPassages: [b, a],
};
const result = (replacement: string, kind = 'rewrite', original = '') => ({
  summary: '修改',
  files: [{ path, changes: [{ replacement, kind, original }] }],
  notes: [],
});
const record = {
  ...writer,
  id: 'old',
  state: 'failed',
  workId: 'book',
  creativeTaskId: 'task',
  startHashes: { [path]: file.hash },
} as unknown as AgentTaskRecord;
const project = {
  manifest: { activeWorkId: 'book' },
  files: [file],
  tasks: [{ id: 'task', latestRunId: 'old' }],
  agentTasks: [record],
  comments: [],
} as unknown as ProjectState;
const validate = (rows: Passage[]) =>
  checkKeptLines({ ...writer, keepPassages: rows }, [path], (name) => source.get(name));
it('本轮可固定多处，顺序按正文而非添加顺序，提示词、预览签名、运行和相同版本重试保留同一组', () => {
  validate([b, a]);
  expect(deliveryInstructions(writer)).toContain(a.quote);
  const settings = DEFAULT_SETTINGS;
  const plan = previewFor(
    {
      items: [],
      task: writer.objective,
      role: writer.role,
      mode: writer.mode,
      writePaths: writer.writePaths,
    } as ContextPack,
    { adapterId: 'codex', keepPassages: [b, a], completionCriteria: [] },
    settings
  );
  expect(plan.intent.keepPassages).toEqual([b, a]);
  expect(invocationPreview(writer).signature).not.toBe(
    invocationPreview({ ...writer, keepPassages: [a] }).signature
  );
  const attempt = planAttempt({
    id: 'id',
    workId: 'book',
    input: writer,
    prompt: 'test',
    startHashes: {},
    writable: true,
  });
  expect(attempt.record.keepPassages).toEqual([b, a]);
  expect(followupPlan(project, record, true).preset.keepPassages).toEqual([b, a]);
  expect(followupPlan(project, { ...record, state: 'completed' }, false).preset.keepPassages).toBeUndefined();
  expect(() =>
    followupPlan({ ...project, files: [{ ...project.files[0], hash: 'changed' }] }, record, true)
  ).toThrow('重新选择原句');
});
it('替换其他文字与保留原式均可。改标点、漏句、重复、次序对调都拦住', () => {
  const valid = content.replace('示例', '新的例子');
  expect(prepareDelivery(writer, source, result(valid)).edits[0].after).toContain('「甲，」新的例子。乙！');
  expect(prepareDelivery(writer, source, result('新', 'replace', '示例')).edits[0].after).toBe(
    content.replace('示例', '新')
  );
  for (const bad of [
    content.replace('，', ','),
    content.replace(b.quote, ''),
    content + a.quote,
    content.replace(a.quote, '*').replace(b.quote, a.quote).replace('*', b.quote),
  ]) {
    expect(() => prepareDelivery(writer, source, result(bad))).toThrow('所有章节均未写入');
  }
});
it('一次跨章交付时任何一章违反约定都不返回可写编辑。不能把原句搬到另一处抵消删除', () => {
  const other: FileReadResult = { ...file, path: another };
  const both = new Map([
    [another, other],
    [path, file],
  ]);
  const bad = result('', 'replace', a.quote);
  bad.files[0].changes.push({ original: '示例', replacement: a.quote + '其他', kind: 'replace' });
  bad.files.unshift({ ...result('新', 'replace', '示例').files[0], path: another });
  expect(() =>
    prepareDelivery({ ...writer, scope: [another, path], writePaths: [another, path] }, both, bad)
  ).toThrow('所有章节均未写入');
});
it('选区改稿内的原句必须保留。选区外、重复、跨章、上版引用和伪造起止一律拒绝', () => {
  const passage = pick('「甲，」示例。乙！');
  const input = { ...writer, mode: 'polish' as const, passage };
  const update = '「甲，」新。乙！';
  expect(prepareDelivery(input, source, result(update, 'passage')).edits[0].after).toBe(
    content.replace(passage.quote, update)
  );
  expect(() => prepareDelivery(input, source, result('没有指定句子', 'passage'))).toThrow('原句');
  for (const values of [
    [a, a],
    [a, pick('甲，')],
    [{ ...a, hash: 'old' }],
    [{ ...a, filePath: another }],
    [{ ...a, start: 3 }],
    [pick('丙。')],
  ])
    expect(() => checkKeptLines({ ...input, keepPassages: values }, [path], () => file)).toThrow();
  expect(() => validate([pick('。')])).toThrow('多次');
  expect(() => validate([pick('章\r\n样本')])).toThrow('单行');
  expect(validKeptLines([null])).toBe(false);
  expect(validKeptLines(Array.from({ length: 9 }, () => a))).toBe(false);
});
it('绑定引用不扩大写权限。只读建议、纯续写、通用模型和联网问题不能附带', async () => {
  for (const sample of [
    { role: 'editor' },
    { mode: 'continue' },
    { role: 'researcher', allowNetwork: true },
    { mode: 'baseline' },
  ] as const)
    expect(() => deliveryInstructions({ ...writer, ...sample })).toThrow('修改原稿');
  const readFile = vi.fn(async () => ({ ...file, hash: 'other' }));
  const book = {
    activeManifest: {
      kind: 'single',
      activeWorkId: 'book',
      works: [{ id: 'book', manuscriptRoot: 'manuscript' }],
    },
    readFile,
  };
  await expect(captureTargets(book as never, writer)).rejects.toThrow('保留的原句');
});
it('任务列表和直接续接共用权限边界。先前选段或原句约定不能在失败重试中被静默舍弃', () => {
  const previous = { ...record, passage: pick('「甲，」示例。乙！') };
  const state = { ...project, agentTasks: [previous] };
  for (const args of [
    { parentRunId: 'old' },
    { creativeTaskId: 'task' },
    { parentRunId: 'old', creativeTaskId: 'task' },
  ]) {
    const request = { ...writer, ...args };
    expect(() => checkIntent(state, request, [path])).toThrow('选段');
    expect(() =>
      checkIntent(state, { ...request, passage: previous.passage, keepPassages: [a] }, [path])
    ).toThrow('原句');
    expect(() => checkIntent(state, { ...request, passage: previous.passage }, [path])).not.toThrow();
  }
});

it('连续选择时只保护原句，跨段超限或含空行时不截断、覆盖或改变旧选择', () => {
  const previous = [a];
  const selection = pick('乙！\n丙。');
  expect(linesFromSelection(selection, previous)).toEqual([a, b, pick('丙。')]);
  const whole = linesFromSelection(pick('第1章\r\n'));
  expect(whole).toEqual([pick('第1章')]);
  validate(whole);
  expect(() => linesFromSelection({ ...a, quote: '\n\r\n　' })).toThrow(/选中/);
  expect(() => linesFromSelection({ ...a, quote: '短句\n'.repeat(8) }, previous)).toThrow(/8 处/);
  expect(() => linesFromSelection({ ...a, quote: '字'.repeat(501) + '\n' }, previous)).toThrow(/500/);
  expect(() => linesFromSelection({ ...a, quote: ('字'.repeat(500) + '\n').repeat(4) }, previous)).toThrow(
    /2000/
  );
  expect(previous).toEqual([a]);
});
