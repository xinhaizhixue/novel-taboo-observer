import { beforeEach, afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectService } from '../electron/main/project.js';
import { ContextAssembler } from '../electron/main/context.js';
import { coldReadingPrompt } from '../electron/main/agents/prompts.js';
import { Launch } from '../electron/main/agents/launches.js';
import { ReviewInput } from '../electron/main/agents/review-input.js';
import { reviewVersions } from '../src/shared/review-selection.js';
import type { ObserverComment } from '../src/shared/types.js';

const one = 'manuscript/第一章.md',
  two = 'manuscript/第二章.md',
  three = 'manuscript/第三章.md';
let root: string, project: ProjectService;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-feedback-'));
  project = new ProjectService('feedback-scope');
  await project.create({ root: path.join(root, 'work'), title: '取舍依据', kind: 'novel' });
  await project.writeFile(one, '# 第一章\n提灯的人往车里看了看。');
  await project.writeFile(two, '# 第二章\n灯灭了。他没下车。');
  await project.writeFile(three, '# 第三章\n告别从前。');
});
afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});
async function decision(file: string, quote: string, body: string, id = 'a', version?: string) {
  const { hash, content } = await project.readFile(file);
  const start = content.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  const createdAt = '2026-12-16T00:00:00Z';
  const row: ObserverComment = {
    id,
    status: 'rejected',
    issueType: '衔接',
    summary: '考虑补写当时的想法',
    severity: 'suggestion',
    suggestedAction: '补动作',
    reviewCount: 0,
    evidence: quote,
    createdAt,
    updatedAt: createdAt,
    anchor: {
      filePath: file,
      snapshotId: 'then',
      snapshotHash: version || hash,
      quote,
      start,
      end: start + quote.length,
      prefix: '',
      suffix: '',
    },
    messages: [
      {
        source: 'author',
        id: id + '-message',
        body,
        createdAt,
        hasReason: true,
        intent: 'decision',
        decisionQuote: quote,
      },
    ],
  };
  await project.eventStore.append('comment.created', row as never, 'author');
}
async function joint() {
  const paths = [one, two],
    chapter = await project.readFile(two);
  const ready = await new ReviewInput(root, project, () => undefined).prepare(
    {
      mode: 'manual',
      adapterId: 'codex',
      reviewScope: 'sequence',
      reviewPaths: paths,
      ...reviewVersions((await project.state()).files, two, 'sequence', paths),
      snapshot: { id: 'now', ...chapter, filePath: two, editorVersion: 1, createdAt: 'now' },
    },
    new Launch()
  );
  if ('cached' in ready) throw new Error('没有已读记录');
  return ready;
}
it('联合精读在第二遍尊重前一主章的局部决定。无关章不参与，第一遍仍独立', async () => {
  await decision(one, '提灯的人往车里看了看。', '不要说破他的身份。');
  await decision(three, '告别从前。', '未来的选择保密。', 'future');
  const { input, prompt } = await joint();
  expect(coldReadingPrompt(input)).not.toContain('不要说破');
  expect(prompt).toContain('不要说破他的身份。');
  expect(prompt).not.toContain('未来的选择保密');
  expect(input.contextPack?.items.find((c) => c.kind === 'author-feedback')?.title).toBe('作者取舍 · 第一章');
});
it('联合阅读中前章新增明确取舍时停止采用旧依据，改其他章不影响本轮', async () => {
  const ready = await joint();
  await decision(three, '告别从前。', '无关', 'other');
  await ready.checkMaterials!();
  await decision(one, '提灯的人往车里看了看。', '保留秘密');
  await expect(ready.checkMaterials!()).rejects.toThrow('作者取舍');
  const updated = await joint();
  expect(updated.input.reviewKey).not.toBe(ready.input.reviewKey);
});
it('藏进草注的旧句和异稿中重复的台词不能单凭字面复活', async () => {
  const content = '<!--旧句藏在这里。-->\n“好。”\n有人敲门。\n“好。”';
  await project.writeFile(one, content);
  await decision(one, '旧句藏在这里。', '不能把草注当正文。', 'hidden', 'older');
  await decision(one, '“好。”', '这是另一场的回应。', 'repeated', 'older');
  const pack = await new ContextAssembler(project).build({
    task: '接写',
    filePath: one,
    role: 'writer',
    content,
    mode: 'continue',
  });
  expect(pack.items.some((r) => r.kind === 'author-feedback')).toBe(false);
});
it('选段附近相同的应答不继承远处的局部取舍，整章保留有效理由的末尾否定', async () => {
  const quote = '“再走走。”';
  const body = '针对这句。' + '先确认发生的时间。'.repeat(100) + '这次不要调整。';
  const content = quote + '\n' + '慢慢走。'.repeat(310) + '\n' + quote;
  await project.writeFile(one, content);
  await decision(one, quote, body);
  const { hash } = await project.readFile(one);
  const task = {
    role: 'writer' as const,
    task: '改写',
    filePath: one,
    content,
    mode: 'rewrite' as const,
    writePaths: [one],
  };
  const assembler = new ContextAssembler(project);
  const all = await assembler.build(task);
  expect(all.items.find((r) => r.kind === 'author-feedback')?.content).toContain(body);
  const selected = await assembler.build({
    ...task,
    passage: { filePath: one, start: content.lastIndexOf(quote), end: content.length, quote, hash },
  });
  expect(selected.items.some((r) => r.kind === 'author-feedback')).toBe(false);
});

