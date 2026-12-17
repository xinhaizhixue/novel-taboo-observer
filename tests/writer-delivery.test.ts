import {taskPrompt} from '../electron/main/agents/prompts.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureTargets, prepareDelivery } from '../electron/main/agents/delivery.js';
import { ProjectService } from '../electron/main/project.js';
import { ContextAssembler } from '../electron/main/context.js';
import * as utils from '../electron/main/utils.js';
import { failAttempt, interruptedAttempt } from '../electron/main/agents/attempt-recovery.js';
import { RetainedChanges } from '../electron/main/write-outcome.js';
import { hashText } from '../electron/main/utils.js';
import { prepareTaskAction } from '../src/lib/agent-task.js';
import { setContextItemIncluded, addAuthorContextNote } from '../src/lib/context-pack.js';
import type { AgentRunRequest, CreativeTask } from '../src/shared/types.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root,{recursive: true,force:true}))); });
const a = 'manuscript/work-1/第7章.md';
const b = 'manuscript/work-1/第8章.md';
const request: AgentRunRequest = { role: 'writer', objective: '参考第7章，修订第8章', adapterId: 'codex', scope: [b], writePaths: [b], readPaths: [a], mode: 'revise', completionCriteria: [] };
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-delivery-')); roots.push(root);
  const project = new ProjectService('delivery');
  await project.create({ root, title: 'test', kind:'series', idea:'FIRST_WORK_IDEA' });
  await project.writeFile(a,'FIRST_ONLY',undefined,true);
  await project.writeFile(b,'B-原文-原文-末尾',undefined,true);
  return {project,root};
}
const payload = (name:string, original:string, replacement:string, kind='replace') =>
  ({summary:'result',files:[{path:name,changes:[{kind,original,replacement}]}],notes:[]});

describe('按作者授权直接交付', () => {
  it('标题不会授予修改权限，参考文件、全目录、链接路径或其他分部无法成为目标', async () => {
    const {project} = await fixture();
    const base = { title: request.objective, status: 'now', kind: 'writing', assignee: 'writer', links:[a,b] } as CreativeTask;
    const state=await project.state();
    expect(prepareTaskAction(state,base)).toMatchObject({preset:{writePaths:[]}});
    expect(prepareTaskAction(state,{...base,writePaths:[b],readPaths:[a]})).toMatchObject({preset:{writePaths:[b],readPaths:[a]}});
    for(const writePaths of [[],['manuscript'],['planning/滚动规划.md'],['manuscript/work-2/第一章.md'],['manuscript/work-1/../第一章.md']])
      await expect(captureTargets(project,{...request,writePaths})).rejects.toThrow();
    const targets = await captureTargets(project, request);
    expect(() => prepareDelivery(request,targets,payload(a,'FIRST','2'))).toThrow('未获授权');
    expect(() => prepareDelivery(request,targets,payload(b,'原文','2'))).toThrow('唯一匹配');
    expect(() => prepareDelivery(request,targets,payload(b,'','改掉整章','rewrite'))).toThrow('不一致');
    expect(() => prepareDelivery(request,targets,payload(b,'B-原文-原文-末尾','# 标题'))).toThrow('空章');
    expect(() => prepareDelivery(request,targets,payload(b,'末尾','末尾'))).toThrow('没有实际修改');
  });

  it('重复原句的选段精准替换，保留两侧，拒绝过期选段和伪造的候选证据',async () => {
    const {project} = await fixture();
    const before = await project.readFile(b);
    const input = {...request,passage:{filePath:b,start:5,end:7,quote:'原文',hash:before.hash}};
    const targets = await captureTargets(project,input);
    const output = {...payload(b,'','局部','passage'),notes:[{path:b,quote:'原文-局部',observation:'证据'}, {path:b,quote:'虚构',observation:'不采纳'}]};
    const result = prepareDelivery(input,targets,output);
    expect(result.evidence).toHaveLength(1);
    await project.publishDelivery('run',result.edits,()=>{});
    expect((await project.readFile(b)).content).toBe('B-原文-局部-末尾');
    expect(project.isAuthorEditSince(b,hashText('B-原文-局部-末尾'),0)).toBe(false);
    await expect(captureTargets(project,input)).rejects.toThrow('选段');
  });

  it('多章交付前遇到外部编辑，任一文件变化就停止整次交付',async () => {
    const {project,root} = await fixture();
    const input = {...request,writePaths:[a,b],readPaths:[]};
    const targets = await captureTargets(project,input);
    const output = {summary:'update',files:[...payload(a,'FIRST','1').files,...payload(b,'末尾','2').files]};
    const prepared = prepareDelivery(input,targets,output);
    await writeFile(path.join(root,b),'外部编辑');
    await expect(project.publishDelivery('fail',prepared.edits,()=>{})).rejects.toThrow('原稿已变化');
    expect((await project.readFile(a)).content).toBe('FIRST_ONLY');
    expect((await project.readFile(b)).content).toBe('外部编辑');
  });

  it('预览后重建时保留排除和作者补充，资料变化更新指纹，跨部不复用',async () => {
    const {project} = await fixture();
    const assembler = new ContextAssembler(project);
    const options = {task:request.objective,role:request.role,mode:request.mode,filePath:b,content:(await project.readFile(b)).content,readPaths:[a],writePaths:[b]};
    const pack = await assembler.build(options);
    expect(pack.items.find(item => item.source === a)?.included).toBe(true);
    const manual = setContextItemIncluded(pack,pack.items.find(item => item.source === a)!.id,false).pack;
    const extra = addAuthorContextNote(manual,'ONLY_THIS_WORK','manual').pack;
    const before = await assembler.build(options,extra);
    await project.writeFile('canon/故事正典.md','资料-2');
    const next = await assembler.build(options,before);
    expect(next.inputHash).not.toBe(before.inputHash);
    expect(next.items.filter(item => item.included).map(item=>item.content).join(' ')).toContain('ONLY_THIS_WORK');
    expect(next.items.find(item => item.source === a)?.included).toBe(false);
    expect(next.gaps.some(gap => gap.includes('排除'))).toBe(true);
    await project.eventStore.append('fact.upsert',{id:'ONE', status:'text-explicit',subject:'FIRST_ONLY',statement:'属于甲', evidence:[]});
    const second = await project.addWork('第二部');
    const other = await assembler.build({task:request.objective},next);
    expect(JSON.stringify(other)).not.toMatch(/FIRST_ONLY|FIRST_WORK_IDEA|ONLY_THIS_WORK/);
    expect(second.facts).toHaveLength(0);
    expect(second.manuscriptStats.chapterCount).toBe(1);
    expect(await project.search('FIRST_ONLY')).toHaveLength(0);
    await expect(assembler.build(options)).rejects.toThrow('其他分部');
    await project.activateWork('work-1');
    expect((await project.state()).facts).toHaveLength(1);
  });
});

