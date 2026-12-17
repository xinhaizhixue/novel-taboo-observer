import { describe, expect, it } from 'vitest';
import type { ObserverComment } from '../src/shared/types.js';
import { makeAnchor, relocateComment } from '../electron/main/observer.js';
import { hashText } from '../electron/main/utils.js';

function comment(content: string, quote: string): ObserverComment {
  const start = content.indexOf(quote);
  return {
    id: 'OBS-1',
    issueType: '连续性',
    severity: 'warning',
    summary: '测试',
    evidence: '测试',
    suggestedAction: '测试',
    status: 'open',
    reviewCount: 0,
    messages: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    anchor: makeAnchor('manuscript/第一章.md', content, 'snapshot-1', hashText(content), {
      quote,
      start,
      end: start + quote.length,
    })!,
  };
}

describe('Observer 不可变快照锚点', () => {
  it('前文增删后只在原引文仍逐字存在时重新定位', () => {
    const original = '门外没有人。\n\n他仍然听见了敲门声。';
    const current = '钟停在凌晨三点。\n\n门外没有人。\n\n他仍然听见了敲门声。';
    const relocated = relocateComment(comment(original, '门外没有人。'), current);
    expect(relocated.status).toBe('open');
    expect(relocated.anchor.start).toBe(current.indexOf('门外没有人。'));
  });

  it('目标文字被重写后必须标记过期，不能冒充当前意见', () => {
    const original = '门外没有人。\n\n他仍然听见了敲门声。';
    const current = '门外站着一个浑身湿透的孩子。';
    const relocated = relocateComment(comment(original, '门外没有人。'), current);
    expect(relocated.status).toBe('stale');
    expect(relocated.anchor.quote).toBe('门外没有人。');
  });
});

it('重复对白前后文达 48 字时可打开作品，唯有完整上下文唯一匹配才借用新位置', () => {
  const quote = '知道了。',
    original = '雨'.repeat(48) + quote + '停'.repeat(48);
  const next = '铃'.repeat(48) + quote + '响'.repeat(48) + original;
  const old = comment(original, quote);
  const found = relocateComment(old, next);
  expect(found.anchor.start).toBe(next.lastIndexOf(quote));
  expect(found.anchor.snapshotHash).toBe(old.anchor.snapshotHash);
  expect(found.anchor.currentHash).toBe(hashText(next));
  expect(old.anchor.start).toBe(48);
});
it('上下文同时重复，包括重叠的字串，不靠旧位置猜选一句', () => {
  for (const [original, quote, now] of [
    ['她说好。', '好。', '她说好。她说好。'],
    ['哈哈', '哈哈', '哈哈哈'],
  ]) {
    const relocated = relocateComment(comment(original, quote), now);
    expect(relocated.anchor.currentHash).toBeUndefined();
    expect(relocated.status).toBe('stale');
  }
});
it('旧句附近已重写，另一段仍有相同对白，不能把意见挪到另一段', () => {
  const before = '她收回手里的小刀，只说了一句。',
    after = '跨过门槛时，肩上的雨水还在往下滴。';
  const quote = '知道了。';
  const old = comment(before + quote + after, quote);
  const now = before + '再等等。' + after + '那孩子背过身去。' + quote;
  expect(relocateComment(old, now).status).toBe('stale');
});
it('正文变更后保留作者的取舍和待核实状态，撤回后仍可查原句', () => {
  const old = comment('她说。', '说。');
  for (const status of ['deferred', 'accepted', 'intentional', 'partial', 'unresolved'] as const) {
    expect(relocateComment({ ...old, status }, '这场雨下了很久。').status).toBe(status);
  }
});
it('负数、小数和越界位置没有授权在多个相同原句之间任选一个', () => {
  for (const [start, end] of [
    [-1, 2],
    [0.1, 1],
    [1, 3],
  ])
    expect(makeAnchor('a', '哈哈', 'id', 'h', { quote: '哈', start, end })).toBeNull();
});