it('一条长取舍放不下时保留其余完整短句，不截断否定。取消别的材料不扩大已预览取舍', async () => {
  const short = '拒绝建议：这里不改，不要补动作。';
  const long = '拒绝建议：' + '一段很长的原委。'.repeat(625) + '所以不要补解释。';
  await decision(one, '提灯的人', long, 'long');
  await decision(one, '往车里看了看。', short, 'short');
  const assembler = new ContextAssembler(project);
  const { content } = await project.readFile(one);
  const input = {
    role: 'writer' as const,
    mode: 'rewrite' as const,
    task: '调整场景。',
    filePath: one,
    content,
    writePaths: [one],
    budget: 4000,
  };
  const pack = await assembler.build(input);
  const group = pack.items.find((row) => row.kind === 'author-feedback' && row.included)!;
  expect(group?.content).toContain(short);
  expect(group?.content).not.toContain('一段很长');
  expect(group?.characters).toBe(group.content.length);
  expect(group?.truncated).toBe(true);
  expect(group?.title).toBe('作者取舍 · 第一章');
  expect(pack.gaps.join('')).toMatch(/1 条作者取舍/);
  expect(pack.characters).toBeLessThanOrEqual(4000);
  expect((await assembler.build(input, { ...pack, previewed: true })).inputHash).toBe(pack.inputHash);
  const preview = {
    ...pack,
    previewed: true,
    items: pack.items.map((item) => (item === group ? { ...item, content: '不可信的替代材料' } : item)),
  };
  const more = await assembler.build({ ...input, budget: 18000 }, preview);
  const retained = more.items.find((row) => row.kind === 'author-feedback')!;
  expect(retained.content).toBe(group.content);
  const fresh = await assembler.build({ ...input, budget: 18000 });
  expect(fresh.items.find((row) => row.kind === 'author-feedback')?.content).toContain(long);
  const manual = {
    ...preview,
    items: preview.items.map((item) =>
      item.kind === 'author-feedback' ? { ...item, included: false, manual: true } : item
    ),
  };
  const excluded = await assembler.build(input, manual);
  expect(excluded.items.some((row) => row.kind === 'author-feedback' && row.included)).toBe(false);
});