it.each([false,true])('原子替换成功后验证读取中断，恢复精确的旧文，保留并标记其他进程介入的稿件 %s',async(intervene)=>{
  const {project,root}=await fixture();
  const input={...request,writePaths:[a,b],readPaths:[]};
  const targets=await captureTargets(project,input);
  const {edits}=prepareDelivery(input,targets,{summary:'update',files:[...payload(a,'FIRST','1').files,...payload(b,'末尾','2').files]});
  const actualRead=utils.fileInfo;
  let failed=false;
  const first=edits[0];
  const read=vi.spyOn(utils,'fileInfo').mockImplementation(async file=>{
    const receipt=await actualRead(file);
    if(!failed&&receipt.content===first.after){
      failed=true;
      if(intervene)await writeFile(file,'外部新稿，不能回滚。');
      throw new Error('临时磁盘错误');
    }
    return receipt;
  });
  let failure;
  try{await project.publishDelivery('interrupted',edits,()=>{});}catch(error){failure=error;}
  finally{read.mockRestore();}
  expect(failed).toBe(true);
  expect((await actualRead(path.join(root,first.path))).content).toBe(intervene?'外部新稿，不能回滚。':first.before);
  expect((await project.readFile(edits[1].path)).content).toBe(edits[1].before);
  const record={state:'running',changedFiles:[]} as never;
  failAttempt(record,failure);
  if(intervene){
    expect(failure).toBeInstanceOf(RetainedChanges);
    expect(record).toMatchObject({state:'awaiting-author',changedFiles:[first.path]});
  }else{
    expect(failure).toMatchObject({message:'临时磁盘错误'});
    expect(record).toMatchObject({state:'failed',changedFiles:[]});
  }
});
it('中断期间已存在的目标消失，要求核对，不能当作未改动允许自动重试',()=>{
 const stopped=interruptedAttempt({role:'writer',state:'running',writePaths:[a,b],startHashes:{[a]:'version',[b]:'missing'}} as never,new Map());
 expect(stopped).toMatchObject({state:'awaiting-author',changedFiles:[a]});
});

