import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter';
import { IdeaStore } from '../electron/main/ideas';
import { hashText } from '../electron/main/utils';
import {
  ideaPacket, seriesFromIdeas, sourceOf, writingRequest, discussionMaterial, isFreeTalk,
  type Bookmark, type IdeaState, type IdeaTurn,
} from '../src/shared/ideas';
import { parseBriefs } from '../src/shared/writing-study';
import { selectedTalk, startChoice } from '../src/shared/selected-talk';
import { ideaPrompt, writingPractice } from '../electron/main/agents/idea-partner';
import { practiceInBook, practiceTradeoff, placePractice, practiceRequest } from '../src/shared/try-in-chapter';
import { discussionWindow } from '../src/shared/discussion-window';
import { readLines, readingBlocks, textOfLine, type LineRef } from '../src/shared/idea-lines';
import { directionExcerpt } from '../src/shared/direction-notes';
import type { NavigationProposal } from '../src/shared/types';
import { randomUUID } from 'node:crypto';
import { Notebooks } from '../electron/main/study/notebooks';
import { WritingWorkshop } from '../electron/main/study/workshop';
import { makeSpread } from '../src/shared/blind-book';
import { batchPlan } from '../src/shared/study-batches';
import { lenses } from '../src/shared/study-reading';

const roots: string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{force:true,recursive:true});});
const one=hashText('first'),two=hashText('second');
const ask={type:'ask',model:'local',effort:'high',angle:'talk',author:'一开始只有一把伞。'};
const content={reply:'街角那把伞，要不要给他？\n有人在等。',clues:[{kind:'person' as const,text:'店员也要下班。'}]};
const json=JSON.stringify(content);
const lesson={reply:'这一停读着挺好。',quote:'他往门外看了看。',example:'他撩起门帘，等着。',change:'看得见他在等，也更早知道了。'};
it('作者练笔只送本次选读稿核对原句。后续可讨论，正文与摘记只得明确留下的几字',async()=>{
  let next=JSON.stringify(lesson);
  const {store,calls,base,adapter}=await fixture(async()=>next);
  const path='manuscript/雨天.md',value='# 出门\n\n他往门外看了看。<!--批注不要带-->\n接着下雨。',hash=hashText(value);
  const request={...ask,angle:'learn',author:'这儿太急了吗？',pages:[{path,hash}]};
  const sent=await store.change(one,'',request,async()=>({path,hash,content:value}));
  const again=await new IdeaStore(base,adapter).read(one);
  const t=again.turns[0];
  expect(sent.revision).toBe(again.revision);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({readOnly:true,isolateTools:true,ignoreUserConfig:true,networkAccess:false});
  expect(calls[0].prompt).toContain('接着下雨');
  expect(calls[0].prompt).not.toMatch(/出门|批注不要带|manuscript/);
  expect(t.receipt).toMatchObject({promptVersion:'story-practice-1',state:'completed'});
  expect(t.answer?.reply).toContain('原话 · 雨天\n'+lesson.quote);
  expect(t.answer?.reply).toContain('试笔 · 未改原稿\n'+lesson.example);
  expect(t.answer?.practice).toEqual({path,hash,quote:lesson.quote,example:lesson.example});
  const pair=practiceInBook(again,t)!;
  expect(placePractice(pair,{path,hash,content:value})).toMatchObject({before:'',quote:lesson.quote,example:lesson.example});
  expect(practiceRequest(pair)).toContain(lesson.example);
  const tradeoff=practiceTradeoff(again,t);
  expect(tradeoff).toBe(lesson.change);
  expect(practiceRequest(pair)).not.toContain(lesson.change);
  expect(practiceRequest({...pair,tradeoff})).toContain(lesson.change);
  const held={...again,pins:[mark(t,{quote:'早知道',paused:true})]};
  expect(practiceInBook(held,t)?.example).toEqual(lesson.example);
  expect(practiceTradeoff(held,t)).toBeUndefined();
  expect(practiceRequest(pair)).not.toMatch(/批注|雨天|这儿太急|他在等|接着下雨/);
  expect(practiceInBook(again,{...t,hidden:true})).toBeUndefined();
  expect(practiceInBook(again,{...t,problem:'未能核对'})).toBeUndefined();
  expect(practiceInBook(again,{...t,answer:{...t.answer!,reply:'另一种说法'}})).toBeUndefined();
  expect(practiceInBook({...again,pins:[mark(t,{quote:'撩起',paused:true})]},t)).toBeUndefined();
  expect(()=>placePractice(pair,{path,hash:two,content:value})).toThrow(/变动/);
  expect(()=>placePractice(pair,{path,hash,content:value+'<!--'+lesson.quote+'-->'})).toThrow(/唯一/);
  expect(t.answer?.clues).toEqual([]);
  expect(ideaPacket(again,'traces',false).text).toContain('试笔不是正文');
  for(const mode of ['map','chosen','traces'] as const)expect(ideaPacket(again,mode,true).text).toBe('');
  const saved=await store.change(one,again.revision,{type:'mark',pin:mark(t,{quote:'撩起门帘'})});
  for(const mode of ['map','chosen','traces'] as const){
    const packet=ideaPacket(saved,mode,true).text;
    expect(packet).toContain('撩起门帘');
    expect(packet).not.toMatch(/这儿太急|门外|等着|知道了/);
  }
  next=json;
  await store.change(one,saved.revision,ask);
  expect(calls[1].prompt).toContain(lesson.example);
  expect(calls[1].prompt).not.toContain('接着下雨');
  const old={...again,turns:[{...t,receipt:{...t.receipt!,promptVersion:'story-talk-pages-3'}}]};
  expect(ideaPacket(old,'traces',true).text).toContain('这儿太急');
});

it('选读中多处相同的原句可以讨论，不能擅自挑一处带回原章',()=>{
  const book={revision:'',turns:[],pins:[]};
  const p={path:'manuscript/一.md',hash:one,text:lesson.quote};
  const raw=JSON.stringify(lesson);
  expect(writingPractice(book,'读读看',[{...p,text:p.text+p.text}]).parse(raw).practice).toBeUndefined();
  expect(writingPractice(book,'读读看',[p,{...p,path:'manuscript/二.md',hash:two}]).parse(raw).practice).toBeUndefined();
});
it('练笔也可只评不写。摘自本轮输入的原句另标，早先说过或自行拼接的句子不足以证明这次读过',async()=>{
  let response=JSON.stringify(lesson);
  const {store,calls}=await fixture(async()=>response);
  const q={...ask,angle:'learn',author:'这回没贴稿子'};
  let book=await store.change(one,'',{...q,author:'请看一下。'+lesson.quote});
  expect(book.turns[0].answer?.reply).toContain('原话 · 这次我的话');
  expect(book.turns[0].answer?.practice).toBeUndefined();
  for (const bad of [lesson,{...lesson,quote:'这回贴稿子'},{...lesson,quote:'这回',change:''},
    {...lesson,quote:'这回',example:'这回'},{...lesson,quote:'这回',example:'们'.repeat(601)}]){
    response=JSON.stringify(bad);
    book=await store.change(one,book.revision,q);
    expect(book.turns.at(-1)?.problem).toBeTruthy();
    expect(book.turns.at(-1)?.answer).toBeUndefined();
    expect(book.turns.at(-1)?.receipt?.calls).toHaveLength(1);
  }
  response=JSON.stringify({quote:'',change:'',example:'',reply:'就让他等在门外吧。'});
  book=await store.change(one,book.revision,q);
  expect(book.turns.at(-1)?.answer?.reply).toBe('就让他等在门外吧。');
  expect(calls).toHaveLength(7);
  expect(ideaPacket(book,'traces',true).text).toBe('');
});
it('一页试读不收讨论或题名。下轮可以谈这封信，写正文时只交作者亲选的句子',async()=>{
  let next=json;
  const {store,calls}=await fixture(async()=>next);
  const path='manuscript/上部/带有暗示的章名.md', raw='# 题名\n\n我数到三。<!--旁注-->\n她已经走了。';
  const hash=hashText(raw);
  const page={path,hash};
  const action={type:'listen',page,model:'local',effort:'high'};
  const read=async()=>({path,hash,content:raw});
  const before=await store.change(one,'',ask);
  const pinned=await store.change(one,before.revision,{type:'mark',pin:mark(before.turns[0])});
  next=JSON.stringify({quote:'她已经走了。',letter:'还在惦记前面的三声。',readOn:'enough',follow:'sample',fatigue:'some'});
  const sent=await store.change(one,pinned.revision,action,read);
  const turn=(await store.read(one)).turns.at(-1)!;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({readOnly:true,isolateTools:true,ignoreUserConfig:true,networkAccess:false});
  expect(calls[1].prompt).toContain('我数到三。\n她已经走了。');
  expect(calls[1].prompt).not.toMatch(/manuscript|题名|章名|旁注|伞|线索|悬念|店员/);
  expect(turn.receipt).toMatchObject({state:'completed',promptVersion:'reader-letter-1',inputHash:hashText(calls[1].prompt)});
  expect(turn.answer?.reply).toContain('到这里已满足 · 再试几章 · 有些疲劳');
  expect(turn.pages?.[0].hash).toBe(hash);
  expect(ideaPacket(sent,'traces',false).text).toContain('读者来信　还在惦记');
  expect(ideaPacket(sent,'traces',true).text).toBe(ideaPacket(pinned,'traces',true).text);
  const chosen=await store.change(one,sent.revision,{type:'mark',pin:mark(turn,{quote:'还在惦记前面的三声。'})});
  expect(ideaPacket(chosen,'traces',true).text).toContain('还在惦记前面的三声。');
  expect(ideaPacket(chosen,'traces',true).text).not.toMatch(/再试几章|已经走了/);
  next=json;
  await store.change(one,chosen.revision,ask);
  expect(calls[2].prompt).toContain('一个读者的感觉');
});

