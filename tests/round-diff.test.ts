import { expect, it } from 'vitest';
import { restorePieces, roundDiff, readingContext } from '../src/shared/round-diff';

it('分段恢复保留其他修改和末尾空行，空选精确还原交付版', () => {
  const before = 'A\r\n\r\nB\r\n\r\nC\r\n';
  const after = 'A!\r\n\r\nB\r\n\r\nD';
  const pieces = roundDiff(before, after);
  const ids = pieces.flatMap((part, i) => (part.changed ? [i] : []));
  expect(ids).toHaveLength(2);
  expect(restorePieces(pieces, new Set())).toBe(after);
  expect(restorePieces(pieces, new Set([ids[0]]))).toBe('A\r\n\r\nB\r\n\r\nD');
  expect(restorePieces(pieces, new Set(ids))).toBe(before);
});

it('首次成稿也可以比较，原始文本与改后各自完整', () => {
  for (const [a, b] of [
    ['', 'one'],
    ['two\n', ''],
    ['A\nB\n', 'A\nC\nB\n'],
    ['重复\n\n重复', '重复\n\n新内容'],
  ]) {
    const pieces = roundDiff(a, b);
    expect(restorePieces(pieces, new Set())).toBe(b);
    expect(restorePieces(pieces, new Set(pieces.map((_, i) => i)))).toBe(a);
  }
});

it('顺读保留相邻的实际原句与交付，不把另一处修改错放进原稿，也不改变恢复范围', () => {
  const before = '不显示。\r\n前文。\r\n\r\n旧话。\r\n\r\n旧答。\r\n\r\n结尾。\r\n末行。';
  const after = before.replaceAll('旧', '新');
  const pieces = roundDiff(before, after);
  const [a, b] = pieces.flatMap((p, i) => (p.changed ? [i] : []));
  expect(readingContext(pieces, a, 'before')).toEqual({ lead: '前文。\r\n\r\n', tail: '\r\n旧答。' });
  expect(readingContext(pieces, b, 'after')).toEqual({ lead: '新话。\r\n\r\n', tail: '\r\n结尾。' });
  expect(restorePieces(pieces, new Set([b]))).toBe(after.replace('新答', '旧答'));
});
it('新增与删段可直接连读两侧。长句、单个章头和空行边界不会拆字或重复正文', () => {
  const left = '前。\n后。',
    right = '前。\n插入。\n后。';
  const parts = roundDiff(left, right);
  expect(readingContext(parts, 1, 'before')).toEqual({ lead: '前。\n', tail: '后。' });
  expect(readingContext(roundDiff(right, left), 1, 'after')).toEqual({ lead: '前。\n', tail: '后。' });
  expect(readingContext(roundDiff('', '初稿。'), 0, 'before')).toEqual({ lead: '', tail: '' });
  const body = '🤲'.repeat(100000);
  const { lead, tail } = readingContext(
    roundDiff(body + '\r\n话\r\n' + body, body + '\r\n答\r\n' + body),
    1,
    'after'
  );
  for (const part of [lead, tail]) {
    expect(part.length).toBeLessThan(350);
    expect(part).toContain('🤲');
    expect(part).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff\r]$/u);
  }
});
