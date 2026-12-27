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
it('同章补列对应版本的引句，仍按章翻页，不多读文件，也不泄露选区之后的内容', async () => {
  const list = Array.from({ length: 13 }, (_, i) =>
    ({path:'manuscript/第'+(i+1)+'章.md', category:'manuscript', hash:'v'+i}) as ProjectFile);
  const parts = Array.from({length:8},(_,i)=>'灯灭了，'+i+'。'+'雨'.repeat(140)).join('');
  const read = vi.fn(async (f: ProjectFile) => ({ hash:f.hash, content: f===list[12]?'尚未写到的灯':parts }));
  for (const earliest of [false,true]) {
    read.mockClear();
    const input = {path:list[12].path,term:'灯',earliest};
    const page = await precedingText(input,list,read);
    expect(page.more).toBe(true);
    expect(page.hits).toHaveLength(10);
    expect(page.others).toHaveLength(10);
    expect(read).toHaveBeenCalledTimes(10);
    for (const [n,siblings] of page.others!.entries()) {
      const primary=page.hits[n];
      expect(siblings).toMatchObject({path:primary.path,more:true});
      const all=[primary,...siblings.hits];
      expect(all.map(h=>h.after.slice(0,4))).toEqual((earliest?[0,1,2,3,4,5]:[7,6,5,4,3,2]).map(i=>'灭了，'+i));
      expect(all.every(h=>h.path===primary.path && h.hash===primary.hash && parts.slice(h.start,h.end)==='灯')).toBe(true);
    }
    const next=await precedingText({...input,resumeAfter:page.hits[9].path},list,read);
    expect(next.more).toBe(false);
    expect(next.hits).toHaveLength(2);
    expect(new Set([...next.hits,...page.hits].map(x=>x.path)).size).toBe(12);
    expect(read).toHaveBeenCalledTimes(12);
    expect(JSON.stringify([page,next])).not.toContain('尚未写到');
  }
});

it('同章其他引句只在同样的别称和邻词条件下显示，不收批注和重复位置',async()=>{
  const gap='空'.repeat(140);
  const read=async (f:ProjectFile)=>({hash:f.hash,content:f.path===a
    ?'东门小燕归。'+gap+'西门燕归。'+gap+'<!--东门燕归-->东门小燕。':'东门燕归'});
  const res=await precedingText({path:c,term,alias:'小燕',near:'东门'},files,read);
  expect(res.hits.map(x=>x.path)).toEqual([b,a]);
  expect(res.others).toEqual([{path:a,hits:[expect.objectContaining({start:3,quote:term,hash:'v1'})],more:false}]);
  expect(JSON.stringify(res.others)).not.toContain('西门');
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

it('先在整章找有旁证的原句，再截取结果，别称和光标后的旁证不污染其他选择', () => {
  const text = '燕归在西门。<!--东门有燕归-->小燕在东门。' + '留'.repeat(70) + '燕归。东门。';
  const options = {alias:'小燕', near:'东门'};
  const before = mentionsBefore(text,c,'v',term,text.lastIndexOf('东门'),3,options);
  expect(before).toEqual([expect.objectContaining({quote:'小燕',start:text.indexOf('小燕')}),
    expect.objectContaining({quote:term,start:0})]);
  expect(before[1].after).not.toContain('东门有燕归');
  expect(mentionsBefore(text,c,'v',term,text.length,1,options)[0].start).toBe(text.lastIndexOf(term));
  expect(mentionsBefore(text,c,'v',term,text.length,1,{...options,earliest:true})[0].start).toBe(0);
  const hidden='燕归。<!--东门-->西门。',joined='燕<!--批注-->归';
  expect(mentionsBefore(hidden,c,'v',term,hidden.length,1,{near:'东门'})).toEqual([]);
  expect(mentionsBefore(joined,c,'v',term,joined.length,1)).toEqual([]);
  expect(mentionsBefore('燕归燕归燕归',c,'v',term,6,3,{alias:'燕'}).map(x=>x.quote)).toEqual([term,term,term]);
});

it('不同方向逐页查前文只调用授权篇目，错位的继续位置和无效词语不扩大查找',async()=>{
  const list = Array.from({length:26},(_,i)=>({...files[0],path:'manuscript/第'+(i+1)+'章.md'}));
  const read=vi.fn(async(file:ProjectFile)=>({content:'小燕在东门。燕归在别处。',hash:file.path}));
  const query={path:list[23].path,term,near:'东门',alias:'小燕'};
  for(const earliest of [true,false]){
    let resumeAfter:string|undefined;
    const all:string[]=[];
    do {
      const res=await precedingText({...query,earliest,resumeAfter},list,read);
      expect(res.hits.every(h=>h.quote===(earliest?'小燕':term)&&h.hash===h.path)).toBe(true);
      all.push(...res.hits.map(h=>h.path));
      resumeAfter=res.more?res.hits.at(-1)?.path:undefined;
    }while(resumeAfter&&all.length<25);
    const paths=list.slice(0,23).map(x=>x.path);
    expect(all).toEqual(earliest?paths:paths.reverse());
    expect(read).toHaveBeenCalledTimes(23);
    read.mockClear();
  }
  for(const resumeAfter of [query.path,list[24].path,'无效路径'])
    await expect(precedingText({...query,resumeAfter},list,read)).rejects.toThrow('重新查找');
  for(const alias of ['…','词\n尾','字'.repeat(41),3 as any])
    await expect(precedingText({...query,alias},list,read)).rejects.toThrow('范围');
  expect(read).not.toHaveBeenCalled();
});
