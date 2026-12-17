import { previewEnds } from '../src/shared/prose-break';
import { expect, it } from 'vitest';
import {
  currentChoice,
  prepareReadingChange,
  readingTrial,
  type ReadingChoice,
} from '../src/lib/reading-choice';
import type { ProjectFile } from '../src/shared/types';
const chapter = 'manuscript/一.md',
  prior = 'manuscript/序.md';
const files = [
  { path: chapter, hash: 'one', category: 'manuscript' },
  { path: prior, hash: 'zero', category: 'manuscript' },
] as ProjectFile[];
function make(content = '开篇。\n一句。', quote = '一句。') {
  const start = content.indexOf(quote);
  const result = {
    draft: {
      path: chapter,
      diskHash: 'one',
      workId: 'book',
      state: 'saved',
      version: 1,
      content,
      savedContent: content,
    },
    finding: {
      basis: 'reading',
      category: 'structure',
      observation: '有重复',
      advice: '删',
      sources: [
        { filePath: chapter, quote, start, end: start + quote.length, hash: 'one' },
        { filePath: prior, quote: '从前', start: 5, end: 7, hash: 'zero' },
      ],
    },
    run: {
      role: 'editor',
      state: 'completed',
      workId: 'book',
      omittedFactIds: ['X'],
      authorNotes: ['不继承'],
      writePaths: [prior],
      materialChoices: [
        { kind: 'planning', source: '计划', included: false },
        { kind: 'canon', source: '设定', included: true },
      ],
    },
  } as unknown as ReadingChoice;
  result.run.id = 'review';
  result.run.findings = [result.finding];
  return result;
}
it('输入法、其他部、未保存、版本替换或旁证失效都不能采用试读', () => {
  const choice = make(),
    live = choice.draft;
  expect(currentChoice(choice, live, files)).toBe(true);
  for (const change of [
    { workId: 'next' },
    { content: live.content + '。' },
    { editorId: 7 },
    { diskHash: 'old' },
    { composing: true },
    { version: 2 },
  ]) {
    expect(currentChoice(choice, { ...live, ...change }, files)).toBe(false);
  }
  expect(currentChoice(choice, live, files.slice(0, 1))).toBe(false);
  expect(currentChoice(choice, live, [files[0], { ...files[1], hash: 'other' }])).toBe(false);
});
it('不接受隐藏批注、半个字符、半个换行，不能把最后的正文删光', () => {
  const body = '# 第一章\n<!--批注-->\n一句。';
  const choice = make(body);
  expect(readingTrial(choice.draft, choice.finding.sources[0]).canOmit).toBe(false);
  for (const invalid of [make(body, '批注'), make('甲\r\n乙', '\r'), make('一🛶', '\uD83D')])
    expect(currentChoice(invalid, invalid.draft, files)).toBe(false);
});
it('从只读分析进入写作只继承排除。引句和整章分别准备，不授予参考文件权限', () => {
  const choice = make();
  const next = prepareReadingChange(choice, false);
  expect(next.preset).toEqual({
    mode: 'revise',
    readingRef: { runId: 'review', index: 0, range: 'selection' },
    passage: choice.finding.sources[0],
    writePaths: [chapter],
    retrySelection: {
      fromReading: true,
      changed: false,
      omittedFactIds: ['X'],
      notes: [],
      choices: [{ kind: 'planning', source: '计划', included: false }],
    },
  });
  expect(next.objective).not.toContain(choice.finding.advice);
  expect(next.objective).not.toContain(choice.finding.observation);
  expect(next.objective).toContain('保留原文');
  const broad = prepareReadingChange(choice, true);
  expect(broad.preset.readingRef?.range).toBe('chapter');
  expect(broad.preset.passage).toBeUndefined();
  expect(broad.preset.writePaths).toEqual([chapter]);
  expect(broad.preset.mode).toBe('revise');
});

it('试读优先在完整段落与句尾截取上下文，保留引句两侧的标点和换行，批注不占阅读距离', () => {
  const before = '“留一盏灯。”\r\n' + '风'.repeat(186) + '。\r\n',
    after = '\r\n' + '雨'.repeat(191) + '。\r\n';
  const content =
    '前'.repeat(700) +
    '。\r\n' +
    before +
    '<!--' +
    '旁注'.repeat(280) +
    '-->' +
    '一句。' +
    after +
    '后'.repeat(600);
  const c = make(content);
  expect(readingTrial(c.draft, c.finding.sources[0])).toMatchObject({
    before: '…' + before,
    after: after + '…',
  });
  const emoji = '🧑‍🍳',
    long = make(emoji.repeat(101) + '一句。' + emoji.repeat(99));
  const sample = readingTrial(long.draft, long.finding.sources[0]);
  expect(sample.before).toMatch(/^…(?:🧑‍🍳)+$/u);
  expect(sample.after).toMatch(/^(?:🧑‍🍳)+…$/u);
});

it('试读不接受拆开组合字的引句，也不能用一次删句把接下来的文字变成隐藏批注', () => {
  for (const choice of [
    make('杜𠮷\u{E0100}在。', '杜𠮷'),
    make('灯光🧑‍🍳亮', '🧑'),
    make('大约 cafe\u0301。', 'cafe'),
  ])
    expect(currentChoice(choice, choice.draft, files)).toBe(false);
  const c = make('原文。<!一句。--后文');
  expect(readingTrial(c.draft, c.finding.sources[0]).canOmit).toBe(false);
});

it('选段预览优先使用完整句子，不把十二点截成二点', () => {
  const first = '他推了一下门，门后别着一张通知。';
  const last = '他的手机亮了一下。零点零一分。';
  const sample = first + '\n\n' + '中段。'.repeat(40) + '“别拆。”她说，“至少别在十二点以后拆。”\n\n' + last;
  expect(previewEnds(sample)).toEqual({ first, last });
});
