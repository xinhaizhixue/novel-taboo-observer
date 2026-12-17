import { expect, it } from 'vitest';
import { matchesInFile } from '../electron/main/search.js';
it('同一行、长行与中英混排的命中都有真实偏移，正则字符按文本处理', () => {
  const text = '🙂[测]\r\n' + '雨'.repeat(350) + '[测] [测]\nend';
  const results = matchesInFile('manuscript/1.md', text, '[测]', 30);
  expect(results.map((row) => row.line)).toEqual([1, 2, 2]);
  expect(results[1].column).toBe(351);
  for (const row of results) {
    expect(row.excerpt).toContain('[测]');
    expect(text.slice(row.start, row.end)).toBe('[测]');
  }
  expect(matchesInFile('x.txt', '岩'.repeat(1000), '岩', 200)).toHaveLength(200);
  expect(matchesInFile('y.txt', 'Cab cab', 'CAB', 20).map((row) => row.quote)).toEqual(['Cab', 'cab']);
});

it('按中文、阿拉伯和全角章号找标题，正文只按字面匹配，不诱导跳到另一个词', () => {
  const file = 'manuscript/work-1/第二卷/第一百零二章 梅雨.md';
  for (const q of ['102', '１０２', '２卷 第102章', '梅雨', '第0102章']) {
    expect(matchesInFile(file, '我看见一百零二盏灯。', q, 10)).toMatchObject([
      { line: 1, path: file, excerpt: '第一百零二章 梅雨' },
    ]);
  }
  expect(matchesInFile(file, '别处。', 'work-1', 10)).toEqual([]);
});
it('同一行每个重复词和长行截断的高亮都指向自己的那一次', () => {
  const body = '　　灯下的灯。' + '树'.repeat(90) + '灯亮，灯还亮。';
  const results = matchesInFile('manuscript/甲.md', body, '灯', 10);
  expect(results.map((row) => row.markOffset)).toEqual([0, 3, 34, 34]);
  for (const row of results) expect(row.excerpt[row.markOffset!]).toBe('灯');
});
