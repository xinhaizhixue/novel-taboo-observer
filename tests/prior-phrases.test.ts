import { expect, it, vi } from 'vitest';
import { precedingText } from '../src/shared/prior-text';
import { discussionMatches, phraseLimit, phraseSelection } from '../src/shared/prior-phrases';
import type { ProjectFile } from '../src/shared/types';

const chapters = Array.from({length: 16}, (_, i) => ({
  path: 'manuscript/卷一/第' + (i+1) + '章.md', category: 'manuscript', hash: 'v'+i,
})) as ProjectFile[];
const path = chapters[13].path;
it('同一番话说过多次，找章时先看说法有变化的地方，同句和原序都还能查到',async()=>{
  const read=async(file:ProjectFile)=>{
    const i=chapters.indexOf(file);
    const content='纸上第'+i+'行：'+(i===2?'下回见。':i===10?'下回再说。':i===13?'哪有下回。':'下回等着，编号'+i+'。');
    return {content,hash:file.hash!};
  };
  const get=(offset:number,order:'closest'|'oldest'='closest')=>discussionMatches({text:'下回',order,offset},chapters,read);
  const r=await get(0);
  expect(r.hits.slice(0,3).map(x=>x.path)).toEqual([2,10,13].map(i=>chapters[i].path));
  expect(r.hits.slice(0,4).map(x=>x.path)).toEqual(expect.arrayContaining([0,2,10,13].map(i=>chapters[i].path)));
  const all=[...r.hits,...(await get(6)).hits,...(await get(12)).hits];
  expect(all.map(x=>x.path).sort()).toEqual(chapters.map(f=>f.path).sort());
  expect((await get(0,'oldest')).hits.map(x=>x.path)).toEqual(chapters.slice(0,6).map(f=>f.path));
});
it('讨论里不知道章号，先看最接近的改口，也能按故事顺序看到最初和最后的说法',async()=>{
  const files=[...chapters,{path:'planning/草案.md',category:'planning'} as ProjectFile];
  const read=vi.fn(async(file:ProjectFile)=>({
    content:'# 旧话 议价\n'+(file===chapters[6]?'渔船回港，那桩事重新议价。':'渔船照旧。')+'<!--停航-->',
    hash:file.hash!,
  }));
  const q={text:'渔船是什么时候重新议价的？',order:'closest' as const};
  const first=await discussionMatches(q,[...files].reverse(),read);
  expect(first.hits).toHaveLength(6);
  expect(first.total).toBe(16);
  expect(first.hits[0]).toMatchObject({path:chapters[6].path,hash:'v6',quote:'重新议价'});
  expect(read.mock.calls.map(([f])=>f)).toEqual(chapters);
  expect(JSON.stringify(first.hits)).not.toMatch(/旧话|停航/);
  for(const [order,at] of [['oldest',0],['latest',15]] as const){
    const r=await discussionMatches({...q,order},files,read);
    expect(r.hits[0].path).toBe(chapters[at].path);
    expect((await discussionMatches({...q,order,offset:12},files,read)).hits).toHaveLength(4);
  }
});
it('找章只查看可读的本部正文。跳过当前草稿、标题与批注，不因缺资料宣称全文都没提过',async()=>{
  const read=vi.fn(async(file:ProjectFile)=>file===chapters[1]?undefined:
    {content:'# 退票\n退<!--退票-->票。',hash:file.hash!});
  const q={text:'退票',order:'closest' as const,omit:chapters[0].path};
  const result=await discussionMatches(q,[chapters[0],chapters[1],{...chapters[2],unreadable:true},chapters[3]],read);
  expect(read.mock.calls.map(([f])=>f)).toEqual([chapters[1],chapters[3]]);
  expect(result).toMatchObject({hits:[],skipped:3,total:0});
  read.mockClear();
  for(const bad of [{text:'没'},{text:'地'.repeat(181)},{order:'xxx'},{offset:-1},{offset:1.2},{text:'退\0票'}])
    await expect(discussionMatches({...q,...bad} as typeof q,chapters,read)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});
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