it('连读按预览顺序，只发当时选中的净稿。来信能接着聊，不能当成作者想法交给写手',async()=>{
  let next=json;
  const {store,calls}=await fixture(async()=>next);
  const files=['丙','甲','乙'].map((s,i)=>{
    const content='# 不要剧透\n\n'+['水结冰了。','他还在等。','门响了。'][i]+'<!--手写旁注-->';
    return {path:'manuscript/别告诉他'+s+'.md',content,hash:hashText(content)};
  });
  const read=async(path:string)=>files.find(f=>f.path===path)!;
  const [page,...rest]=files.map(({path,hash})=>({path,hash}));
  const first=await store.change(one,'',ask);
  const prior=await store.change(one,first.revision,{type:'mark',pin:mark(first.turns[0])});
  const action={type:'listen',page,rest,model:'local',effort:'high'};
  next=JSON.stringify({quote:'他还在等。',letter:'等到这里坐不住了。',readOn:'next',follow:'sample',fatigue:'some'});
  const sent=await store.change(one,prior.revision,action,read);
  const t=(await store.read(one)).turns.at(-1)!;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({readOnly:true,isolateTools:true,ignoreUserConfig:true,networkAccess:false});
  expect(calls[1].prompt).toMatch(/水结冰了。[\s\S]*他还在等。[\s\S]*门响了。$/);
  expect(calls[1].prompt).not.toMatch(/别告诉他|manuscript|不要剧透|手写旁注|店员|伞/);
  expect(t.receipt).toMatchObject({promptVersion:'series-letter-1',state:'completed',inputHash:hashText(calls[1].prompt)});
  expect(t.pages?.map(p=>p.hash)).toEqual(files.map(p=>p.hash));
  expect(t.answer?.reply).toContain('选读第 2 章 · 他还在等。');
  expect(ideaPacket(sent,'traces',false).text).toContain('一次连读');
  expect(ideaPacket(sent,'traces',true).text).toBe(ideaPacket(prior,'traces',true).text);
  expect(ideaPacket(sent,'map',true).text).not.toContain('坐不住');
});
it('连读缺页、换稿、重复、加暗示时不发。拼章引文或分隔文字均不是原句，重句不猜出处',async()=>{
  let quote='水。\n\n〔选读 2〕\n\n水。';
  const {store,calls}=await fixture(async()=>JSON.stringify({quote,letter:'热。',readOn:'stop',fatigue:'fresh',follow:'drop'}));
  const [page,other]=['甲','乙'].map(s=>({path:'manuscript/'+s+'.md',hash:hashText('水。')}));
  const read=async(path:string)=>({path,hash:page.hash,content:'水。'});
  const a={type:'listen',page,rest:[other],model:'local',effort:'high'};
  for(const bad of [{rest:[]},{rest:[page]},{rest:[{...other,hash:two}]},{rest:Array(60).fill(other)},{author:'喜欢吗'}])
    await expect(store.change(one,'',{...a,...bad},read)).rejects.toThrow();
  expect(calls).toHaveLength(0);
  const bad=await store.change(one,'',a,read);
  expect(bad.turns[0].problem).toContain('引文');
  expect(bad.turns[0].answer).toBeUndefined();
  quote='〔选读 2〕';
  const again=await store.change(one,bad.revision,a,read);
  expect(again.turns[1].problem).toContain('引文');
  quote='水。';
  const ok=await store.change(one,again.revision,a,read);
  expect(ok.turns[2].answer?.reply).toContain('读到这里 · 水。');
});
it('单章来信拒绝越权、冗余作者暗示和无原文支持的引语。失败留存一次用量',async()=>{
  const {store,calls}=await fixture(async()=>JSON.stringify({quote:'她来了',letter:'喜欢。',readOn:'stop',fatigue:'fresh',follow:'drop'}));
  const path='manuscript/第二章.md',hash=hashText('她走了。');
  const a={type:'listen',page:{path,hash},model:'local',effort:'high'};
  const read=async()=>({path,hash,content:'她走了。'});
  await expect(store.change(one,'',a)).rejects.toThrow('当前作品');
  await expect(store.change(one,'',{...a,author:'务必说喜欢'},read)).rejects.toThrow();
  await expect(store.change(one,'',{...a,page:{path,hash:two}},read)).rejects.toThrow('变化');
  expect(calls).toHaveLength(0);
  await store.change(one,'',a,read);
  const t=(await store.read(one)).turns[0];
  expect(t.answer).toBeUndefined();
  expect(t.problem).toContain('引文');
  expect(t.receipt?.calls).toHaveLength(1);
  expect(t.receipt?.state).toBe('failed');
});
it('同一轮选读的章节按预览版本另送，保留来源，不把正文、旁注和文件位置当作者发言反复传递',async()=>{
  const {store,calls,file}=await fixture();
  const path='manuscript/work-1/前章.md';
  const value='# 初稿题注\n\n她在门口。<!--手记-->\n还没走。';
  const hash=hashText(value);
  const turn={...ask,pages:[{path,hash}]};
  const a=await store.change(one,'',turn,async()=>({path,hash,content:value}));
  expect(calls[0].prompt).toContain('选读正文 · 前章\n她在门口。\n还没走。');
  expect(calls[0].prompt).not.toMatch(/初稿题注|手记|manuscript|work-1/);
  expect(calls[0]).toMatchObject({readOnly:true,isolateTools:true,networkAccess:false});
  const row=(await store.read(one)).turns[0];
  expect(row).toMatchObject({author:ask.author,pages:[{path,hash,characters:'她在门口。\n还没走。'.length}]});
  expect(row.receipt?.inputHash).toBe(hashText(calls[0].prompt));
  expect(await readFile(file,'utf8')).not.toMatch(/她在门口|手记/);
  expect(ideaPacket(a,'traces',true).text).not.toContain('她在门口');
  await store.change(one,a.revision,{...ask,author:'这次我想换个地方。'});
  expect(calls[1].prompt).toContain('原稿没有重发');
  expect(calls[1].prompt).not.toMatch(/选读正文|她在门口|手记/);
});
it('一轮能带着前面整段故事想下一步，只把核过版本的正文发这一次',async()=>{
  const {store,calls,file}=await fixture();
  const texts=Array.from({length:16},(_,i)=>'# 暂题\n起初'+i+'。<!--不外传-->\n'+'等。'.repeat(1600)+'收尾'+i+'。');
  const pages=texts.map((s,i)=>({path:'manuscript/第'+(i+1)+'章.md',hash:hashText(s)}));
  const get=async(path:string)=>{const i=pages.findIndex(p=>p.path===path);return {...pages[i],content:texts[i]}};
  const req={...ask,pages};
  await expect(store.change(one,'',req,async p=>p===pages[14].path?{...await get(p),hash:'f'.repeat(64)}:get(p)))
    .rejects.toThrow('已变化');
  expect(calls).toHaveLength(0);
  const a=await store.change(one,'',req,get);
  expect(calls).toHaveLength(1);
  expect(calls[0].prompt.match(/收尾(\d+)。/g)).toEqual(texts.map((_,i)=>'收尾'+i+'。'));
  expect(calls[0].prompt).not.toMatch(/暂题|不外传|manuscript/);
  expect((await store.read(one)).turns[0].pages).toHaveLength(16);
  expect(await readFile(file,'utf8')).not.toMatch(/不外传|收尾15/);
  await store.change(one,a.revision,{...ask,author:'后来呢？'});
  expect(calls[1].prompt).not.toContain('收尾15');
});
it('一轮过大时整组不发，不悄悄去掉早先选的章节',async()=>{
  const {store,calls}=await fixture();
  const content='正文。'.repeat(3500), hash=hashText(content);
  const pages=Array.from({length:16},(_,i)=>({path:'manuscript/第'+(i+1)+'章.md',hash}));
  await expect(store.change(one,'',{...ask,pages},async path=>({path,content,hash}))).rejects.toThrow('16 万');
  expect(calls).toHaveLength(0);
  expect((await store.read(one)).turns).toHaveLength(0);
});
it('只有来信能在一次请求里连读超过十六万的已选正文，仍核对末章并隔离题外话',async()=>{
  const {store,calls}=await fixture(async()=>JSON.stringify({quote:'最后的那声。',letter:'我还想见她。',readOn:'next',follow:'sample',fatigue:'some'}));
  const files=Array.from({length:17},(_,i)=>{
    const body=i===16?'哎'.repeat(7994)+'最后的那声。':'晴'.repeat(12000);
    const content='# 书名不要带走\n\n'+body+'<!--手记-->';
    return {path:'manuscript/第'+(i+1)+'章.md',content,hash:hashText(content)};
  });
  const pages=files.map(({path,hash})=>({path,hash}));
  const read=async(path:string)=>files.find(t=>t.path===path)!;
  const [page,...rest]=pages;
  const listen={type:'listen',page,rest,model:'local',effort:'high'};
  await expect(store.change(one,'',{...ask,pages},read)).rejects.toThrow('16 万');
  await expect(store.change(one,'',listen,async path=>
    path===files.at(-1)!.path?{...await read(path),hash:'e'.repeat(64)}:read(path))).rejects.toThrow('已变化');
  const last={path:'manuscript/尾声.md',hash:hashText('停')};
  await expect(store.change(one,'',{...listen,rest:[...rest,last]},async path=>
    path===last.path?{...last,content:'停'}:read(path))).rejects.toThrow('20 万');
  expect(calls).toHaveLength(0);
  const sent=await store.change(one,'',listen,read);
  expect(calls).toHaveLength(1);
  expect(calls[0].prompt).not.toMatch(/书名不要带走|手记|manuscript/);
  expect(calls[0].prompt.endsWith('最后的那声。')).toBe(true);
  expect(sent.turns[0].pages?.reduce((n,p)=>n+p.characters,0)).toBe(200000);
  expect(sent.turns[0].answer?.reply).toContain('选读第 17 章 · 最后的那声。');
  expect(ideaPacket(sent,'traces',true).text).toBe('');
});
it('越界、过长、重复、被调换或换版本的章节不能发送，试写集没有正文读取权限',async()=>{
  const {store,calls}=await fixture();
  const path='manuscript/第八章.md',hash=hashText('旧。');
  const ref={path,hash};
  const send=(pages:unknown[],body='旧。',actual=path)=>store.change(one,'',{...ask,pages},async()=>({path:actual,hash:hashText(body),content:body}));
  await expect(store.change(one,'',{...ask,pages:[ref]})).rejects.toThrow('当前作品');
  await expect(send([ref],'刚刚改过。')).rejects.toThrow('已变化');
  await expect(send([ref],'旧。','manuscript/第九章.md')).rejects.toThrow('已变化');
  await expect(send([ref,ref])).rejects.toThrow('已选');
  const long='大'.repeat(12001);
  await expect(send([{path,hash:hashText(long)}],long)).rejects.toThrow('太长');
  for (const pages of [
    [{...ref,path:'planning/计划.md'}],[{...ref,path:'manuscript/../点子.md'}],[{...ref,text:'旁注'}],
    [ref,ref,ref,ref],[],
  ])await expect(send(pages)).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect((await store.read(one)).turns).toHaveLength(0);
});
async function fixture(reply=async()=>json){
  const base=await mkdtemp(path.join(os.tmpdir(),'novel-ideas-'));
  roots.push(base);
  const calls:AdapterRunOptions[]=[];
  const adapter:AgentAdapter={
    id:'codex',
    info:async()=>({id:'codex',name:'test',command:'test',available:true,capabilities:{} as never}),
    run(input){
      calls.push(input);
      return {
        process:{} as never,
        completed:reply().then(finalMessage=>({
          exitCode:0,finalMessage,raw:['{"type":"turn.completed","usage":{"input_tokens":70,"cached_input_tokens":30,"output_tokens":20}}'],
        })),
      };
    },
  };
  const store=new IdeaStore(base,adapter);
  const file=path.join(base,'discussions',one+'.json');
  return {base,store,adapter,calls,file};
}
function mark(t:IdeaTurn,overrides:Partial<Bookmark>={}):Bookmark{
  return {id:'',turn:t.id,quote:'街角那把伞',source:'reply',kind:'love',reason:'留着悬念',scope:'book',person:'',paused:false,...overrides};
}

