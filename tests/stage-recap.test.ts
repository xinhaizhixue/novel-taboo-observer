import { expect, it } from 'vitest';
import { readingFixture } from './reading-fixture';
import { latestReadingByChapter } from '../src/shared/review-state';
import { locateRecap, stageRecap } from '../src/shared/stage-recap';
import type { ProjectFile, ReviewReport, StoryFact } from '../src/shared/types';

const names = ['manuscript/第一章.md', 'manuscript/第二章.md', 'manuscript/第十章.md'];
const files = names.map((path) => ({
  path,
  category: 'manuscript',
  hash: 'current',
  bodyCharacters: 12,
})) as ProjectFile[];
const quote = '一粒米。';
const chapters = names.map((path) => ({
  path,
  hash: 'current',
  title: path,
  text: '正文。' + quote,
  characters: 7,
  warnings: [],
}));
const item: StoryFact = {
  id: 'a',
  status: 'text-explicit',
  category: 'knowledge',
  subject: '灯',
  statement: '灯已熄',
  updatedAt: '0',
  evidence: [names[2], names[0]].map((filePath) => ({ filePath, hash: 'current', quote })),
};
const main = readingFixture([names[0], names[1]], 'current', quote);
function run(reports: ReviewReport[], facts: StoryFact[] = [item]) {
  return stageRecap({ files, facts }, chapters, latestReadingByChapter(reports));
}
it('联合精读只取对应章节的变化，跨章资料放在最晚的证据处，不在前章提前揭晓', () => {
  const rows = run([main]);
  expect(rows.map((row) => row.path)).toEqual(names);
  expect(rows[0].reading).toMatchObject({ joint: true, quote, change: '从屋外到屋里' });
  expect(rows[0].facts).toEqual([]);
  expect(rows[2].facts).toEqual([{ fact: item, quote }]);
  expect(stageRecap({ files, facts: [item] }, chapters.slice(0, 1), new Map())).toEqual([]);
});
it('后一次精读中断不沿用早期结论，局部检查不会覆盖有效记录', () => {
  const failed = { ...readingFixture([names[0]]), id: 'failed', status: 'failed' as const, createdAt: '9' };
  expect(run([main, failed], []).map((row) => row.path)).toEqual([names[1]]);
  expect(run([main, { ...failed, attemptedCheck: 'changes' }], [])).toHaveLength(2);
});
it('未核实的记忆、已失效的证据、含糊的引句或陈旧的材料不冒充当前依据', () => {
  const candidates: StoryFact[] = [
    { ...item, status: 'agent-inferred' },
    { ...item, needsCheck: true },
    { ...item, status: 'deprecated' },
    { ...item, evidence: [] },
    { ...item, evidence: [{ ...item.evidence[0], hash: 'old' }] },
    { ...item, evidence: [{ ...item.evidence[0], filePath: 'missing' }] },
  ];
  for (const report of [
    { ...main, stale: true },
    { ...main, changedMaterials: ['story://facts'] },
    readingFixture([names[0]], 'old', quote),
    { ...main, sources: [main.sources[0], { ...main.sources[1], hash: 'old' }] },
  ]) {
    expect(run([report], candidates)).toEqual([]);
  }
});
it('跳转用清理格式后的实际文本，保留换行与罕用字偏移。重复或已去掉的标记都不猜位置', () => {
  expect(locateRecap('𠮷\n甲\n乙', '甲\r\n乙')).toEqual({ start: 3, end: 6 });
  expect(locateRecap('同样。同样。', '同样。').message).toContain('不止一处');
  expect(locateRecap('开门', '**开门**').message).toContain('格式');
});

it('复盘分别显示提出承诺与原文兑现的章节，不把兑现原句带入初次记录', () => {
  const linked: StoryFact = {
    ...item,
    category: 'promise',
    thread: 'resolved',
    evidence: [item.evidence[1], { ...item.evidence[0], purpose: 'payoff', quote: '另一次' }],
  };
  const rows = run([], [linked]);
  expect(rows.map((row) => [row.path, row.facts[0].fact.thread, row.facts[0].quote])).toEqual([
    [names[0], 'open', quote],
    [names[2], 'resolved', '另一次'],
  ]);
  expect(rows[0].facts[0].fact.evidence).toHaveLength(1);
  expect(stageRecap({ files, facts: [linked] }, chapters.slice(0, 1), new Map())[0].facts[0].fact.thread).toBe(
    'open'
  );
});

import { locateManuscriptQuote } from '../src/shared/stage-recap.js';
import { cleanChapter } from '../src/shared/submission.js';
it('交稿定位只接受两端与导出结果相符的原文，清掉的注释不能指向正文里的同一句', () => {
  const quote = '𠮷说好。\r\n行。';
  const raw = '\uFEFF# 第一章\r\n<!--' + quote + '-->\r\n' + quote + '\r\n**后来**\r\n' + quote;
  const text = cleanChapter(raw).text;
  const actual = quote.replace(/\r\n/g, '\n');
  const final = text.lastIndexOf(actual);
  expect(final).toBeGreaterThan(0);
  expect(locateManuscriptQuote(text, raw, quote, raw.lastIndexOf(quote))).toEqual({
    start: final,
    end: final + actual.length,
  });
  expect(locateManuscriptQuote(text, raw, quote, raw.indexOf(quote)).message).toContain('原章');
  expect(locateManuscriptQuote(text + '。', raw, quote, raw.lastIndexOf(quote)).start).toBeUndefined();
  expect(locateManuscriptQuote(text, raw, '后来', raw.indexOf('后来')).start).toBe(text.indexOf('后来'));
  expect(locateManuscriptQuote(text, raw, '**后来**', raw.indexOf('**后来**')).start).toBeUndefined();
  const repeated = '<!--知道。-->知道。';
  expect(
    locateManuscriptQuote(cleanChapter(repeated).text, repeated, '知道。', repeated.indexOf('知道。')).start
  ).toBeUndefined();
});
