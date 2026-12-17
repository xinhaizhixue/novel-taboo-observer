import { expect, it } from 'vitest';
import { parseBriefs } from '../src/shared/writing-study';

const header = '【试写】01 空白\r\n【要求】写第一章';
it('保留前后文与选段，书名不作路径解释', () => {
  const set = parseBriefs(
    header +
      '\n【试写】02 乙\n【要求】改一处\n【前文】一\n【前文】二\n【资料】供参考\n【写法】对白\n【原稿】窗\n门\n【选段】门'
  );
  expect(set[0]).toMatchObject({ number: '01', manuscript: '', mode: 'continue' });
  expect(set[1]).toMatchObject({
    history: ['一', '二'],
    references: '供参考',
    mode: 'dialogue',
    manuscript: '窗\n门',
    selection: '门',
  });
});
it.each([
  '',
  header + '\n' + header,
  '【试写】../a 乙\n【要求】甲',
  header + '\n【要求】再写',
  header + '\n【写法】压缩',
  header + '\n【写法】压缩\n【原稿】甲甲\n【选段】甲',
  header + '\n【前文】# 章',
  header + '<!--隐私-->',
  header + '\0',
])('拒绝范围不足或重复的输入 %#', (bad) => {
  expect(() => parseBriefs(bad)).toThrow();
});

it('拒绝不存在、指向别章或同时知情和不知情的记录', () => {
  const brief = header + '\n【前文】原句甲。\n【前文】原句乙。\n【原句记录】';
  for (const record of [
    '1｜人物｜符号\n原句乙。\n说明',
    '1｜知情范围｜符号｜此前｜甲乙｜甲乙\n原句甲。\n说明',
    '2｜不存在｜符号\n原句乙。\n说明',
  ]) {
    expect(() => parseBriefs(brief + record)).toThrow();
  }
});

it('长篇允许封存、分批执行，逐章建立版本链，不允许混入外来前文', () => {
  const bodies = Array.from({ length: 52 }, (_, i) => '【试写】' + i + ' 标题\n【要求】任务').join('\n');
  expect(() => parseBriefs(bodies)).toThrow();
  expect(parseBriefs('【连载】共同前史 51\n' + bodies).at(-1)?.series).toEqual({ chapter: 52, common: 51 });
  expect(() => parseBriefs('【连载】共同前史 52\n' + bodies)).toThrow();
  expect(() => parseBriefs('【连载】分线\n' + bodies + '\n【前文】错误')).toThrow();
  expect(() => parseBriefs('【连载】分线\n' + bodies + '\n【原稿】错误')).toThrow();
});
