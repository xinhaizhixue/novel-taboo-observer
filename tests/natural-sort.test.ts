import { describe, expect, it } from 'vitest';
import { compareNaturalPath } from '../src/shared/natural-sort.js';

describe('作者可预期的自然目录顺序', () => {
  it('按中文分卷序号排序，不把第七卷夹在第一卷和第二卷之间', () => {
    const paths = [
      'manuscript/第十卷-尾声/第901章.md',
      'manuscript/第七卷-远征/第469章.md',
      'manuscript/第二卷-武考/第071章.md',
      'manuscript/第一卷-灰炉/第001章.md',
    ];
    expect(paths.sort(compareNaturalPath)).toEqual([
      'manuscript/第一卷-灰炉/第001章.md',
      'manuscript/第二卷-武考/第071章.md',
      'manuscript/第七卷-远征/第469章.md',
      'manuscript/第十卷-尾声/第901章.md',
    ]);
  });

  it('同时理解中文章号、补零阿拉伯章号与百位章号', () => {
    const names = ['第一百零二章.md', '第010章.md', '第二章.md', '第1章.md', '第十一章.md'];
    expect(names.sort(compareNaturalPath)).toEqual([
      '第1章.md',
      '第二章.md',
      '第010章.md',
      '第十一章.md',
      '第一百零二章.md',
    ]);
  });
});

it('将序章、终章、尾声、番外和独立中文数字章号按阅读顺序排列，不覆盖明确的编号', () => {
  const paths = [
    '一.md',
    '十.md',
    '三.md',
    '二.md',
    '序章 雾里.txt',
    '终章.md',
    '番外二.md',
    '尾声.md',
    '第5章 后记.md',
    '第八章.md',
  ];
  expect(paths.sort(compareNaturalPath)).toEqual([
    '序章 雾里.txt',
    '一.md',
    '二.md',
    '三.md',
    '第5章 后记.md',
    '第八章.md',
    '十.md',
    '终章.md',
    '尾声.md',
    '番外二.md',
  ]);
  expect(['02 序章.md', '01 尾声.md'].sort(compareNaturalPath)).toEqual(['01 尾声.md', '02 序章.md']);
});
it('卷名折叠后碰巧同序时仍整卷相邻，目录读取次序不影响交稿结构', () => {
  const input = ['第1卷/第十章.md', '第01卷/第二章.md', '第1卷/第一章.md', '第01卷/第三章.md'];
  const sorted = input.slice().sort(compareNaturalPath);
  expect(sorted).toEqual(input.reverse().sort(compareNaturalPath));
  expect(sorted.map((p) => p.split('/')[0])).toEqual(['第01卷', '第01卷', '第1卷', '第1卷']);
});

import { chapterQuery, nextChapterName } from '../src/shared/natural-sort';

it.each([
  ['第一卷', '二卷', '卷三', '第10卷', '十一卷'],
  ['卷一 启程', '第二卷 重聚', '卷０３ 尾声', '第九卷', '卷十二'],
  ['上卷', '中卷', '下卷'],
  ['1章.txt', '二章-河畔.md', '章三.md', '第七章.md', '章十 雨.md'],
])('省略前缀和把单位写在数字前时仍按卷章序排列，从 %s 开始', (...names) => {
  const original = names.filter((v): v is string => typeof v === 'string');
  const sorted = original
    .map((v) => 'manuscript/' + v + '/稿子.md')
    .reverse()
    .sort(compareNaturalPath);
  expect(sorted.map((file) => file.split('/')[1])).toEqual(original);
});
it('查找卷和章使用相同的数字，但不把普通标题和章节数混淆', () => {
  expect(chapterQuery('第二卷 12')('二卷 · 章十二 重逢')).toBe(true);
  expect(chapterQuery('卷二 012')('第二卷 · 十二章 余音')).toBe(true);
  expect(chapterQuery('12')('卷十二 · 章二 重逢')).toBe(false);
  expect(chapterQuery('第一卷')('一卷书信 · 第十章')).toBe(false);
  expect(chapterQuery('第一回')('一回头 · 序章')).toBe(false);
  expect(chapterQuery('第九回')('第十回 百转九回')).toBe(false);
  expect(chapterQuery('上卷')('上卷 · 第九章')).toBe(true);
});
it.each([
  [['二章 远山.md', '九章 暮雨.txt'], '十章'],
  [['章012-山.md', '章007-舟.md'], '章013'],
  [['三回.md', '七回.md'], '八回'],
  [['一回头.md', '十年前.md'], '第三章'],
])('承接省略第的章号拼法 %j', (names, expected) => expect(nextChapterName(names as string[])).toBe(expected));