it('未能选入的上章不能借作者取舍带回；超长单条在预览里也不会泄露片段', async () => {
  const first = '提灯的人往车里看了看。';
  await project.writeFile(one, '# 第一章\n' + '沿街走过。'.repeat(1400) + first);
  await decision(one, first, '拒绝建议：这条只针对上章。', 'long-source');
  const { content } = await project.readFile(two);
  const input = {
    role: 'writer' as const,
    mode: 'continue' as const,
    task: '继续',
    filePath: two,
    content,
    writePaths: [two],
    budget: 4000,
  };
  const assembler = new ContextAssembler(project);
  const pack = await assembler.build(input);
  expect(pack.items.find((row) => row.source === one && row.included)).toBeUndefined();
  expect(
    pack.items
      .filter((row) => row.included)
      .map((row) => row.content)
      .join('')
  ).not.toContain('只针对上章');
  await decision(two, '他没下车。', '拒绝建议：' + '过长的背景。'.repeat(900) + '不要添加', 'large');
  const large = await assembler.build(input);
  expect(large.items.some((row) => row.kind === 'author-feedback' && row.content.includes('过长'))).toBe(false);
  expect(large.gaps.join('')).toContain('作者取舍');
  const same = await assembler.build(input, { ...large, previewed: true });
  expect(same.gaps).toEqual(large.gaps);
  expect(same.inputHash).toBe(large.inputHash);
  const larger = await assembler.build({ ...input, budget: 22000 }, { ...large, previewed: true });
  expect(larger.items.some((row) => row.kind === 'author-feedback' && row.included)).toBe(false);
});
it('续写跨过只有章题的占位，关联最近一章有正文的结尾，不选后文', async () => {
  await project.writeFile(two, '# 第二章\n');
  await project.writeFile(three, '# 第三章\n');
  const { content } = await project.readFile(three);
  const pack = await new ContextAssembler(project).build({
    role: 'writer',
    task: '续写',
    mode: 'continue',
    filePath: three,
    content,
    writePaths: [three],
  });
  expect(pack.items.find((r) => r.retrieval === 'previous' && r.included)?.source).toBe(one);
  expect(pack.items.find((r) => r.source === two && r.included)).toBeUndefined();
});

it('点名章中原句和章尾分列出处，同章跳过的原句和其上的反馈都不进入材料', async () => {
  const chapter =
    '# 第一章\n' +
    '甲'.repeat(2200) +
    '记录一处。' +
    '乙'.repeat(1700) +
    '不在场。' +
    '𠀀'.repeat(3600) +
    '最后一处。';
  await project.writeFile(one, chapter);
  await decision(one, '记录一处。', '保留笔迹。', 'reference');
  await decision(one, '不在场。', '不能带入的理由。', 'between');
  await decision(one, '最后一处。', '保留尾音。', 'end');
  const assembler = new ContextAssembler(project);
  const input = {
    role: 'writer' as const,
    mode: 'continue' as const,
    task: '接着写，回看“记录一处”。',
    filePath: two,
    content: (await project.readFile(two)).content,
    writePaths: [two],
  };
  const pack = await assembler.build(input);
  const item = pack.items.find((row) => row.included && row.source === one)!;
  const { start, end, tailStart, at } = item.historySpan!;
  expect(chapter.slice(at, at + 4)).toBe('记录一处');
  expect(item.retrieval).toBe('previous');
  expect(item.characters).toBe(item.content.length);
  expect(item.characters).toBeLessThanOrEqual(5000);
  expect(item.content.split('\n\n【中间有省略，以下为本章末尾】\n\n')).toEqual([
    chapter.slice(start, end),
    chapter.slice(tailStart),
  ]);
  expect(item.content).not.toMatch(/[\uD800-\uDFFF]/u);
  const feedback = pack.items.find((row) => row.included && row.kind === 'author-feedback')!;
  expect(feedback.content).toContain('保留笔迹。');
  expect(feedback.content).toContain('保留尾音。');
  expect(feedback.content + item.content).not.toMatch(/不在场|不能带入/);
  const again = await assembler.build(input, { ...pack, previewed: true });
  expect(again.inputHash).toEqual(pack.inputHash);
  const excluded = await assembler.build(input, {
    ...pack,
    previewed: true,
    items: pack.items.map((row) => (row.source === one ? { ...row, manual: true, included: false } : row)),
  });
  expect(
    excluded.items
      .filter((row) => row.included)
      .map((row) => row.content)
      .join('')
  ).not.toMatch(/保留笔迹|保留尾音|最后一处/);
  const near = await assembler.build({ ...input, task: '接着写，回看“最后一处”。' });
  const once = near.items.find((row) => row.source === one)!;
  expect(once.historySpan).toBeUndefined();
  expect(chapter.endsWith(once.content)).toBe(true);
});
