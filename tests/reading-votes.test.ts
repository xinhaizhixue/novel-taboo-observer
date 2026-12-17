import { describe, expect, it } from 'vitest';
import { summarizeReadings, verdict, type ReadingVote, type Outcome } from '../src/shared/reading-votes';

const vote: ReadingVote = { reader: '1', source: 'model', contender: 'left', choice: 'left' };
const other: ReadingVote = { reader: '2', source: 'model', contender: 'right', choice: 'right' };

describe('盲读按题统计', () => {
  it('左右还原，逆序必须完成，位置偏差不制造赢家', () => {
    expect(verdict([vote, other], 'model', true)).toBe('win');
    expect(verdict([vote], 'model', true)).toBe('missing');
    expect(verdict([vote, { ...other, contender: 'left' }], 'model', true)).toBe('missing');
    expect(verdict([vote, { ...other, choice: 'left' }], 'model', true)).toBe('mixed');
    expect(verdict([{ ...vote, choice: 'neither' }, { ...other, choice: 'neither' }], 'model', true)).toBe('neither');
  });

  it('不混淆读者、作者、模型与知情复读', () => {
    expect(verdict([vote, { ...vote, source: 'reader', unblinded: true }], 'reader')).toBe('missing');
    expect(verdict([vote, { ...vote, source: 'author', choice: 'tie' }, { ...vote, source: 'author' }], 'author')).toBe('tie');
    expect(verdict([{ ...vote, previouslyRead: true }, vote], 'model')).toBe('missing');
  });

  it('未交稿、不可比和未评不消失', () => {
    const roster = Array.from({ length: 20 }, (_, i) => String(i));
    const results = new Map<string, Outcome>(roster.slice(0, 12).map(id => [id, 'win']));
    results.set('12', 'failed');
    expect(summarizeReadings(roster, results)).toMatchObject({ confirmedFraction: 0.6, wilson95: null, counts: { missing: 7, failed: 1 } });
    for (const id of roster.slice(13)) results.set(id, 'loss');
    const ci = summarizeReadings(roster, results).wilson95!;
    expect(ci[0]).toBeCloseTo(0.3866, 4);
    expect(ci[1]).toBeCloseTo(0.7812, 4);
    expect(() => summarizeReadings([...roster, '0'], results)).toThrow();
    expect(() => summarizeReadings(roster.slice(1), results)).toThrow();
  });
});
