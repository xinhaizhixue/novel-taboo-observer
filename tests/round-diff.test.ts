import { expect, it } from 'vitest';
import { restorePieces, roundDiff, readingContext, citedChanges } from '../src/shared/round-diff';

it('复核的两句可以落在不同的改动，序号始终按原稿先后，不偷换成一组前后句', () => {
  const pieces = roundDiff('外面下雪。\r\n他停了一会。\r\n热水开了。', '还在下雪。\r\n他停了一会。\r\n水壶响了。');
  const linked = citedChanges(pieces, '热水开了。', '还在下雪。');
  expect(linked.before).toBe(2);
  expect(linked.after).toBe(1);
  expect(linked.rows.map(r => r.number)).toEqual([1, 2]);
  expect(linked.rows[1].after.text).toBe('水壶响了。');
  expect(linked.rows[1].before.lead).toContain('他停了一会。');
  expect(linked.rows[0].before.tail).toContain('他停了一会。');
  expect(citedChanges(pieces, '他停了一会。', '水壶响了。').before).toBe(0);
  expect(citedChanges(pieces, '下雪。\r\n他停', '水壶响了。').before).toBeUndefined();
});

it('唯一的正文原字才能带路，章题、跨行批注和重句不能指认一处变化', () => {
  const before = '# 开头\n<!--旁批\n他抬了抬手。-->\n他抬了抬手。\n好。\n好。';
  const after = before.replace('他抬了抬手。\n好。', '他握手。\n好。');
  const pieces = roundDiff(before, after);
  const linked = citedChanges(pieces, '他抬了抬手。', '他握手。');
  expect(linked.before).toBe(1);
  expect(linked.after).toBe(1);
  expect(linked.rows).toHaveLength(1);
  expect(linked.rows[0].before.lead).not.toContain('他抬了抬手');
  expect(JSON.stringify(linked.rows)).not.toContain('旁批');
  expect(citedChanges(pieces, '开头', '好。').rows).toEqual([]);
  expect(citedChanges(pieces, '旁批', '他抬了抬手。').rows).toEqual([]);
  expect(citedChanges(roundDiff('啊啊啊', '嗯'), '啊啊', '嗯').before).toBeUndefined();
});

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