it('放开想用同一轮原话和正文，只收文字。可继续谈和选给写手，没做的摘记不替他总结',async()=>{
  let reply=json;
  const {store,base,adapter,calls}=await fixture(async()=>reply);
  const first=await store.change(one,'',ask);
  const path='manuscript/屋后.md',value='小哥把箩筐放下了。',hash=hashText(value);
  const req={...ask,angle:'free',author:'要是都没赶上呢？',pages:[{path,hash}]};
  const read=async()=>({path,content:value,hash});
  reply='要不要听听窗外？\n\n“我没走，还在等你。”';
  await expect(store.change(one,first.revision,req,async()=>({path,content:'另一稿。',hash:hashText('另一稿。')}))).rejects.toThrow();
  const second=await store.change(one,first.revision,req,read);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({readOnly:true,isolateTools:true,ignoreUserConfig:true,networkAccess:false,pureText:true});
  expect(calls[1].schemaPath).toBeUndefined();
  expect(calls[1].prompt).not.toMatch(/clues|reply|检查步骤|推翻|重复奇遇|候选摘记/);
  for(const s of [content.reply,req.author,value])expect(calls[1].prompt).toContain(s);
  const t=second.turns.at(-1)!;
  expect(t.receipt).toMatchObject({promptVersion:'story-free-talk-1',state:'completed'});
  expect(t.angle).toBe('talk');
  expect(t.answer).toEqual({reply,clues:[]});
  const again=await new IdeaStore(base,adapter).read(one);
  expect(again.revision).toBe(second.revision);
  expect(ideaPacket(again,'traces',true).text).toContain(reply);
  const map=ideaPacket(again,'map',true).text;
  expect(map).toContain('这轮放开想，没有搭档摘记');
  expect(map).not.toContain(reply);
  reply='外头有声音。';
  const fresh=await store.change(one,again.revision,{...req,fromPages:true},read);
  expect(fresh.turns.at(-1)?.receipt?.promptVersion).toBe('story-free-pages-1');
  expect(calls[2].prompt).toContain(value);
  expect(calls[2].prompt).not.toContain(content.reply);
  expect(calls[2].prompt).not.toContain(t.answer!.reply);
  reply=json;
  await store.change(one,fresh.revision,ask);
  expect(calls[3].schemaPath).toBeTruthy();
  expect(calls[3].prompt).toContain(t.answer!.reply);
  expect(calls[3].prompt).not.toContain(value);
  const chosen=selectedTalk(again,{...startChoice(again),exchanges:[t.id]});
  expect(chosen.text).toContain(t.answer!.reply);
  expect(chosen.text).not.toContain(value);
  expect(chosen.text).not.toContain(content.reply);
  const current=await store.read(one);
  const muted=await store.change(one,current.revision,{type:'mute',turn:t.id,hidden:true});
  expect(()=>selectedTalk(muted,{...startChoice(muted),exchanges:[t.id]})).toThrow();
  await store.change(one,muted.revision,{...ask,angle:'free'});
  expect(calls[4].prompt).not.toContain(value);
  expect(calls[4].prompt).not.toContain(t.answer!.reply);
  expect(calls[4].prompt).toContain('外头有声音。');
});
it('放开想也不接受超出可保存长度的回复，没有半截原话混进以后讨论',async()=>{
  const {store,base,adapter,calls}=await fixture(async()=>'停'.repeat(20001));
  await store.change(one,'',{...ask,angle:'free'});
  const t=(await new IdeaStore(base,adapter).read(one)).turns[0];
  expect(t.receipt?.state).toBe('failed');
  expect(t.author).toBe(ask.author);
  expect(t.answer).toBeUndefined();
  expect(calls).toHaveLength(1);
});
it('只让搭档从正文重新想一次，留下已定和拒绝的原话，不带猜想、一次、暂停或旧讨论',async()=>{
  const {store,calls}=await fixture(async()=>calls.length===1?json:JSON.stringify({reply:'她真的会走吗？',clues:[]}));
  let book=await store.change(one,'',ask);
  const source=book.turns[0];
  for(const p of [
    mark(source,{quote:'街角',kind:'keep',reason:'作者肯定的地方'}),
    mark(source,{quote:'那把伞',kind:'avoid',reason:'已经让人用过'}),
    mark(source,{quote:'要不要',kind:'love',reason:'还没拿准'}),
    mark(source,{quote:'给他',kind:'avoid',scope:'once',reason:'只管下一稿'}),
    mark(source,{quote:'有人在等',kind:'keep',paused:true,reason:'先不要讲'}),
  ])book=await store.change(one,book.revision,{type:'mark',pin:p});
  const path='manuscript/出门.md',s='他转了个身。',hash=hashText(s);
  const read=async()=>({path,content:s,hash});
  const req={...ask,pages:[{path,hash}],author:'接下来呢？',fromPages:true};
  for(const extra of [{pages:undefined},{angle:'learn'},{tryPin:book.pins[0].id}])
    await expect(store.change(one,book.revision,{...req,...extra},read)).rejects.toThrow();
  expect(calls).toHaveLength(1);
  const fresh=await store.change(one,book.revision,req,read);
  expect(calls[1].prompt).toContain('街角\n作者的分寸或理由　作者肯定的地方');
  expect(calls[1].prompt).toContain('那把伞\n作者的分寸或理由　已经让人用过');
  expect(calls[1].prompt).toContain(s);
  expect(calls[1].prompt).toContain(req.author);
  expect(calls[1].prompt).not.toMatch(/一开始只有|要不要给他|有人在等|店员|还没拿准|只管下一稿|先不要讲/);
  expect(fresh.turns.at(-1)?.receipt?.promptVersion).toBe('story-from-pages-1');
  expect(fresh.pins).toEqual(book.pins);
  await store.change(one,fresh.revision,{...ask,author:'我们再想想。'});
  expect(calls[2].prompt).toContain(ask.author);
  expect(calls[2].prompt).toContain('她真的会走吗？');
  expect(calls[2].prompt).not.toContain(s);
});
it.each(['free','talk'])('重新想时只加作者旧话，和预览相同，仍只发一次 %s',async angle=>{
  const {store,calls,base,adapter}=await fixture();
  let b=await store.change(one,'',ask);
  b=await store.change(one,b.revision,{...ask,author:'好喜欢这儿。可那件衣服只借一晚。'});
  b=await store.change(one,b.revision,{...ask,author:'后来我改了主意，就让他留着吧。'});
  const s='她推开了木门。',path='manuscript/第二章.md',hash=hashText(s);
  for(const pin of [
    mark(b.turns[0],{kind:'avoid',quote:'街角',reason:'这里已走过了'}),
    mark(b.turns[0],{source:'author',quote:'只有一把',scope:'once'}),
    mark(b.turns[1],{source:'author',quote:'那件衣服',paused:true}),
  ])b=await store.change(one,b.revision,{type:'mark',pin});
  const read=async()=>({path,content:s,hash});
  const req={...ask,author:'后来呢？',angle,fromPages:'author',pages:[{path,hash}]};
  for(const extra of [{pages:[]},{angle:'learn'},{tryPin:b.pins[0].id},{fromPages:'all'}])
    await expect(store.change(one,b.revision,{...req,...extra},read)).rejects.toThrow();
  expect(calls).toHaveLength(3);
  const page=discussionMaterial(b,req.author,'author');
  expect(page).toMatchObject({shortened:3,omitted:0});
  expect(page.text).toMatch(/这里已走过了[\s\S]+一开始[\s\S]+好喜欢这儿[\s\S]+后来我改了主意/);
  expect(page.text).not.toMatch(/那件衣服|只有一把|要不要给他|有人在等|店员|留着悬念/);
  await store.change(one,b.revision,req,read);
  expect(calls).toHaveLength(4);
  expect(calls[3].prompt).toContain(page.text);
  expect(calls[3].prompt).toContain(s);
  expect(calls[3].prompt).not.toMatch(/那件衣服|只有一把|要不要给他|有人在等|店员|留着悬念/);
  const saved=await new IdeaStore(base,adapter).read(one);
  const t=saved.turns.at(-1)!;
  expect(t.receipt?.promptVersion).toBe(angle==='free'?'story-free-author-1':'story-from-author-1');
  expect(isFreeTalk(t)).toBe(angle==='free');
  expect(saved.pins).toEqual(b.pins);
  expect(discussionMaterial(saved,'').text).toContain('有人在等');
  expect(discussionMaterial(saved,'',true).text).not.toContain('好喜欢');
});
it.each(['talk','free'])('听自己的旧话时只补回当时接的那一轮答话，保留后来的改口 %s',async angle=>{
  let reply=json;
  const {store,calls,base,adapter}=await fixture(async()=>reply);
  let b=await store.change(one,'',ask);
  reply=JSON.stringify({...content,reply:'别带我的其他回答。'});
  b=await store.change(one,b.revision,{...ask,author:'我好喜欢这一句。'});
  b=await store.change(one,b.revision,{...ask,author:'后来想想又不愿意让她等了。'});
  for(const pin of [
    mark(b.turns[0],{quote:'街角',paused:true}),
    mark(b.turns[0],{quote:'给他',scope:'once'}),
    mark(b.turns[1],{kind:'avoid',source:'author',quote:'这一句',reason:'已不合时宜'}),
  ])b=await store.change(one,b.revision,{type:'mark',pin});
  const path='manuscript/雨天.md',s='出门以后。',hash=hashText(s);
  const read=async()=>({path,hash,content:s});
  const fromPages={revision:b.revision,reply:b.turns[0].id};
  const req={...ask,angle,author:'她现在去哪？',pages:[{path,hash}],fromPages};
  for(const choice of [{revision:one},{reply:b.turns[2].id},{reply:'talk-'+randomUUID()},{more:'自己拼的答话'}])
    await expect(store.change(one,b.revision,{...req,fromPages:{...fromPages,...choice}},read)).rejects.toThrow();
  expect(calls).toHaveLength(3);
  expect(discussionMaterial(b,req.author,'author').text).not.toContain('有人在等');
  const packet=discussionMaterial(b,req.author,fromPages);
  expect(packet).toMatchObject({shortened:2,omitted:0,oneTime:[]});
  expect(packet.text).toMatch(/已不合时宜[\s\S]+一开始[\s\S]+有人在等[\s\S]+我好喜欢[\s\S]+后来想想/);
  expect(packet.text).not.toMatch(/别带我的|街角|给他|店员|留着悬念/);
  await store.change(one,b.revision,req,read);
  expect(calls).toHaveLength(4);
  expect(calls[3].prompt).toContain(packet.text);
  expect(calls[3].prompt).toContain(s);
  const saved=await new IdeaStore(base,adapter).read(one);
  const t=saved.turns.at(-1)!;
  expect(t.receipt?.promptVersion).toBe(angle==='free'?'story-free-reply-1':'story-from-reply-1');
  expect(t.receipt?.recalledRound).toBe(1);
  expect(isFreeTalk(t)).toBe(angle==='free');
  expect(saved.pins).toEqual(b.pins);
  expect(discussionMaterial(saved,'','author').text).not.toContain('有人在等');
});
it('补旧答不能跨过读者、暂停、单独讨论、失败或被省略的一轮，太长也不挤掉作者的改口',()=>{
  const turn=(id:string):IdeaTurn=>({id,at:'x',author:'作者'+id,angle:'talk',answer:content});
  const b={revision:one,turns:[turn('a'),turn('b'),turn('c')],pins:[]};
  const choice={revision:one,reply:'a'};
  for(const patch of [{hidden:true},{problem:'旧错误'},{answer:undefined},{direction:{}},
    {excerpts:[]},{author:' '},{receipt:{promptVersion:'reader-letter-1'}},{receipt:{promptVersion:'story-probe-1'}}]){
    for(const pos of [0,1]){
      const turns=b.turns.map((t,i)=>i===pos?{...t,...patch}:t) as IdeaTurn[];
      expect(()=>discussionMaterial({...b,turns},'',choice)).toThrow();
    }
  }
  b.turns[0].answer={...content,reply:'太长'.repeat(8500)};
  expect(()=>discussionMaterial(b,'',choice)).toThrow('放不下');
  b.turns[0].answer=content;
  b.turns[1].author='早年的一次回应'.repeat(140);
  b.turns.splice(2,0,...Array.from({length:100},(_,i)=>({...turn('d'+i),author:'这句'.repeat(155)})));
  expect(discussionMaterial(b,'','author').text).not.toContain('早年的一次回应');
  expect(()=>discussionMaterial(b,'',choice)).toThrow();
});
it('作者旧话不收读者、代问、推演、停用或失败；长对话保留后来的改口并标明缺段',()=>{
  const turn=(id:string,version='story-talk-4'):IdeaTurn=>({
    id,at:'x',angle:'talk',author:id,answer:content,receipt:{promptVersion:version} as IdeaTurn['receipt'],
  });
  const book={revision:'',pins:[],turns:[
    turn('本来打算走东门'),turn('读者的话','reader-letter-1'),turn('试写想法','story-practice-1'),
    turn('临时代问','story-path-check-1'),turn('推演疑问','story-probe-1'),
    {...turn('另看一段'),excerpts:[]},{...turn('单独推演'),aside:{pinId:'1',turnId:'a',hash:one}},
    {...turn('已经藏了'),hidden:true},{...turn('失败原话'),problem:'停了'},
    ...Array.from({length:53},(_,i)=>turn('甲'.repeat(440)+i)),
    turn('东门不去了，绕回去。'),
  ]};
  const seen=discussionMaterial(book,'出门','author');
  expect(seen.text).not.toMatch(/读者的话|试写想法|临时代问|推演疑问|另看一段|单独推演|已经藏了|失败原话|那把伞|店员/);
  expect(seen.text).toMatch(/本来打算走东门[\s\S]*未附上[\s\S]*东门不去了/);
  expect(seen.omitted).toBeGreaterThan(0);
  expect(seen.shortened+seen.omitted).toBe(55);
  expect(seen.text.length).toBeLessThanOrEqual(16400);
});
it('沿上轮疑问推演只取本轮可见的摘记。不是作者的新决定，原文、不相干的线索和输入框不重发',async()=>{
  const gap='旁人把柜台搬到门外以后，她还有必要排队吗？';
  const {store,calls,adapter,base}=await fixture(async()=>calls.length===1
    ? JSON.stringify({...content,clues:[{kind:'person',text:'另有一条猜测'},{kind:'gap',text:gap}]}) : json);
  const first=await store.change(one,'',ask);
  const source=first.turns[0];
  const test={type:'probe',turn:source.id,model:'local',effort:'high'};
  await expect(store.change(one,first.revision,{...test,author:'不要擅自添加'})).rejects.toThrow();
  const paused=await store.change(one,first.revision,{type:'mark',pin:mark(source,{source:'clue',quote:'柜台',paused:true})});
  await expect(store.change(one,paused.revision,test)).rejects.toThrow(/疑问/);
  const next=await store.change(one,paused.revision,{type:'remove',id:paused.pins[0].id});
  await expect(store.change(one,first.revision,test)).rejects.toThrow(/变化/);
  await store.change(one,next.revision,test);
  const saved=await new IdeaStore(base,adapter).read(one);
  expect(calls).toHaveLength(2);
  expect(calls[1].prompt).toContain(gap);
  expect(calls[1].prompt).toContain(content.reply);
  expect(calls[1].prompt).not.toContain('另有一条猜测');
  expect(saved.turns[1].receipt).toMatchObject({promptVersion:'story-probe-1',state:'completed'});
  expect(saved.turns[1].author).not.toContain(gap);
  expect(ideaPacket(saved,'traces',true).text).not.toContain(saved.turns[1].author);
  await expect(store.change(one,saved.revision,test)).rejects.toThrow(/疑问/);
});

