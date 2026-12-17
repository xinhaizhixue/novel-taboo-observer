import { it, expect } from 'vitest';
import { recallHistory, surrounding, type HistoryPage } from '../electron/main/history-search.js';
import { hashText } from '../electron/main/utils.js';
import { readingText } from '../src/shared/manuscript.js';

function page(content: string, order: number): HistoryPage {
  return { content, order, source: '第' + order + '章', hash: hashText(content) };
}
const leaf = (order: number, extra = '') =>
  page('大家散了。'.repeat(312) + extra + '\n天色已晚。'.repeat(62), order);
const pages = Array.from({ length: 55 }, (_, i) => {
  const order = i + 1;
  return leaf(
    order,
    (
      {
        2: '阿鹭把木簪埋回土里。',
        8: '<!--阿鹭的木簪由编者添写。-->',
        31: '木簪已被发现。',
        41: '𠀀阿鹭看见一串车灯。',
        49: '最后一次，有人拔下了木簪。',
      } as Record<number, string>
    )[order]
  );
});

it('未加引号的两字词按章节稀有度和相近位置取原文，常见词与隐藏注释不起作用', () => {
  const selected = recallHistory(pages, { task: '大家散了，接着写阿鹭捎来木簪。' });
  expect(selected.map((row) => row.order)).toContain(2);
  expect(selected.map((row) => row.order)).not.toContain(8);
  expect(selected[0].content).toContain('埋回土里');
  expect(recallHistory(pages, { task: '大家散了。' })).toEqual([]);
  expect(recallHistory(pages, { task: '“编者添写”' })).toEqual([]);
  expect(recallHistory(pages, { task: '先读“木簪”', order: 'both' }).map((row) => row.order)).toEqual([
    2, 49,
  ]);
  expect(recallHistory(pages, { task: '先读“木簪”', order: 'first' })[0].order).toBe(2);
  expect(recallHistory(pages, { task: '先读“木簪”', order: 'last' })[0].order).toBe(49);
});

it('最多检索授权集合的六页。已删、越界和旧稿不保留，字数上限与 UTF-16 位置可复查', () => {
  const selected = recallHistory(pages.slice(3, 42), {
    task: '“阿鹭”和“木簪”',
    order: 'both',
    limit: 100,
    characters: 600,
  });
  expect(selected.map((row) => row.order)).toEqual([31, 41]);
  expect(selected.reduce((n, t) => n + t.content.length, 0)).toBeLessThanOrEqual(600);
  for (const row of selected) {
    const original = pages[row.order - 1];
    const { start, end, at, term } = row.span;
    expect(row.hash).toBe(hashText(original.content));
    expect(row.content).toBe(readingText(original.content).slice(start, end));
    expect(row.content.slice(at - start, at - start + term.length)).toBe(term);
  }
  const original = page('𠀀'.repeat(132) + 'WAVE-A<!--隐藏-->𠀀𠀀𠀀𠀀𠀀𠀀𠀀𠀀𠀀𠀀', 1);
  for (const n of [31, 32, 33, 34]) {
    const row = surrounding(original, 264, 6, n);
    expect(row.content).not.toContain('隐藏');
    expect(row.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    expect(row.content.length).toBeLessThanOrEqual(n);
  }
  expect(() => surrounding(original, -1, 2, 120)).toThrow();
  expect(recallHistory([leaf(2, '已经改掉。')], { terms: ['木簪'], task: '' })).toEqual([]);
});

it('一百万字的工程夹具仍有固定的发送上限，远处的原文能与近期原文成对出现', () => {
  const base = '路口传来汽车声，巷子里有人开灯。'.repeat(146);
  const all = Array.from({ length: 500 }, (_, k) =>
    page(base + (k === 3 || k === 488 ? '秋杪收起旧琴弦。' : ''), k + 1)
  );
  expect(all.reduce((n, p) => n + p.content.replace(/[^\p{Script=Han}]/gu, '').length, 0)).toBeGreaterThan(1_000_000);
  const start = performance.now();
  const selected = recallHistory(all, { task: '写秋杪递过那根琴弦时的反应。', order: 'both' });
  const elapsed = performance.now() - start;
  const sent = selected.reduce((n, p) => n + p.content.length, 0);
  console.info('模拟 500 章检索', {
    elapsedMs: Math.round(elapsed),
    sent,
    chapters: selected.map((p) => p.order),
  });
  expect(selected.map((p) => p.order)).toEqual([4, 489]);
  expect(sent).toBeLessThanOrEqual(2700);
});

it('新章只从相邻章带回一处远段。保留作者点名的优先权，隐藏批注不触发', () => {
  const all = [
    leaf(1, '暗色，底图。'),
    leaf(2, '远山，铜环。'),
    leaf(3, '指定原词。'),
    leaf(4, '细绳，车铃。'),
    page('铜环和远山，车铃挂在细绳上。<!--暗色和底图-->', 11),
  ];
  const lead = { scene: all[4].content, leadSource: all[4].source };
  const auto = recallHistory(all, { ...lead, task: '继续。' });
  expect(auto).toHaveLength(1);
  expect([2, 4]).toContain(auto[0].order);
  const named = recallHistory(all, { ...lead, task: '“指定原词”', limit: 1 });
  expect(named.map((x) => x.order)).toEqual([3]);
  expect(recallHistory(all, { ...lead, task: '继续。', scene: '细绳车铃' })).toEqual([]);
});