it('保留每条作者补充的选择，腾出的预算不自动填入另一份资料',async()=>{
  const {project}=await fixture();
  const assembler=new ContextAssembler(project);
  const options={task:request.objective,role:request.role,mode:request.mode,filePath:b,content:(await project.readFile(b)).content,readPaths:[a],writePaths:[b]};
  let pack={...await assembler.build(options),previewed:true};
  const extra=addAuthorContextNote(pack,'WITHHELD_DETAIL','one').pack;
  let prefs=addAuthorContextNote(extra,'KEEP_ME','two').pack;
  prefs=setContextItemIncluded(prefs,'one',false).pack;
  prefs=setContextItemIncluded(prefs,'two',true).pack;
  prefs=setContextItemIncluded(prefs,prefs.items.find(item=>item.source===a)!.id,false).pack;
  await project.writeFile('planning/未选择的资料.md','NEXT_CANDIDATE');
  for(let cycle=0;cycle<3;cycle++){
    pack={...await assembler.build(options,prefs),previewed:true};
    expect(pack.items.filter(item=>item.kind==='author-note').map(item=>item.included)).toEqual([false,true]);
    expect(pack.characters).toEqual(pack.items.filter(item=>item.included).reduce((sum,row)=>sum+row.content.length,0));
    expect(pack.items.find(row=>row.source.endsWith('未选择的资料.md'))?.included).toBe(false);
    const prompt=taskPrompt({...request,contextPack:pack});
    expect(prompt).toContain('KEEP_ME');
    expect(prompt).not.toMatch(/WITHHELD_DETAIL|NEXT_CANDIDATE|FIRST_ONLY/);
    prefs=pack;
  }
});

it('建议保留和请作者补充必须明确交代原因，不能同时声称修改、捏造资料或冒充已交付',async()=>{
 const {project}=await fixture();
 const targets=await captureTargets(project,request);
 const keep={disposition:'keep',files:[],notes:[],summary:'两处重叠是同一人反复确认，不建议删掉。'};
 const ask={...keep,disposition:'ask',summary:'由谁先说出决定？'};
 expect(prepareDelivery({...request,mode:'polish'},targets,keep)).toMatchObject({edits:[],advice:'kept',evidence:[]});
 expect(prepareDelivery(request,targets,ask)).toMatchObject({edits:[],advice:'needs-input'});
 for(const invalid of [{...ask,summary:''},{...ask,notes:[{path:b,quote:'原文',observation:'猜测'}]},
  {...ask,files:payload(b,'末尾','新版').files},{...ask,disposition:'edit'},{...ask,disposition:undefined}]){
    expect(()=>prepareDelivery(request,targets,invalid)).toThrow();
 }
 expect(()=>prepareDelivery({...request,mode:'continue'},targets,keep)).toThrow();
 expect(()=>prepareDelivery({...request,mode:'polish'},targets,{...keep,disposition:'edit'})).toThrow();
 expect((await project.readFile(b)).content).toBe('B-原文-原文-末尾');
});

it('作者本次补充的人名能找回相应的事实，撤下补充后不会继续命中',async()=>{
  const {project}=await fixture();
  await project.eventStore.append('fact.upsert',{id:'east',category:'character',status:'author-confirmed',
    subject:'沈墨弦',statement:'擅长弹琴',evidence:[]});
  const assembler=new ContextAssembler(project);
  const options={task:'改顺动作衔接',role:request.role,mode:request.mode,filePath:b,content:(await project.readFile(b)).content,writePaths:[b]};
  const initial=await assembler.build(options);
  const facts=(pack:typeof initial)=>pack.items.filter(item=>item.kind==='workbench-state'&&item.included).map(row=>row.content).join('');
  expect(facts(initial)).not.toContain('擅长弹琴');
  const note=addAuthorContextNote(initial,'在沈墨弦接过手帕时停顿一下。','person');
  const prepared=await assembler.build(options,note.pack);
  expect(facts(prepared)).toContain('擅长弹琴');
  const next=await assembler.build(options,setContextItemIncluded(prepared,'person',false).pack);
  expect(facts(next)).not.toContain('擅长弹琴');
});

it('局部修改和整章内的引句替换不能拆开组合字符、半个换行或写入无效编码',async()=>{
 const {project}=await fixture();
 const content='甲。\r\n🧑‍🍳把 cafe\u0301 端过来。';
 const file={...(await project.readFile(b)),content,hash:hashText(content)};
 const targets=new Map([[b,file]]);
 const book={activeManifest:project.activeManifest,readFile:async()=>file};
 for(const quote of ['\n🧑‍🍳','🧑','cafe']){
   const start=content.indexOf(quote);
   const input={...request,passage:{filePath:b,hash:file.hash,quote,start,end:start+quote.length}};
   await expect(captureTargets(book as never,input)).rejects.toThrow('选段');
 }
 for(const original of ['🧑','cafe'])
   expect(()=>prepareDelivery(request,targets,payload(b,original,'删'))).toThrow('完整');
 expect(()=>prepareDelivery(request,targets,payload(b,'甲','坏\uD801'))).toThrow('异常字符');
 const start=content.indexOf('把');
 const select={...request,passage:{filePath:b,hash:file.hash,start,end:start+1,quote:'把'}};
 expect(()=>prepareDelivery(select,targets,payload(b,'','\u0301把','passage'))).toThrow('选段外');
 expect(prepareDelivery(request,targets,payload(b,'cafe\u0301','咖啡')).edits[0].after).toBe('甲。\r\n🧑‍🍳把 咖啡 端过来。');
});