it('没有明说疑问也能另请搭档试走最新一条路。不能以此重发停用或未选择的材料', async () => {
  const path='让他自己带着钥匙进去，秋天再来结账。';
  const {store,calls,base,adapter}=await fixture(async()=>calls.length===1
    ? JSON.stringify({...content,clues:[{kind:'person',text:'柜缝里的钥匙'},{kind:'path',text:path}]})
    : JSON.stringify({reply:'要是隔天就走呢？',clues:[]}));
  const first=await store.change(one,'',ask);
  const t=first.turns[0];
  const probe={type:'probe',turn:t.id,model:'local',effort:'high'};
  await expect(store.change(one,first.revision,probe)).rejects.toThrow('疑问');
  const tryPath={...probe,basis:'path'};
  await expect(store.change(one,first.revision,{...tryPath,text:'另一种说法'})).rejects.toThrow();
  const paused=await store.change(one,first.revision,{type:'mark',pin:mark(t,{source:'clue',quote:'自己带着',paused:true})});
  await expect(store.change(one,paused.revision,tryPath)).rejects.toThrow('停用');
  const next=await store.change(one,paused.revision,{type:'remove',id:paused.pins[0].id});
  await store.change(one,next.revision,tryPath);
  const saved=await new IdeaStore(base,adapter).read(one);
  expect(calls).toHaveLength(2);
  expect(calls[1].prompt).toContain(path);
  expect(calls[1].prompt).not.toMatch(/柜缝|上.+搭档留了一处疑问/);
  expect(saved.turns[1].receipt).toMatchObject({promptVersion:'story-path-check-1',state:'completed'});
  expect(ideaPacket(saved,'traces',false).text).toContain('要是隔天就走呢');
  expect(ideaPacket(saved,'traces',true).text).not.toContain('要是隔天就走呢');
  await expect(store.change(one,saved.revision,tryPath)).rejects.toThrow('停用');
});

it.each(['path','gap'] as const)('沿用上轮同一批原稿试走 %s。核对版次再发，不混进写作',async kind=>{
  const clue='她明天换条路走。';
  const {store,calls,base,adapter}=await fixture(async()=>calls.length===1
    ? JSON.stringify({...content,clues:[{kind,text:clue}]})
    : JSON.stringify({reply:'那就见不到卖鱼的了。',clues:[]}));
  const path='manuscript/转弯.md',value='# 去年\n\n鱼摊上那把秤还在。<!--不带手记-->',hash=hashText(value);
  const read=async()=>({path,hash,content:value});
  const first=await store.change(one,'',{...ask,pages:[{path,hash}]},read);
  const request={type:'probe',turn:first.turns[0].id,...(kind==='path'?{basis:'path'}:{}),model:'local',effort:'high',reread:true};
  await expect(store.change(one,first.revision,request)).rejects.toThrow(/当前作品/);
  await expect(store.change(one,first.revision,request,async()=>({...await read(),hash:two}))).rejects.toThrow(/变化/);
  await expect(store.change(one,first.revision,{...request,pages:[{path,hash:two}]},read)).rejects.toThrow();
  expect(calls).toHaveLength(1);
  await store.change(one,first.revision,request,read);
  const saved=await new IdeaStore(base,adapter).read(one);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({readOnly:true,isolateTools:true,networkAccess:false});
  expect(calls[1].prompt).toContain(clue);
  expect(calls[1].prompt).toContain('选读正文 · 转弯\n鱼摊上那把秤还在。');
  expect(calls[1].prompt).not.toMatch(/没收到正文|去年|手记|manuscript/);
  expect(saved.turns[1].pages).toEqual(first.turns[0].pages);
  expect(saved.turns[1].receipt?.promptVersion).toBe(kind==='path'?'story-path-check-pages-1':'story-probe-pages-1');
  expect(ideaPacket(saved,'traces',false).text).toContain('那就见不到卖鱼的了');
  expect(ideaPacket(saved,'traces',true).text).not.toContain('那就见不到卖鱼的了');
  expect(discussionMaterial(saved,'还要去吗？','author').text).not.toContain(saved.turns[1].author);
});

