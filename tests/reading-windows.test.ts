import { expect, it } from 'vitest';
import { readingWindows, readingText } from '../electron/main/reading-windows';
import { coldReadingPrompt, observerPrompt } from '../electron/main/agents/prompts';
import { coldReadingGaps } from '../electron/main/literary-review';
import { readingFixture } from './reading-fixture';
import { projectReview } from '../electron/main/review-projection';
import type { AgentTaskRecord, AnalysisSnapshot, ObserverRunRequest } from '../src/shared/types';
const file = 'manuscript/1.md';
const source = (content: string): AnalysisSnapshot => ({
  id: 'a',
  hash: 'h',
  filePath: file,
  content,
  editorVersion: 1,
  createdAt: '1',
});

it('固定切法截断了对白时，新版优先在段落换行处切分，保留原稿位置', () => {
  const text = '他'.repeat(590) + '。\n\n“这句不拆成两半。”\n她' + '回'.repeat(600);
  const parts = readingWindows(text);
  expect(parts).toHaveLength(2);
  expect(parts[0].content.endsWith('\n\n')).toBe(true);
  expect(parts[1].content.startsWith('“这句不拆成两半。”')).toBe(true);
  expect(parts.map((p) => p.content).join('')).toBe(text);
  expect(parts.map((p) => text.slice(p.start, p.end))).toEqual(parts.map((p) => p.content));
  const previous = readingWindows(text, 'fixed');
  expect(previous[0].end).toBe(Math.floor(text.length / 2));
});
it.each(['𠮷', '👩🏽‍💻', 'e\u0301'])('没有标点时不切开字符 %s', (letter) => {
  const text = letter.repeat(1001);
  const parts = readingWindows(text);
  expect(parts.every((w) => w.start % letter.length === 0 && w.end % letter.length === 0)).toBe(true);
  expect(parts.map((w) => w.content).join('')).toBe(text);
});
it('两遍阅读都不把隐藏的作者备忘当成读者所见，注释里的短对白不触发检查', () => {
  const quote = '她打开门，收了伞。';
  const content = '<!--\n“走吧。”\n留给自己的备忘 -->\n' + quote;
  const snapshot = source(content);
  const input: ObserverRunRequest = { adapterId: 'codex', mode: 'manual', snapshot };
  expect(readingText(content).length).toBe(content.length);
  for (const prompt of [coldReadingPrompt(input), observerPrompt(input)]) {
    expect(prompt).toContain(quote);
    expect(prompt).not.toMatch(/留给自己的备忘|走吧。|additionalProperties/);
  }
  const reading = readingFixture([file], 'h', quote).coldReading!;
  expect(coldReadingGaps(reading, [snapshot])).toEqual([]);
  reading.readings[0].quote = '走吧。';
  expect(coldReadingGaps(reading, [snapshot]).join('')).toContain('初读记录');
});
it('缺章、重复、空引句和引错原文都不通过，作者能看出是哪种情况', () => {
  const text = '她打开门，收了伞。';
  const snapshot = source(text);
  const page = readingFixture([file], 'h', text).coldReading!.readings[0];
  const check = (...readings: (typeof page)[]) => coldReadingGaps({ readings }, [snapshot]);
  expect(check()).toEqual([file + '没有初读记录。']);
  expect(check(page, page)).toEqual([file + '有 2 份初读记录，无法确定用哪一份。']);
  expect(check({ ...page, quote: ' ' })).toEqual([file + '的初读记录没有附上引句。']);
  expect(check({ ...page, quote: '不要公开的文字' })).toEqual([file + '的初读记录所引的句子与本次正文不符。']);
  expect(check(page)).toEqual([]);
});

it('旧版初读报告按原切分方式校验，不能用新版分段把有效报告降级', () => {
  const text = '天'.repeat(566) + '。\n\n' + '改前第二段标记' + '海'.repeat(600);
  const report = readingFixture([file], 'h', '改前第二段标记');
  const reading = report.coldReading!.readings[0];
  const trace = reading.sceneTrace![0];
  reading.understanding = '他从门外进来，又退出去。'.repeat(10);
  reading.sceneTrace = [trace, { ...trace, windowIndex: 2, quote: '海海海' }];
  const task = { role: 'observer', state: 'completed', endedAt: '3' } as AgentTaskRecord;
  const context = {
    texts: new Map([[file, text]]),
    hashes: { [file]: 'h' },
    positions: new Map([[file, 0]]),
    tasks: new Map([['reader', task]]),
  };
  expect(projectReview(report, context).status).toBe('clear');
  expect(projectReview({ ...report, windowing: 'prose-v1' }, context).status).toBe('incomplete');
});
