import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter';
import { IdeaStore } from '../electron/main/ideas';
import { hashText } from '../electron/main/utils';
import {
  ideaPacket, seriesFromIdeas, sourceOf, writingRequest,
  type Bookmark, type IdeaState, type IdeaTurn,
} from '../src/shared/ideas';
import { parseBriefs } from '../src/shared/writing-study';
import { ideaPrompt } from '../electron/main/agents/idea-partner';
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
