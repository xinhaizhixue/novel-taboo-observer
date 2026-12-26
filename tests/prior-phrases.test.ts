import { expect, it, vi } from 'vitest';
import { precedingText } from '../src/shared/prior-text';
import { phraseLimit, phraseSelection } from '../src/shared/prior-phrases';
import type { ProjectFile } from '../src/shared/types';

const chapters = Array.from({length: 16}, (_, i) => ({
  path: 'manuscript/卷一/第' + (i+1) + '章.md', category: 'manuscript', hash: 'v'+i,
})) as ProjectFile[];
const path = chapters[13].path;
const query = { path, term: '“阿清，怎么又是你？”\n门背后的铜铃一动。', phrases: true as const };

it('圈一段不需要选词。稀有说法先于高频姓名，保留所在版本、换行和一处正确的偏移', async () => {
  const special = '# 最初\r\n𠮷。<!--草稿里的铜铃-->\r\n“快关门。”\r\n门背后的铜铃也响了。';
  const read = vi.fn(async (file: ProjectFile) => ({
    content: file === chapters[0] ? special : '阿清，'.repeat(2500),
    hash: file.hash+'-actual',
  }));
  const files = [...chapters, { ...chapters[2], path: 'planning/0.md', category: 'planning' } as ProjectFile];
  const result = await precedingText(query, files.reverse(), read);
  expect(read.mock.calls.map(([f]) => f)).toEqual(chapters.slice(0, 13));
  expect(result.hits).toHaveLength(6);
  expect(result.hits[0]).toMatchObject({
    path: chapters[0].path, quote: '门背后的铜铃', start: special.indexOf('门背后'), end: special.indexOf('也响'),
    hash: 'v0-actual', after: '也响了。',
  });
  expect(result.hits[0].before).toContain('快关门。”\r\n');
  expect(result.hits[0].before).not.toContain('草稿');
  expect(new Set(result.hits.map(h=>h.path)).size).toBe(6);
  expect(result.more).toBe(false);
});

it('标题、作者注、跨注拼接和未来章节不提供证据，未能读取的篇数单列', async () => {
  const files = chapters.map((f, i)=>({...f, unreadable:i===1}));
  const read = vi.fn(async (f: ProjectFile) => f === files[3] ? undefined : {
    content:'# 铜铃一动\n铜<!--阿清门背后-->铃。', hash:'v1',
  });
  expect(await precedingText(query, files, read)).toEqual({hits:[], more:false, skipped:2});
  expect(read).toHaveBeenCalledTimes(12);
  expect(await precedingText({...query, path:files[0].path},files,read)).toEqual({hits:[], more:false, skipped:0});
  expect(read).toHaveBeenCalledTimes(12);
});

it('只从当前版本的选区取字，遮住跨边界的注释，保留罕用字，拒绝越界及叠加旧查找条件', async () => {
  const text = '门外。<!--私下说-->𠮷野夜雨<!--机密-->后来。';
  const passage = {filePath:path, hash:'draft', quote:'私下说-->𠮷野夜雨<!--机', start:text.indexOf('私下说'), end:text.indexOf('密')};
  const term = phraseSelection(text, passage);
  expect(term).toBe('𠮷野夜雨');
  expect(phraseSelection('变了。'+text, passage)).toBe('');
  const read = vi.fn(async () => ({ content:'昨日。𠮷野。', hash:'then' }));
  for (const bad of [{term:'啊。'}, {term:'铜\0铃'}, {term:'雨'.repeat(phraseLimit+1)},
    {resumeAfter:chapters[1].path}, {near:'夏日'}, {alias:'旧城'}, {earliest:true}, {trail:{} as never}]) {
    await expect(precedingText({...query,...bad},chapters,read)).rejects.toThrow();
  }
  expect(read).not.toHaveBeenCalled();
  const result = await precedingText({...query, term}, chapters, read);
  expect(result.hits[0]).toMatchObject({ start:3, end:6, quote:'𠮷野' });
});

it('词组出现很多次，仍能找出章末一处连用的原句，不继续跨过符号拼字', async()=>{
  const content = '铜铃。'.repeat(12000) + '门背后。铜铃一动。';
  const read = async()=>({content,hash:'last'});
  const {hits} = await precedingText({...query, path:chapters[1].path},chapters,read);
  expect(hits[0]).toMatchObject({start:content.lastIndexOf('铜铃'),quote:'铜铃一动'});
});