it('上轮未选读时不承诺已核对原文，未指定重读时也不自动读回前章',async()=>{
  const {store,calls}=await fixture(async()=>JSON.stringify({...content,clues:[{kind:'gap',text:'明天呢？'}]}));
  const path='manuscript/外头.md',value='远处的小贩看了一眼。',hash=hashText(value);
  const read=async()=>({path,hash,content:value});
  const probe={type:'probe',model:'local',effort:'high'};
  const first=await store.change(one,'',ask);
  await expect(store.change(one,first.revision,{...probe,turn:first.turns[0].id,reread:true},read)).rejects.toThrow(/上轮/);
  const second=await store.change(one,first.revision,{...ask,pages:[{path,hash}]},read);
  const third=await store.change(one,second.revision,{...probe,turn:second.turns[1].id},async()=>{throw Error('不该读');});
  expect(third.turns[2].pages).toBeUndefined();
  expect(calls[2].prompt).not.toContain('远处的小贩');
  expect(calls[2].prompt).toContain('没收到正文原件');
});

function linesFixture(){
  const first='manuscript/第二章.md',last='manuscript/第十章.md';
  const raw=new Map([[first,'# 藏起来的题名\r\n\r\n答应了她。<!--旧页手记-->\n\n别急。'],
    [last,'第十章 无关的题名\n\n她改口了。\n\n“我答应的是谁？”又说了后半句。']]);
  function ref(path:string,word:string):LineRef{
    const body=raw.get(path)!;
    const start=body.indexOf(word);
    return {path,hash:hashText(body),start,end:start+word.length};
  }
  const read=async(path:string)=>{
    const value=raw.get(path)!;
    return {path,content:value,hash:hashText(value)};
  };
  const excerpts=[ref(first,'答应'),ref(last,'改口'),ref(last,'我答应的是谁？')];
  const request={type:'crossread',model:'test',effort:'high',excerpts,author:'他说过同一句吗？'};
  return {read,excerpts,first,last,ref,request,raw};
}

it('原句对读按原版本重取。只给选段及展示的上下文，问答和摘记不进入下一轮或写作',async()=>{
  const {store,calls,file}=await fixture();
  const {read,request,excerpts}=linesFixture();
  const book=await store.change(one,'',{...ask,author:'旧讨论里另一个说法'});
  const b=await store.change(one,book.revision,request,read);
  const lines=await readLines(excerpts,read);
  expect(lines.map(v=>v.quote)).toEqual(['答应','改口','我答应的是谁？']);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({readOnly:true,isolateTools:true,networkAccess:false});
  const prompt=calls[1].prompt;
  for (const line of lines) expect(prompt).toContain(textOfLine(line));
  expect(prompt).toContain(request.author);
  expect(prompt).not.toMatch(/街角那把伞|旧讨论里另一个|旧页手记|别急。|后半句|manuscript|题名/);
  expect(prompt.split('我答应的是谁？')).toHaveLength(2);
  const turn=(await store.read(one)).turns[1];
  expect(prompt.split('她改口了。')).toHaveLength(2);
  expect(prompt).toContain('节选 2 · 第十章 · 读到这里');
  expect(prompt).not.toContain('节选 3');
  expect(turn).toMatchObject({excerpts,receipt:{inputHash:hashText(prompt),state:'completed',promptVersion:'story-excerpts-2'}});
  expect(await readFile(file,'utf8')).not.toMatch(/我答应的是谁|答应了她|旧页手记/);
  for (const writing of [true,false]) for (const mode of ['traces','map'] as const)
    expect(ideaPacket(b,mode,writing)).toEqual(ideaPacket(book,mode,writing));
  const c=await store.change(one,b.revision,{type:'mark',pin:mark(turn,{quote:request.author,source:'author'})});
  expect(ideaPacket(c,'chosen',true).text).toContain(request.author);
});

it('对读不接受调换、跨批注、越过选区、重复、改稿、缺少授权和混入其他委托',async()=>{
  const {store,calls}=await fixture();
  const {read,excerpts,first,last,request,ref,raw}=linesFixture();
  const [a,b,c]=excerpts;
  for(const invalid of [[],[a],[b,a],[b,b,c],[b,{...b,start:b.start+1},c],
    [a,ref(first,'旧页手记'),c],[ref(first,'答应了她。<!--旧页手记-->\n\n别急'),c],
    [ref(first,'题名'),b],[a,ref(last,'无关')],[a,{...c,end:100000}],
    [a,{...b,path:'canon/题名.md'}],[a,{...b,path:'manuscript/../标题.md'}],
    [{...a,hash:two},c],[a,b,{...c,hash:two}],[a,b,{...c,quote:'冒领'}],
    [a,b,c,a,b,c,a]]){
    await expect(store.change(one,'',{...request,excerpts:invalid},read)).rejects.toThrow();
  }
  await expect(store.change(one,'',request)).rejects.toThrow();
  await expect(store.change(one,'',{...request,pages:[{path:first,hash:a.hash}]},read)).rejects.toThrow();
  await expect(store.change(one,'',request,async()=>read(last))).rejects.toThrow();
  raw.set(last,raw.get(last)+'加一句。');
  await expect(store.change(one,'',request,read)).rejects.toThrow(/已变化/);
  expect(calls).toHaveLength(0);
  expect((await store.read(one)).turns).toHaveLength(0);
});

it('同章只核对一次。避开段首被切开的复合字，位置和当前选段不跟着缩进变化',async()=>{
  const word='个\uFE00', key='manuscript/先后.md';
  const text='前文'+word+'呀'.repeat(109)+'问了一句。\r\n听不见吗？';
  const hash=hashText(text);
  let n=0;
  const read=async(path:string)=>{n++;return {path,hash,content:text};};
  const ref=(s:string)=>({path:key,hash,start:text.indexOf(s),end:text.indexOf(s)+s.length});
  const rows=await readLines([ref('问了'),ref('听不见')],read);
  expect(n).toBe(1);
  expect(rows[0].before).toBe('呀'.repeat(109));
  expect(rows[1].after).toBe('');
  expect(rows[1].before).toContain('问了一句。\r\n');
  await expect(readLines([ref('个'),ref('听不见')],read)).rejects.toThrow(/完整文字/);
});

it('相接、交叠、隔着一段和隔着批注的引文，按落点合并，确实重复的第二次仍保留',async()=>{
  const path='manuscript/十.md';
  for (const distance of [0,1,33,109,110,111,219,220,221,360]){
    const content='未动。<!--题外话-->他伸手了。'+ '香'.repeat(distance)+'他伸手了。<!--另一天-->后来。没问。';
    const hash=hashText(content);
    const indexes=[0,content.indexOf('他'),content.lastIndexOf('他'),content.indexOf('后来')];
    const lines=await readLines(indexes.map(start=>({path,hash,start,end:start+2})),async()=>({path,content,hash}));
    const result=readingBlocks(lines);
    expect(result).toHaveLength(distance+3<=220?3:4);
    expect(result.map(r=>r.text).join('').split('他伸手了。')).toHaveLength(3);
    for(const b of result) {
      expect(b.text).toBe(content.slice(b.start,b.end));
      expect(b.text).not.toMatch(/题外话|另一天|没问/);
    }
    expect(result.flatMap(b=>b.selections.map(s=>s.start))).toEqual(indexes);
  }
});

it('只试一个可能，已定和拒绝仍在。尝试不回流，除非亲自从中选句',async()=>{
  let reply=json;
  const {store,calls}=await fixture(async()=>reply);
  let b=await store.change(one,'',ask);
  const pin=async(options:Partial<Bookmark>)=>{
    b=await store.change(one,b.revision,{type:'mark',pin:mark(b.turns[0],options)});
  };
  await pin({});
  await pin({quote:'一开始',source:'author',kind:'keep',reason:'不可更改'});
  await pin({quote:'要不要给他',kind:'avoid',reason:'不必送还'});
  await pin({quote:'店员也要下班',source:'clue',kind:'later',reason:'另一条路'});
  await pin({quote:'有人在等',kind:'keep',scope:'once'});
  const test={...ask,tryPin:b.pins[0].id,angle:'doubt',author:'他要是不肯来呢？'};
  const before=ideaPacket(b,'traces',false).text;
  for (const tryPin of [b.pins[2].id,b.pins[4].id,'pin-'+randomUUID()])
    await expect(store.change(one,b.revision,{...test,tryPin})).rejects.toThrow('标记');
  await expect(store.change(one,b.revision,{...test,pages:[{path:'manuscript/一.md',hash:one}]})).rejects.toThrow('当前作品');
  await expect(store.change(two,'',test)).rejects.toThrow('标记');
  expect(calls).toHaveLength(1);
  reply=JSON.stringify({reply:'他请了邻居代领。是谁去找的邻居？',clues:[]});
  b=await store.change(one,b.revision,test);
  const t=(await store.read(one)).turns.at(-1)!;
  expect(t.aside).toMatchObject({pinId:b.pins[0].id,turnId:b.turns[0].id});
  expect(t.receipt?.promptVersion).toBe('story-alternative-2');
  const input=calls[1].prompt;
  expect(input).toContain('那件事要是没做');
  expect(input).toContain('对你新想出的关键一招也这样试');
  for(const quote of ['留着悬念','不可更改','不必送还','街角那把伞',test.author])expect(input).toContain(quote);
  expect(input).not.toMatch(/另一条路|店员也要下班|有人在等|一开始只有一把伞/);
  expect(ideaPacket(b,'traces',false).text).toEqual(before);
  expect(ideaPacket(b,'traces',true).text).not.toMatch(/肯来|邻居/);
  b=await store.change(one,b.revision,{type:'mark',pin:mark(t,{quote:'邻居代领'})});
  expect(ideaPacket(b,'map',true).text).toContain('邻居代领');
  expect(ideaPacket(b,'traces',true).text).not.toMatch(/谁去找的|肯来/);
  b=await store.change(one,b.revision,{type:'mark',pin:{...b.pins[0],paused:true}});
  await expect(store.change(one,b.revision,test)).rejects.toThrow('标记');
  b=await store.change(one,b.revision,{type:'remove',id:b.pins[0].id});
  expect((await store.read(one)).turns.at(-1)?.answer?.reply).toContain('邻居代领');
  expect(calls).toHaveLength(2);
});

