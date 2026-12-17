import { expect, it } from 'vitest';
import { editedPassages } from '../electron/main/agents/edited-passages';
import {
  checkedSpotResult,
  focusRanges,
  reviewFingerprint,
  spotBundle,
  spotPrompt,
  spotSchema,
} from '../electron/main/agents/spot-check';
import type { ObserverRunRequest } from '../src/shared/types';
import { hashText } from '../electron/main/utils';
const between = '天'.repeat(3200) + '中间未改的段落。' + '地'.repeat(3200);
const before = ['她开门。', between, '他关窗。'].join('\r\n');
const after = before.replace('开', '推').replace('关', '掩');
function request(a: string, b: string) {
  const coverage = editedPassages(a, b)!;
  return {
    adapterId: 'codex',
    mode: 'selection',
    coverage,
    snapshot: {
      id: 'snapshot',
      filePath: 'manuscript/1.md',
      content: b,
      hash: hashText(b),
      selection: coverage.ranges[0],
      editorVersion: 0,
      createdAt: 'time',
    },
  } as ObserverRunRequest;
}
function result(quote: string) {
  return {
    excerpt: quote,
    summary: quote + '衔接',
    comments: [{ quote, summary: '读到这里', reason: '转折', suggestion: '保留' }],
  };
}

it('相距六千多字的两个改动分别收到引句，不随带中间的未改文字', () => {
  const input = request(before, after),
    spans = focusRanges(input);
  expect(input.coverage?.partial).toBe(false);
  expect(spans).toHaveLength(2);
  const prompt = spotPrompt(input);
  expect(prompt).toContain('她推门。');
  expect(prompt).toContain('他掩窗。');
  expect(prompt).not.toContain('中间未改的段落');
  expect(prompt).toContain('不连续');
  expect(spotSchema(2)).toMatchObject({ properties: { passages: { minItems: 2, maxItems: 2 } } });
  const answer = checkedSpotResult(input, { passages: [result('推门'), result('掩窗')] }, 'run');
  expect(answer.checkedExcerpts?.map((r) => after.slice(r.start, r.end))).toEqual(['推门', '掩窗']);
  expect(answer.issues.map((c) => c.anchor.start)).toEqual([1, after.indexOf('掩窗')]);
  const key = reviewFingerprint(input, spotBundle(input.snapshot));
  expect(reviewFingerprint({ ...input, coverage: undefined }, spotBundle(input.snapshot))).not.toBe(key);
});
it('相同一句在两处分别出现时，意见只能落在自己所在的片段', () => {
  const repeated = after.replace('她推门。', '都来了。').replace('他掩窗。', '都来了。');
  const input = request(before, repeated);
  const answer = checkedSpotResult(input, { passages: [result('都来了'), result('都来了')] }, 'run');
  expect(answer.issues.map((c) => c.anchor.start)).toEqual([0, repeated.lastIndexOf('都来了')]);
});
it('片段错位、漏读或范围重叠，不提出看似有效的局部意见', () => {
  const input = request(before, after);
  for (const passages of [
    [result('推门')],
    [result('掩窗'), result('推门')],
    [result('推门'), result('中间未改的段落')],
  ]) {
    expect(() => checkedSpotResult(input, { passages }, 'wrong')).toThrow();
  }
  input.coverage!.ranges[1].start = 0;
  expect(() => spotPrompt(input)).toThrow('范围');
});
it('超过三处取首中尾并明确声明抽样。长段不会截断扩展汉字或超过预算', () => {
  const lines = Array.from({ length: 6 }, (_, i) => i + ' 旧字');
  const a = lines.join('\n' + between + '\n');
  const b = a.replaceAll('旧字', '新字𠮷');
  const input = request(a, b);
  expect(input.coverage?.partial).toBe(true);
  const passages = focusRanges(input);
  expect(passages).toHaveLength(3);
  expect(passages[0].text).toContain('0 新字');
  expect(passages[2].text).toContain('5 新字');
  const long = focusRanges(request('旧稿', '𠮷'.repeat(4300) + '。'));
  expect(long.reduce((n, r) => n + r.text.length, 0)).toBeLessThanOrEqual(5600);
  expect(long.every((row) => Buffer.from(row.text).toString() === row.text)).toBe(true);
});
it('删除整段时读删除后的接缝，不把删掉的句子再次传递', () => {
  const a = '他推门。\n手写的草稿。\n他进去。\n' + between + '\n天很冷。';
  const b = a.replace('手写的草稿。\n', '').replace('天很冷', '天要亮了');
  const spans = focusRanges(request(a, b));
  expect(spans[0].text).toContain('他推门。\n他进去。');
  expect(spans[0].text).not.toContain('手写的草稿');
  expect(spans.at(-1)!.text).toContain('天要亮了');
});

it.each([1, 40])('同页两处改稿不能拿中间的原文代替引句 · %i', (size) => {
  const a = ['她开门。', '这行没有动。'.repeat(size), '他关窗。'].join('\n\n');
  const b = a.replace('开门', '推门').replace('关窗', '掩窗');
  const input = { ...request(a, b), sourceWriterTaskId: 'author-edit' };
  const spans = focusRanges(input);
  expect(spans.map((x) => x.text)).toEqual(['她推门。', '他掩窗。']);
  expect(spotPrompt(input)).toContain('这行没有动。');
  expect(() => checkedSpotResult(input, result('这行没有动。'), 'bad')).toThrow('逐处');
  expect(() =>
    checkedSpotResult(input, { passages: [result('推门'), result('这行没有动。')] }, 'bad')
  ).toThrow('原句与选段不符');
  const checked = checkedSpotResult(input, { passages: [result('推门'), result('掩窗')] }, 'ok');
  expect(checked.checkedExcerpts?.map((x) => x.start)).toEqual([1, b.indexOf('掩窗')]);
});
