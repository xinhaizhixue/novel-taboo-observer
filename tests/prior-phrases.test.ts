import { expect, it, vi } from 'vitest';
import { precedingText } from '../src/shared/prior-text';
import { discussionMatches, nearbyMentions, phraseLimit, phraseSelection } from '../src/shared/prior-phrases';
import type { ProjectFile } from '../src/shared/types';

const chapters = Array.from({length: 16}, (_, i) => ({
  path: 'manuscript/卷一/第' + (i+1) + '章.md', category: 'manuscript', hash: 'v'+i,
})) as ProjectFile[];
const path = chapters[13].path;
it('章内逐处看包含中间的原话，保留原文位置，遮住章题和跨行批注',async()=>{
  const quote='𠮷伯';
  const content='# '+quote+'\r\n'+quote+'到了。\n\n<!--'+quote+'回来了\n藏起来-->\n\n'+
    '甲'.repeat(130)+quote+'离过一次家。'+'乙'.repeat(130)+quote+'笑了。';
  const read=async()=>({content,hash:'local'});
  for(const order of ['oldest','closest','latest'] as const){
    const result=await discussionMatches({text:quote,order,...(order!=='closest'&&{exact:true as const})},[chapters[0]],read);
    const hit=result.hits[0];
    expect(hit.occurrences).toBe(3);
    expect(hit.before+hit.after).not.toContain('离过一次家');
    const rows=nearbyMentions({...await read(),path:hit.path},hit,0);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({quote,start:content.indexOf(quote+'离'),hash:'local',path:hit.path});
    expect(rows[1].after).toContain('离过一次家');
    expect(JSON.stringify(rows)).not.toMatch(/回来了|藏起来/);
    expect(()=>nearbyMentions({content,hash:'later',path:hit.path},hit,0)).toThrow();
    expect(()=>nearbyMentions({content,hash:'local',path:'manuscript/别章.md'},hit,0)).toThrow();
  }
});
it('逐处翻页不漏重叠短语；只有逐字查找才给出按章序的一并选读范围',async()=>{
  const q={text:'点点',order:'latest' as const};
  const read=async(f:ProjectFile)=>({content:'点'.repeat(28),hash:'saved-'+f.path});
  const result=await discussionMatches({...q,exact:true},chapters,read);
  expect(result.literalPages).toEqual(chapters.map(f=>({path:f.path,hash:'saved-'+f.path})));
  expect((await discussionMatches(q,chapters,read)).literalPages).toBeUndefined();
  const first=result.hits[0];
  expect(first.occurrences).toBe(27);
  const rows=[0,12,24].flatMap(offset=>nearbyMentions({content:'点'.repeat(28),hash:first.hash,path:first.path},first,offset));
  expect(rows.map(r=>r.start)).toEqual(Array.from({length:27},(_,i)=>i));
});
it('一并选读不给出被截短的章目，计算次数也不越过批注或未保存章',async()=>{
  const files=Array.from({length:61},(_,n)=>({...chapters[0],path:'manuscript/'+String(n)+'.md'}));
  const read=vi.fn(async()=>({content:'# 过桥\n过桥。过<!--旧话-->桥。过桥。',hash:'v1'}));
  const q={exact:true as const,text:'过桥',order:'oldest' as const};
  const large=await discussionMatches(q,files,read);
  expect(large.total).toBe(61);
  expect(large.literalPages).toBeUndefined();
  expect(large.hits.every(x=>x.occurrences===2)).toBe(true);
  read.mockClear();
  const rest=await discussionMatches({...q,omit:files[7].path},files,read);
  expect(rest.skipped).toBe(1);
  expect(rest.literalPages).toHaveLength(60);
  expect(rest.literalPages!.some(x=>x.path===files[7].path)).toBe(false);
  expect(read).toHaveBeenCalledTimes(60);
});
it('从一个叫法逐字找章，跳过分散命中和批注，先后两种次序分别显示最早和最后一处',async()=>{
  const quote='𠮷师姐';
  const twice='## '+quote+'\r\n<!--'+quote+'-->\r\n今儿'+quote+'先来。\r\n过后'+quote+'再来。';
  const read=vi.fn(async(f:ProjectFile)=>({
    content:f===chapters[0]?'师姐在这，𠮷师没来。\n𠮷<!--别带-->师姐。':
      f===chapters[1]?'# '+quote+'\n上回的事。':twice,
    hash:f.hash+'-saved'
  }));
  const q={text:quote,order:'oldest' as const,exact:true as const,omit:chapters[2].path};
  const result=await discussionMatches(q,chapters,read);
  expect(result).toMatchObject({total:13,skipped:1});
  expect(result.hits).toHaveLength(6);
  expect(result.hits[0]).toMatchObject({path:chapters[3].path,hash:'v3-saved',quote,start:twice.indexOf('今儿')+2});
  expect(result.hits[0].before).not.toContain(quote);
  const last=await discussionMatches({...q,order:'latest'},chapters,read);
  expect(last.hits[0]).toMatchObject({path:chapters.at(-1)!.path,start:twice.lastIndexOf(quote),quote});
  const rest=await discussionMatches({...q,offset:12},chapters,read);
  expect(rest.hits.map(h=>h.path)).toEqual([chapters[15].path]);
  expect(read.mock.calls.some(([f])=>f.path===q.omit)).toBe(false);
  expect((await discussionMatches({text:quote,order:'closest'},chapters.slice(0,1),read)).total).toBe(1);
});

it('原话逐字匹配全句与标点，不因长句截断或模式值不对降级为相似查找',async()=>{
  const text='“一条长街，只有面馆还开着门。”门口有人问，“这会儿还做面不做？”';
  const read=vi.fn(async()=>({content:text,hash:'x'}));
  const q={text,order:'oldest' as const,exact:true as const};
  const {hits}=await discussionMatches(q,[chapters[0]],read);
  expect(hits[0]).toMatchObject({start:0,end:text.length,quote:text});
  expect((await discussionMatches({...q,text:text.replace('，',',')},[chapters[0]],read)).hits).toEqual([]);
  read.mockClear();
  for (const bad of [{exact:'true'},{text:'试\0试'},{text:'门'.repeat(181)}])
    await expect(discussionMatches({...q,...bad} as typeof q,chapters,read)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});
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
