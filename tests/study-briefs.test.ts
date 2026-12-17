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
