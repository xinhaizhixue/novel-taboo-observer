import { expect, it } from 'vitest';
import { matchesSpot, priorInquiry } from '../src/lib/passage-inquiry';
import type { BufferState } from '../src/lib/document-session';
import type { AgentTaskRecord } from '../src/shared/types';
import { sha256 } from '../src/lib/format';

it('恢复后即使标题和字句完全相同，旧选段答复不能跟到同名新章、另一部或其他版本', async () => {
  const draft = {
    workId: 'story',
    path: 'manuscript/1.md',
    content: '信封是湿的，字迹是干的。',
  } as BufferState;
  const hash = await sha256(draft.content);
  const run = {
    role: 'observer',
    scope: [draft.path],
    state: 'completed',
    observation: 'selection',
    workId: 'story',
    snapshotHash: hash,
    readingRange: { start: 0, end: 5 },
    readingQuestion: '谁寄的？',
  } as AgentTaskRecord;
  expect(matchesSpot(run, draft, hash)).toBe(true);
  expect(matchesSpot(run, draft, 'earlier')).toBe(false);
  expect((await priorInquiry(draft, run)).passage.quote).toBe('信封是湿的');
  for (const change of [
    { workId: 'other' },
    { removedFiles: [draft.path] },
    { retiredScope: { scope: [draft.path] } },
    { scope: [draft.path, 'manuscript/2.md'] },
    { state: 'failed' as const },
    { snapshotHash: 'yesterday' },
  ]) {
    const other = { ...run, ...change };
    expect(matchesSpot(other, draft, hash)).toBe(false);
    await expect(priorInquiry(draft, other)).rejects.toThrow(/重新选段/);
  }
});

it('重问保留只发送选段的决定，不能默默放回上下文', async () => {
  const draft = { workId: 'x', path: 'manuscript/a.md', content: '甲、乙、丙' } as BufferState;
  const run = {
    role: 'observer',
    scope: [draft.path],
    state: 'completed',
    observation: 'selection',
    workId: 'x',
    snapshotHash: await sha256(draft.content),
    selectedOnly: true,
    readingRange: { start: 2, end: 3 },
    readingQuestion: '此人是谁？',
  } as AgentTaskRecord;
  expect(await priorInquiry(draft, run)).toMatchObject({
    selectedOnly: true,
    passage: { quote: '乙' },
    previous: '此人是谁？',
  });
});