it('单独推演对照选读版本，前后均不混进普通问题，拒绝改过的页和其他聊法',async()=>{
  let answer=json;
  const {store,calls,base,adapter}=await fixture(async()=>answer);
  let book=await store.change(one,'',ask);
  book=await store.change(one,book.revision,{type:'mark',pin:mark(book.turns[0],{})});
  const before=ideaPacket(book,'traces',false).text;
  const path='manuscript/第3章.md',content='# 不带章题\n\n门口的钥匙让他收走了。<!--页内批注-->',hash=hashText(content);
  const read=async()=>({path,hash,content});
  const req={...ask,angle:'doubt',author:'这条站得住吗？',tryPin:book.pins[0].id,pages:[{path,hash}]};
  for(const extra of [{angle:'learn'},{angle:'free'},{fromPages:true},{pages:[{path,hash:two}]}])
    await expect(store.change(one,book.revision,{...req,...extra},read)).rejects.toThrow(/单独推演|已变化|从正文重新想/);
  expect(calls).toHaveLength(1);
  answer=JSON.stringify({reply:'改在柜台旁边等。',clues:[]});
  await store.change(one,book.revision,req,read);
  const again=await new IdeaStore(base,adapter).read(one);
  expect(again.turns[1]).toMatchObject({aside:{pinId:req.tryPin},pages:[{path,hash,characters:'门口的钥匙让他收走了。'.length}],
    receipt:{promptVersion:'story-alternative-pages-1',state:'completed'}});
  expect(calls[1].prompt).toContain('选读正文 · 第3章\n门口的钥匙让他收走了。');
  for(const text of ['街角那把伞','留着悬念',req.author]) expect(calls[1].prompt).toContain(text);
  expect(calls[1].prompt).not.toMatch(/不带章题|页内批注|一开始只有|店员也要/);
  expect(ideaPacket(again,'traces',false).text).toEqual(before);
  expect(ideaPacket(again,'traces',true).text).not.toMatch(/柜台|钥匙|站得住/);
  await store.change(one,again.revision,ask);
  expect(calls[2].prompt).not.toMatch(/柜台|钥匙|站得住/);
});

