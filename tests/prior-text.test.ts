import { expect, it, vi } from 'vitest';
import { mentionsBefore, precedingText, priorRecords, selectedTerm } from '../src/shared/prior-text';
import type { Passage, ProjectFile, StoryFact } from '../src/shared/types';

const [a, b, c, d] = ['第一卷/第十章', '第一卷/第十一章', '第二卷/第一章', '第二卷/第二章'].map(
  (name) => 'manuscript/' + name + '.md'
);
const files = [c, a, d, b].map((path) => ({ path, category: 'manuscript', hash: 'v1' })) as ProjectFile[];
const term = '燕归';
const selection: Passage = { filePath: c, start: 30, end: 32, quote: term, hash: 'v1' };
const fact: StoryFact = {
  id: 'one',
  subject: term,
  statement: '登船',
  status: 'author-confirmed',
  category: 'character',
  updatedAt: '1',
  evidence: [{ filePath: a, quote: '一', hash: 'v1' }],
};
it('按自然卷章顺序从近到远查前文，不打开当前章和以后，优先该章最后一次出现', async () => {
  const read = vi.fn(async (file: ProjectFile) => ({
    content: '燕归。' + file.path + '𠮷。燕归。',
    hash: file.path,
  }));
  const answer = await precedingText({ path: c, term }, files, read);
  expect(read.mock.calls.map(([row]) => row.path)).toEqual([b, a]);
  expect(answer.hits.map((hit) => hit.path)).toEqual([b, a]);
  expect(answer.hits[0]).toMatchObject({
    hash: b,
    quote: term,
    start: ('燕归。' + b + '𠮷。').length,
    after: '。',
  });
  expect(answer.more).toBe(false);
  await expect(precedingText({ path: 'canon/背景.md', term }, files, read)).rejects.toThrow('当前作品');
});
it('长篇只读取命中最近的十章，区分无法读取和没有出现', async () => {
  const list = Array.from({ length: 340 }, (_, i) => ({
    ...files[0],
    path: 'manuscript/第' + (i + 1) + '章.md',
  }));
  const read = vi.fn(async () => ({ content: '燕归来。', hash: 'v' }));
  list[338].unreadable = true;
  const answer = await precedingText({ path: list[339].path, term }, list, read);
  expect(answer).toMatchObject({ more: true, skipped: 1 });
  expect(answer.hits).toHaveLength(10);
  expect(read).toHaveBeenCalledTimes(10);
  expect(answer.hits[0].path).toBe(list[337].path);
});
it('选中一词只展示光标前的本章内容，支持带书名号、换行和复合字符的前文', () => {
  const text = '燕归𠮷。\r\n燕归再来。燕归以后的秘密';
  const hits = mentionsBefore(text, c, 'dirty', term, text.lastIndexOf(term), 3);
  expect(hits).toHaveLength(2);
  expect(hits[0]).toMatchObject({
    before: '燕归𠮷。 ',
    quote: term,
    after: '再来。',
    start: '燕归𠮷。\r\n'.length,
  });
  expect(JSON.stringify(hits)).not.toContain('秘密');
  expect(selectedTerm('  《燕归》 ')).toEqual('燕归');
  for (const bad of ['\n', '…', '  ？。', '燕\n归', '甲'.repeat(41)]) expect(selectedTerm(bad)).toBe('');
});
it('一条记录所依赖的原句必须全部在选区前，无依据、跨章后文或当前未存版本都不提前透露', () => {
  const now = { filePath: c, quote: '燕归', start: 8, end: 10, hash: 'v1' };
  const records: StoryFact[] = [
    fact,
    { ...fact, id: 'two', evidence: [now] },
    { ...fact, id: 'invalid', evidence: [{ ...now, start: 35, end: 25 }] },
    { ...fact, id: 'partial', evidence: [{ ...now, start: undefined }] },
    { ...fact, id: 'empty', evidence: [{ ...now, quote: '' }] },
    { ...fact, id: 'after', evidence: [{ ...now, start: 32, end: 34 }] },
    { ...fact, id: 'maybe', status: 'agent-inferred' },
    { ...fact, id: 'unknown', evidence: [] },
    { ...fact, id: 'missing', needsCheck: true },
    { ...fact, id: 'later', evidence: [...fact.evidence, { ...now, filePath: d }] },
    { ...fact, id: 'updated', evidence: [{ ...now, hash: 'v2' }] },
  ];
  const prior = (draft: Passage) =>
    priorRecords({ files, facts: records }, draft, term).map((row) => row.fact.id);
  expect(prior(selection)).toEqual(['two', 'one']);
  expect(prior({ ...selection, hash: 'dirty' })).toEqual(['one']);
});
