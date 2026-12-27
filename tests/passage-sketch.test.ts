import { expect, it } from 'vitest';
import { chapterLength, passageSketch } from '../electron/main/agents/passage-sketch';

const anchor = '屋里静了。\n\n有人敲门。';
const page = '# 第一章\n\n先前。' + anchor + '齐声。齐声。<!-- 暂留 -->';
const start = page.indexOf(anchor);
const reader = passageSketch(page, { start, end: page.length }, '作者要求甲');
const note = (quote = anchor, sample = '第三个人还在敲。') =>
  reader.parse(JSON.stringify({ reading: '具体读感', anchor: quote, sample }));

it('按原稿和授权范围核对试笔，区分原话和假设，字数排除章题与作者批注', () => {
  expect(chapterLength('# 章题\n\n山河！<!-- 留下 -->')).toContain('2 个汉字');
  expect(reader.prompt).toContain('作者要求甲');
  expect(reader.prompt).toContain('允许试笔的范围\n' + page.slice(start));
  const result = note();
  expect(result.note).toContain('原稿这里\n' + anchor);
  expect(result.note).toContain('编辑的试笔，未采纳\n第三个人还在敲。');
  expect(note('', '').note).toBe('具体读感');
  expect(() => passageSketch(page, { start: -1, end: 6 }, '')).toThrow('试写范围');
  expect(() => reader.parse('{}')).toThrow('编辑来信');
});
it.each([
  ['先前。', '越界'], ['齐声。', '重复'], ['暂留', '隐藏'], ['第一章', '章题'],
  ['屋里静了。有人敲门。', '漏了换行'], ['有人敲门。', ''], ['', '缺原文'],
  [anchor, anchor], [anchor, '<!-- 注 -->'], [anchor, '正文<|return|>'], [anchor, '字'.repeat(501)],
])('无法核实的试笔不进入自修请求 #%#', (quote, sample) => {
  expect(note(quote, sample)).toMatchObject({ note: '', explanation: expect.stringContaining('未交给写手') });
});