it('只拿眼前一条走法试中段，逐字核对再发送，旧方案不会在下次谈话或写作时当成作者的话', async()=>{
  const {store,calls,file}=await fixture();
  const r={id:'a',title:'尝试一',pitch:'候选甲',firstChapterGoal:'近期甲',tradeoffs:[],requiredSetup:[],risks:['风险甲'],causalChain:['起因甲','后果甲'],followUpImpact:'以后甲'};
  const plan={id:'p',status:'pending',routes:[r,{...r,id:'b',title:'尝试二',pitch:'候选乙'}]} as NavigationProposal;
  const get=async()=>[plan];
  const direction=directionExcerpt(plan,r.id)!;
  const task={...ask,angle:'middle',direction};
  await expect(store.change(one,'',task)).rejects.toThrow('走法已经变化');
  await expect(store.change(one,'',task,undefined,async()=>[{...plan,status:'confirmed',selectedRouteId:'a'}])).rejects.toThrow('走法已经变化');
  await expect(store.change(one,'',{...task,direction:{...direction,text:'改了'}},undefined,get)).rejects.toThrow('走法已经变化');
  expect(calls).toHaveLength(0);
  const book=await store.change(one,'',task,undefined,get);
  expect(calls[0].prompt).toContain(direction.text);
  expect(calls[0].prompt).toContain('待检验的设想');
  expect(calls[0].prompt).not.toContain('候选乙');
  expect(book.turns[0]).toMatchObject({author:ask.author,direction:{hash:hashText(direction.text)},receipt:{promptVersion:'story-route-2'}});
  const packed=ideaPacket(await store.read(one),'traces',true);
  expect(packed.text).toContain('推演不代表作者决定');
  expect(packed.text).not.toContain('候选甲');
  expect(await readFile(file,'utf8')).not.toContain('候选甲');
  await store.change(one,book.revision,ask);
  expect(calls[1].prompt).not.toContain('候选甲');
});
it('连续讨论核对每个输入，摘记仅用于首章，真人和模型读者只看双方共同要求和各自前文',async()=>{
  const read={follow:'sample',edit:'touch',fatigue:'some'};
  const ballot=JSON.stringify({readOn:{left:'stop',right:'next'},assessment:{left:read,right:read},
    choice:'right',reason:'读感。',leftQuote:'L1',rightQuote:'R1',
    dimensions:Object.fromEntries(Object.keys(lenses).map(k=>[k,'unknown']))});
  const answers=[json,...[1,2,3].flatMap(i=>[
    JSON.stringify({action:'write',text:'本地'+i+'。'}),
    JSON.stringify({reading:'读完。',keep:'本地'+i+'。',why:'原由。',issues:[]}),
  ]),JSON.stringify({action:'write',text:'摘记成稿。'})];
  const {store,base,calls,adapter}=await fixture(async()=>answers.shift()??ballot);
  const code='Book',owner=hashText(JSON.stringify(['study',code]));
  const talk=await store.change(owner,'',ask);
  const dir=path.join(base,'试写');
  const api=new WritingWorkshop(new Notebooks(dir),adapter);
  const orders=['开篇','续写','写第三章'];
  const state=await api.register('共创',seriesFromIdeas(code,orders.join('\n---\n'),ideaPacket(talk,'traces',true)));
  const config={id:state.book!.id,observer:true,model:'local',effort:'high' as const};
  const evidence={code,thread:randomUUID(),requests:[ask.author],chapters:orders.map((author,i)=>{
    const text='第'+(i+1)+'章\n\n同题'+(i+1)+'。';
    return {author,turn:{id:randomUUID(),text,hash:hashText(text),model:'local',effort:'high'}};
  })};
  const send=(v:unknown)=>api.attach(config.id,JSON.stringify(v));
  await expect(send(evidence)).rejects.toThrow('共创对话');
  await api.start({...config,method:'E',numbers:['Book_1','Book_2','Book_3']});
  await api.idle();
  expect((await api.state()).book!.items.map(i=>i.attempts[0]?.state)).toEqual(Array(3).fill('completed'));
  for (const edit of [
    {requests:['不同的要求']},
    {chapters:evidence.chapters.slice(0,2)},
    {chapters:[evidence.chapters[0],{...evidence.chapters[1],author:'漏字'},evidence.chapters[2]]},
    {chapters:evidence.chapters.map(c=>({...c,turn:{...c.turn,text:'修改过。'}}))},
    {chapters:evidence.chapters.map(c=>({...c,turn:{...c.turn,id:evidence.chapters[0].turn.id}}))},
  ]) await expect(send({...evidence,...edit})).rejects.toThrow('共创对话');
  const linked=(await send(evidence)).book!;
  expect(linked.items[0].conversation?.map).toContain('店员也要下班');
  expect(linked.items[0].conversation?.map).not.toContain('街角那把伞');
  await expect(send(evidence)).rejects.toThrow('不能更换');
  await expect(api.start({...config,method:'mapDraft',numbers:['Book_2']})).rejects.toThrow('首章');
  const transfer=batchPlan(linked,'transfer','local','high');
  expect(transfer.maximum).toBe(1);
  await api.combine({...config,name:'transfer',manifest:transfer.manifest,maximum:1});
  await api.idle();
  expect(calls[7].prompt).toContain('店员也要下班');
  expect(calls[7].prompt).not.toMatch(/街角那把伞|同题1/);
  const mapped=(await api.state()).book!;
  expect(() => batchPlan(linked,'mappedReading','local','high')).toThrow();
  const direct = batchPlan(mapped,'mappedReading','local','high');
  expect(direct.maximum).toBe(2);
  expect(direct.jobs).toHaveLength(1);
  expect(direct.rows.map(i=>i.brief.number)).toEqual(['Book_1']);
  expect(makeSpread(mapped,mapped.items[1],'mappedClient')).toBeFalsy();
  const spread=makeSpread(mapped,mapped.items[2],'coauthor')!;
  expect(spread.notes).toContain(ask.author);
  expect(spread.notes).not.toMatch(/店员也要下班|街角那把伞/);
  expect(spread.papers[0].prior).toBe('同题1。\n\n同题2。');
  expect(spread.papers[1].prior).toBe('本地1。\n\n本地2。');
  const plan=batchPlan(mapped,'discussReading','local','high');
  expect(plan.maximum).toBe(6);
  await api.combine({...config,name:'discussReading',manifest:plan.manifest,maximum:6});
  await api.idle();
  const done=(await api.state()).book!;
  expect(done.items.flatMap(i=>i.judgments??[]).map(j=>j.state)).toEqual(Array(3).fill('completed'));
  expect(calls).toHaveLength(14);
  await api.combine({...config,name:'mappedReading',manifest:direct.manifest,maximum:2});
  await api.idle();
  const compared = (await api.state()).book!;
  expect(compared.items[0].attempts).toEqual(done.items[0].attempts);
  expect(compared.items[0].judgments!.slice(0,-1)).toEqual(done.items[0].judgments);
  expect(compared.items[0].judgments!.at(-1)).toMatchObject({pairing:'mappedClient',state:'completed'});
  expect(calls).toHaveLength(16);
  for (const call of calls.slice(14)) {
    expect(call.prompt).toContain('同题1。');
    expect(call.prompt).toContain('摘记成稿。');
    expect(call.prompt).not.toMatch(/本地1。|同题2。|开篇的讨论/);
  }
  const first = calls.slice(14).map(c=>c.prompt.indexOf('同题1。') < c.prompt.indexOf('摘记成稿。'));
  expect(first[0]).not.toBe(first[1]);
  expect(batchPlan(compared,'mappedReading','local','high').maximum).toBe(0);
  for(const call of calls.slice(8)){
    expect(call.prompt).toContain(ask.author);
    expect(call.prompt).not.toMatch(/街角那把伞|店员也要下班|原生连续共创|讨论原话/);
    if(call.prompt.includes('同题3。')){
      expect(call.prompt).toContain('同题1。');
      expect(call.prompt).toContain('本地2。');
    }
  }
  const file=path.join(dir,config.id+'.json');
  await writeFile(file,(await readFile(file,'utf8')).replace('店员也要下班','换掉摘记'));
  await expect(api.state()).rejects.toThrow();
});
it('只携带同一本书明确的讨论，保留原话与用量，重启后可续谈，模型想法未定',async()=>{
  const {base,store,adapter,calls}=await fixture();
  const first=await store.change(one,'',ask);
  expect(calls[0]).toMatchObject({readOnly:true,isolateTools:true,networkAccess:false,ignoreUserConfig:true,model:'local',reasoningEffort:'high'});
  expect(first.turns[0].receipt).toMatchObject({state:'completed',usage:{inputTokens:70,outputTokens:20,cachedTokens:30},inputHash:hashText(calls[0].prompt)});
  expect(first.turns[0].receipt?.calls).toHaveLength(1);
  expect(first.pins).toEqual([]);
  expect((await store.read(two)).turns).toHaveLength(0);
  const next=new IdeaStore(base,adapter);
  expect(await next.read(one)).toEqual(first);
  const a=await next.change(one,first.revision,{type:'mark',pin:mark(first.turns[0])});
  expect(a.pins[0].id).toMatch(/^pin-/);
  await next.change(one,a.revision,{...ask,author:'想想怎么收尾',angle:'middle'});
  expect(calls[1].prompt).toContain('喜欢，未定');
  expect(calls[1].prompt).toContain('留着悬念');
  expect(calls[1].prompt).toContain(content.reply);
  expect(calls[1].prompt).toContain('明早');
  expect(calls[1].sessionId).toBeUndefined();
  await next.change(two,'',{...ask,author:'换个主角'});
  expect(calls[2].prompt).not.toContain(ask.author);
  expect(calls[2].prompt).not.toContain(content.reply);
  expect(calls[2].prompt).not.toContain('留着悬念');
});
it('核实原话出处与角色范围，拒绝陈旧操作，允许更改和删除标记',async()=>{
  const {store,calls}=await fixture();
  const a=await store.change(one,'',ask), t=a.turns[0];
  for(const overrides of [{quote:'不存在'}, {source:'author' as const}, {scope:'person' as const}, {turn:'talk-'+ 'a'.repeat(36)}, {source:'clue' as const}]){
    await expect(store.change(one,a.revision,{type:'mark',pin:mark(t,overrides)})).rejects.toThrow();
  }
  expect(sourceOf(t,{source:'clue',quote:'要下班'})).toBe('店员也要下班。');
  const b=await store.change(one,a.revision,{type:'mark',pin:mark(t,{kind:'avoid',scope:'person',person:'学徒'})});
  expect(ideaPacket(b,'chosen',true).text).toContain('这条不走 · 只对学徒');
  await expect(store.change(one,a.revision,ask)).rejects.toThrow('已经变化');
  const c=await store.change(one,b.revision,{type:'mark',pin:{...b.pins[0],kind:'keep',scope:'book'}});
  expect(c.pins).toHaveLength(1);
  expect(ideaPacket(c,'chosen',true).text).toContain('已定 · 这本书');
  const d=await store.change(one,c.revision,{type:'remove',id:c.pins[0].id});
  expect(d.pins).toHaveLength(0);
  expect(d.turns).toEqual(a.turns);
  expect(calls).toHaveLength(1);
});
it('同句只在明确点选的旧轮里略去，回答、作者原话与摘记一起生效，新说的仍在',async()=>{
  const quote='今天收摊', author=quote+'，明天过来。';
  const {store,calls}=await fixture();
  const a=await store.change(one,'',{...ask,author});
  const b=await store.change(one,a.revision,{...ask,author:'他说'+author});
  const c=await store.change(one,b.revision,ask);
  const [from,other,different]=c.turns;
  const pin=mark(from,{quote,source:'author',paused:true});
  const d=await store.change(one,c.revision,{type:'mark',pin});
  expect(ideaPacket(d,'traces',true).text.split(quote)).toHaveLength(2);
  const selected={...d.pins[0],alsoPaused:[other.id]};
  for (const bad of [{id:''},{id:'pin-'+randomUUID()},{paused:false},{alsoPaused:[]},{alsoPaused:[from.id]},
    {alsoPaused:[different.id]},{alsoPaused:[other.id,other.id]},{alsoPaused:['talk-'+randomUUID()]}]) {
    await expect(store.change(one,d.revision,{type:'mark',pin:{...selected,...bad}})).rejects.toThrow();
  }
  expect((await store.read(one)).revision).toBe(d.revision);
  const saved=await store.change(one,d.revision,{type:'mark',pin:selected});
  await expect(store.change(one,d.revision,{type:'mark',pin:d.pins[0]})).rejects.toThrow('已经变化');
  const reloaded=await store.read(one);
  expect(reloaded.pins).toEqual([selected]);
  expect(reloaded.turns).toEqual(c.turns);
  for(const mode of ['map','traces'] as const) for(const writing of [true,false]){
    const text=ideaPacket(reloaded,mode,writing).text;
    expect(text).not.toContain(quote);
    expect(text).toContain('他说〔原句停用〕，明天过来。');
  }
  const e=await store.change(one,saved.revision,{...ask,author:quote+'就不回去了。'});
  expect(calls.at(-1)!.prompt.split(quote)).toHaveLength(2);
  expect(ideaPacket(e,'traces',true).text.split(quote)).toHaveLength(2);
  const f=await store.change(one,e.revision,{type:'mark',pin:{...selected,paused:false,alsoPaused:undefined}});
  expect(ideaPacket(f,'map',true).text.split(quote)).toHaveLength(5);
  const again=await store.change(one,f.revision,{type:'mark',pin:selected});
  const gone=await store.change(one,again.revision,{type:'remove',id:selected.id});
  expect(ideaPacket(gone,'map',true).text.split(quote)).toHaveLength(4);
  expect(calls).toHaveLength(4);
});
it('同轮不同出处及重叠的原话都按未改的文本处理，与标记次序无关',()=>{
  const t:IdeaTurn={id:'f',at:'',angle:'talk',author:'说过别走呀。',answer:content};
  const repeated:IdeaTurn={...t,id:'g',answer:{reply:'先说过别走呀。',clues:[{kind:'scene',text:'甲说过别走呀。乙'}]}};
  const book:IdeaState={revision:'',turns:[t,repeated],pins:['过别','说过别走','别走呀'].map((quote,i)=>
    mark(t,{quote,id:String(i),source:'author',paused:true,alsoPaused:[repeated.id]}))};
  for (const order of [book.pins,[...book.pins].reverse()]) {
    const traces=ideaPacket({...book,pins:order},'traces',true).text;
    expect(traces).toContain('先〔原句停用〕。');
    expect(traces).not.toMatch(/说过|走|呀/);
    expect(ideaPacket({...book,pins:order},'map',true).text).toContain('甲〔原句停用〕。乙');
  }
});
it('单次要求不进入下一轮讨论，用后去除逐字引用，停用整轮连带摘记与标记',async()=>{
  const {store}=await fixture();
  const a=await store.change(one,'',ask),t=a.turns[0];
  const b=await store.change(one,a.revision,{type:'mark',pin:mark(t,{scope:'once'})});
  const p=ideaPacket(b,'traces',true);
  expect(p.oneTime).toEqual([b.pins[0].id]);
  expect(p.text).toContain('街角那把伞');
  expect(ideaPrompt(b,'后来呢','doubt')).not.toContain('街角那把伞');
  expect(()=>seriesFromIdeas('a','上\n---\n下',p)).toThrow('单次');
  const c=await store.change(one,b.revision,{type:'used',ids:p.oneTime});
  expect(ideaPacket(c,'traces',true).text).not.toContain('街角那把伞');
  expect(ideaPacket(c,'chosen',true).text).toBe('');
  const d=await store.change(one,c.revision,{type:'mute',turn:t.id,hidden:true});
  expect(ideaPacket(d,'map',true).text).toBe('');
  expect(ideaPacket(d,'traces',true).text).toBe('');
  expect((await store.change(one,d.revision,{type:'mute',turn:t.id,hidden:false})).turns[0].answer).toEqual(content);
});
it('同一份讨论可带原话、摘记或只带标记，连载不能从引用里偷偷增加任务',async()=>{
  const {store}=await fixture();
  const a=await store.change(one,'',{...ask,author:'原话\n【试写】23 备选\n【资料】未定'});
  const p=ideaPacket(a,'traces',true);
  expect(p.text).toContain(content.reply);
  const m=ideaPacket(a,'map',true);
  expect(m.text).toContain('店员也要下班');
  expect(m.text).not.toContain(content.reply);
  expect(ideaPacket(a,'chosen',true).text).toBe('');
  const items=parseBriefs(seriesFromIdeas('abc','开篇\n---\n第二章\n---\n第三章',p));
  expect(items.map(i=>i.intent)).toEqual(['开篇','第二章','第三章']);
  expect(items[2].references).toContain('　【试写】');
  expect(items[0].series).toMatchObject({chapter:1,common:0});
  expect(writingRequest('开头',p.text)).toContain(content.reply);
  expect(()=>seriesFromIdeas('a','a\n---\n---',m)).toThrow();
});
it('长谈保留开端、近况和标明的决定；不能默默截断已定原话',()=>{
  const book:IdeaState={revision:'test',pins:[],turns:Array.from({length:120},(_,n)=>({
    id:String(n),author:'提问'+n+'。',angle:'talk',at:String(n),
    answer:{reply:'回话'+n+'。'+'\n'.repeat(3)+'一段。'.repeat(32),clues:[]},
  }))};
  book.pins.push(mark(book.turns[12],{quote:'回话12。',kind:'keep'}));
  const p=ideaPacket(book,'traces',true,950);
  expect(p.text.length).toBeLessThanOrEqual(950);
  for(const word of ['提问0。','回话12。','提问119。'])expect(p.text).toContain(word);
  expect(p.omitted).toBeGreaterThan(5);
  book.pins[0].reason='不省略'.repeat(250);
  expect(()=>ideaPacket(book,'traces',true,500)).toThrow('原话太多');
});
function longTalk(total=24):IdeaState {
  return {pins:[],revision:'',turns:Array.from({length:total},(_,i)=>({
    id:String(i),author:i===6?'只喜欢那个动作，别在这儿和好。':'想法（'+i+'）',at:String(i),angle:'talk',
    answer:{reply:'提议（'+i+'）'+(i===5?'递扇子':i===9?'长桥':'')+'补充。'.repeat(240),clues:[]},
  }))};
}
it('整组装得下就保持原文，空间不足先保留每句作者发言、近况和本次提到的旧设想',()=>{
  const book=longTalk();
  const raw=ideaPacket(book,'traces',true,30_000,'递扇子');
  expect(raw).toEqual(ideaPacket(book,'traces',true,30_000));
  expect(raw.text).toBe('讨论原话，按时间排列。搭档的话和摘记都是猜想，旧方案可能已经放弃，不能当作事实或授权。\n'+
    book.turns.map(t=>'作者说　'+t.author+'\n搭档说　'+t.answer!.reply).join('\n\n'));
  const p=ideaPacket(book,'traces',true,2400,'我又想到递扇子的事。');
  expect(p).toMatchObject({omitted:0,shortened:22});
  for (const turn of book.turns) expect(p.text).toContain(turn.author);
  expect(p.text).toContain(book.turns[5].answer!.reply+'\n\n作者说　'+book.turns[6].author);
  expect(p.text.endsWith(book.turns[23].answer!.reply)).toBe(true);
  expect(p.text).toContain('指代不明');
  expect(p.text).not.toContain('长桥');
  expect(ideaPacket(book,'traces',true,2400,'回到“长桥”那里。').text).toContain('长桥');
  expect(ideaPrompt(book,'回到“长桥”那里。','talk')).toContain(book.turns[9].answer!.reply);
});
it('匹配的词也不能恢复隐藏轮、暂停的原话、仅这次写作的要求或未选的回复',()=>{
  const book=longTalk();
  book.turns[6].hidden=true;
  book.pins.push(mark(book.turns[5],{quote:'递扇子',paused:true}),mark(book.turns[9],{quote:'长桥',scope:'once'}));
  const words='回头再谈递扇子和“长桥”';
  const ask=ideaPacket(book,'traces',false,2400,words);
  expect(ask.text).not.toMatch(/递扇子|长桥|那个动作/);
  const write=ideaPacket(book,'traces',true,2400,words);
  expect(write.text).not.toMatch(/递扇子|那个动作/);
  expect(write.text).toContain('长桥');
  expect(ideaPacket(book,'map',true,2400,words).text).not.toContain('提议（');
});
it('数百轮也先保最近完整的一问一答，遗漏处标出，任何长度下都不拆散词句或调换先后',()=>{
  const rows=longTalk(240).turns.map(t=>({author:t.author,note:t.answer!.reply}));
  const p=discussionWindow(rows,2000,'递扇子的事呢');
  expect(p.history).toContain(rows[5].note+'\n\n'+rows[6].author);
  expect(p.history).toContain('〔中间另有讨论，未附上〕');
  expect(p.history.endsWith(rows[239].note)).toBe(true);
  for(const size of [0,2,17,38,100,390,800,1600,4000,7700,40000]){
    const mixed=rows.slice(0,80).map(({author,note},i)=>({author,note:note.slice(0,(i*53)%455)}));
    const {history,omitted,shortened}=discussionWindow(mixed,size,'递扇子');
    expect(history.length).toBeLessThanOrEqual(size);
    const included=mixed.filter(r=>history.includes(r.author));
    expect(included.length+omitted).toBe(mixed.length);
    expect(included.filter(r=>r.note&&!history.includes(r.author+'\n'+r.note)).length).toBe(shortened);
    expect(history.split('\n').filter(s=>mixed.some(r=>s===r.author))).toEqual(included.map(r=>r.author));
    for(const line of history.split('\n').filter(l=>l.startsWith('提议')))
      expect(included.some(r=>line===r.note && history.includes(r.author+'\n'+line))).toBe(true);
  }
});
it('损坏、换书、链接、未知操作均不覆盖或代发',async()=>{
  const {store,file,base,calls}=await fixture();
  await expect(store.change(one,'',{...ask,folder:'elsewhere'})).rejects.toThrow();
  await expect(store.read('../other')).rejects.toThrow();
  await mkdir(path.dirname(file));
  await writeFile(file,'{}');
  await expect(store.change(one,'',ask)).rejects.toThrow('损坏');
  expect(await readFile(file,'utf8')).toBe('{}');
  await writeFile(file,JSON.stringify({owner:two,version:1,turns:[],pins:[]}));
  await expect(store.read(one)).rejects.toThrow('不属于');
  await rm(file);
  await symlink(path.join(base,'another'),file);
  await expect(store.read(one)).rejects.toThrow('符号链接');
  expect(calls).toHaveLength(0);
});
it('不合格回复保留失败与用户输入，不冒充回复也不重试',async()=>{
  const {store,calls}=await fixture(async()=>JSON.stringify({...content,extra:true}));
  const state=await store.change(one,'',ask);
  expect(state.turns[0]).toMatchObject({author:ask.author,receipt:{state:'failed'}});
  expect(state.turns[0].problem).toContain('不完整');
  expect((await store.read(one)).turns[0].answer).toBeUndefined();
  expect(ideaPacket(state,'traces',true).text).toBe('');
  expect(calls).toHaveLength(1);
});
it('正在讨论时拒绝并发，停止需要同一本书同一轮，持久保留取消回执', async()=>{
  let resume!:(s:string)=>void,started!:()=>void;
  const ready=new Promise<void>(r=>started=r);
  const {store}=await fixture(()=>new Promise<string>(r=>{resume=r;started();}));
  const task=store.change(one,'',ask);
  await ready;
  const active=await store.read(one);
  expect(active.working).toBe(active.turns[0].id);
  expect(store.busy).toBe(true);
  await expect(store.change(one,'',ask)).rejects.toThrow('没有结束');
  expect(()=>store.stop(two,active.working!)).toThrow();
  store.stop(one,active.working!);
  resume(json);
  const result=await task;
  expect(result.turns[0].receipt?.state).toBe('cancelled');
  expect(result.turns[0].answer).toBeUndefined();
  expect(store.busy).toBe(false);
  expect((await store.read(one)).working).toBeUndefined();
});

it('只指明这一回说的是哪句。问题原样存，回执可定位，不给它记成偏好',async()=>{
  const {store,calls,base,adapter}=await fixture(async()=>json);
  const first=await store.change(one,'',ask);
  const start=content.reply.indexOf('有人'),end=start+4;
  const point={revision:first.revision,turn:first.turns[0].id,start,end};
  const author='这个我特别喜欢。';
  const done=await store.change(one,first.revision,{...ask,author,point});
  expect(done.turns[1].author).toBe(author);
  expect(done.pins).toEqual([]);
  expect(calls).toHaveLength(2);
  expect(calls[1].prompt).toContain('第1轮搭档的回答');
  expect(calls[1].prompt).toMatch(/\n有人在等\n\n作者这一回说\n这个我特别喜欢。$/);
  const reopened=await new IdeaStore(base,adapter).read(one);
  expect(reopened.turns[1].receipt).toMatchObject({point:{turn:point.turn,start,end,round:1},promptVersion:'story-point-1'});
  expect(reopened.turns[1].receipt?.point).not.toHaveProperty('revision');
  await store.change(one,done.revision,{...ask,author:'下一回呢？'});
  expect(calls[2].prompt).not.toContain('第1轮搭档的回答');
});

it('指一句不能越过略去原话、停用、已变化的讨论或另起的独立推演',async()=>{
  const {store,calls}=await fixture(async()=>json);
  const book=await store.change(one,'',ask);
  const turn=book.turns[0].id,revision=book.revision;
  const point={revision,turn,start:0,end:5};
  for(const extra of [{fromPages:true,pages:[{path:'manuscript/旧.md',hash:one}]},{angle:'learn'},
    {point:{...point,revision:two}},{point:{...point,end:0}},{point:{...point,end:500}},
    {point:{...point,text:'另一段话'}},{point:{...point,start:4,end:3}}])
    await expect(store.change(one,revision,{...ask,point,...extra})).rejects.toThrow();
  const marked=await store.change(one,revision,{type:'mark',pin:{
    id:'',turn,kind:'love',person:'',source:'reply',scope:'once',quote:'那把伞',reason:'',paused:false,
  }});
  const rejected=async(b:IdeaState)=>expect(store.change(one,b.revision,{...ask,point:{...point,revision:b.revision}}))
    .rejects.toThrow(/原话|这句/);
  await rejected(marked);
  const paused=await store.change(one,marked.revision,{type:'mark',pin:{...marked.pins[0],scope:'book',paused:true}});
  await rejected(paused);
  const hidden=await store.change(one,paused.revision,{type:'mute',turn,hidden:true});
  await rejected(hidden);
  expect(calls).toHaveLength(1);
  expect((await store.read(one)).revision).toBe(hidden.revision);
});

it('照常选读同版正文和放开想。单次原话不借跨轮同句带回，也不按半个字符取话',async()=>{
  let output=JSON.stringify({...content,reply:'灯灭了。🌛还有明天。'});
  const {store,calls}=await fixture(async()=>output);
  const a=await store.change(one,'',ask);
  const point={revision:a.revision,turn:a.turns[0].id,start:4,end:5};
  await expect(store.change(one,a.revision,{...ask,point})).rejects.toThrow(/原话/);
  const path='manuscript/晴.md',value='出门就刮风。',hash=hashText(value);
  output='灯灭了。门还开着。';
  const b=await store.change(one,a.revision,{...ask,angle:'free',point:{...point,start:0,end:4},pages:[{path,hash}]},
    async()=>({path,hash,content:value}));
  expect(calls[1].prompt).toContain(value);
  expect(calls[1].prompt).toContain('第1轮搭档的回答');
  expect(isFreeTalk(b.turns[1])).toBe(true);
  const c=await store.change(one,b.revision,{type:'mark',pin:{
    id:'',source:'reply',turn:a.turns[0].id,kind:'love',quote:'灯灭了',reason:'',scope:'book',person:'',paused:false,
  }});
  const d=await store.change(one,c.revision,{type:'mark',pin:{...c.pins[0],paused:true,alsoPaused:[b.turns[1].id]}});
  await expect(store.change(one,d.revision,{...ask,point:{turn:b.turns[1].id,start:1,end:4,revision:d.revision}})).rejects.toThrow(/原话/);
  expect(calls).toHaveLength(2);
});
