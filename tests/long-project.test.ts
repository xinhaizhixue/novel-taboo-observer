import {afterEach,beforeEach,expect,it} from 'vitest';
import {appendFile,mkdtemp,readFile,rm,stat,utimes,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {ProjectService} from '../electron/main/project.js';
import {ContextAssembler} from '../electron/main/context.js';
import {atomicWrite,hashText} from '../electron/main/utils.js';
import {DATA_VERSION} from '../src/shared/constants.js';

let root:string;
let service:ProjectService;
const file='manuscript/第5章.md';
const original='取样标记甲。';
const request={role:'writer' as const,mode:'continue' as const,task:'请看第5章和标记。',filePath:'manuscript/第40章.md',content:'当前段。'};
beforeEach(async()=>{
  root=await mkdtemp(path.join(os.tmpdir(),'long-book-'));
  service=new ProjectService('index');
  const files=Array.from({length:40},(_,i)=>({path:'第'+(i+1)+'章.md',content:i===4?original:'第'+(i+1)+'章\n\n数据。'}));
  await service.create({root,kind:'novel',title:'索引回归'},files);
});
afterEach(async()=>rm(root,{recursive:true,force:true}));

it('连续刷新和检索共用章节快照，等长原位写入即使时间改回去也只重读一章',async()=>{
  const context=new ContextAssembler(service);
  const result=await context.build(request);
  expect(result.items.find(item=>item.source===file)?.content).toBe(original);
  // An initial search also loads decision/research documents, which normal continuation skips.
  await service.search('标记甲');
  const before=service.indexStats;
  expect(before.textReads).toBeGreaterThanOrEqual(40);
  await context.build(request);
  await service.state();
  await service.search('标记甲');
  expect(service.indexStats.textReads).toBe(before.textReads);
  const absolute=path.join(root,file);
  const time=await stat(absolute);
  const changed=original.replace('甲','乙');
  await writeFile(absolute,changed);
  await utimes(absolute,time.atime,time.mtime);
  const pack=await context.build(request,result);
  expect(pack.items.find(item=>item.source===file)).toMatchObject({content:changed,hash:hashText(changed)});
  expect(pack.inputHash).not.toBe(result.inputHash);
  expect(service.indexStats.textReads-before.textReads).toBe(1);
  expect(await service.search('标记甲')).toHaveLength(0);
  expect((await service.search('标记乙'))[0].path).toBe(file);
  const beforeReopen=await service.state();
  const reopened=await new ProjectService('next').open(root);
  expect(reopened.manuscriptStats).toEqual(beforeReopen.manuscriptStats);
  expect(reopened.files.map(row=>[row.path,row.hash])).toEqual(beforeReopen.files.map(row=>[row.path,row.hash]));
});

it('讨论选章的长度按可读正文计算，保存后更新，保留换行和原有计数口径',async()=>{
  const saved='# 标题\n\n春<!--留给作者-->雨\n\n𠮷';
  await atomicWrite(path.join(root,file),saved);
  const read=async()=> (await service.state()).files.find(row=>row.path===file);
  expect(await read()).toMatchObject({bodyCharacters:3,readingLength:6,textLength:saved.length});
  await atomicWrite(path.join(root,file),'# 新的标题\n\n春天。');
  expect(await read()).toMatchObject({bodyCharacters:3,readingLength:3});
  expect(await read()).toMatchObject({bodyCharacters:3,readingLength:3});
});

it('原子替换、删除、同名新建、切换作品都使索引失效',async()=>{
  const absolute=path.join(root,file);
  await atomicWrite(absolute,'改稿。');
  expect((await service.state()).files.find(row=>row.path===file)?.bodyCharacters).toBe(3);
  await rm(absolute);
  expect((await service.state()).files.some(row=>row.path===file)).toBe(false);
  await writeFile(absolute,'下一稿。');
  expect((await service.state()).files.find(row=>row.path===file)?.hash).toBe(hashText('下一稿。'));
  const fresh=await mkdtemp(path.join(os.tmpdir(),'fresh-'));
  try {
    await service.create({root:fresh,title:'独立',kind:'novel'},[{path:'第5章.md',content:'独立作品'}]);
    expect((await service.search('下一稿'))).toHaveLength(0);
    expect((await service.search('独立作品'))[0].path).toBe(file);
  } finally { await rm(fresh,{recursive:true,force:true}); }
});

it('事件重放命中时不重读，单次追加只解析新增行，返回值变动不改变缓存，外部替换重新核实',async()=>{
  const store=service.eventStore;
  const first=await store.all();
  const baseline=service.indexStats;
  first[0].type='bad';
  (first[0].payload as Record<string,string>).title='篡改';
  expect((await store.all())[0].type).not.toBe('bad');
  expect(service.indexStats.eventReads).toBe(baseline.eventReads);
  const count=first.length;
  const event=await store.append('file.changed',{path:file,origin:'author'},'author');
  event.type='not-current';
  const added=await store.all();
  expect(added.at(-1)?.type).toBe('file.changed');
  expect(added.length).toBe(count+1);
  expect(service.indexStats.parsedLines-baseline.parsedLines).toBeLessThanOrEqual(1);
  const log=path.join(root,'.novel/events',event.createdAt.slice(0,7),'session-index.jsonl');
  const bytes=await readFile(log,'utf8');
  await atomicWrite(log,bytes.replace('file.changed','file.removed'));
  expect((await store.all()).at(-1)?.type).toBe('file.removed');
  await appendFile(log,'{broken\n'+JSON.stringify({...event,schemaVersion:DATA_VERSION+1})+'\n');
  expect((await store.all()).length).toBe(count+1);
  expect(store.diagnostics).toHaveLength(2);
  await store.all();
  expect(store.diagnostics).toHaveLength(2);
  await rm(log);expect(await store.all()).toHaveLength(0);expect(store.diagnostics).toHaveLength(0);
});

it('损坏的条目和中断的最后半行不能吞掉后续正常记录',async()=>{
  const store=service.eventStore;
  const original=(await store.all()).length;
  const log=path.join(root,'.novel/events',new Date().toISOString().slice(0,7),'session-index.jsonl');
  const bad={schemaVersion:DATA_VERSION,id:'x',type:'comment.created',createdAt:'2026-12-15',payload:{id:'bad'}};
  await appendFile(log,'\n'+JSON.stringify(bad)+'\n'+JSON.stringify({...bad,type:'agent.task',payload:null})+'\n{');
  const last=await store.append('project.position',{filePath:file});
  const state=await service.state();
  expect(state.dataWarnings.length).toBeGreaterThanOrEqual(3);
  expect((await store.all()).at(-1)?.id).toEqual(last.id);
  expect((await store.all()).length).toBe(original+1);
});


it('未选材料只传预览，勾选后重新加载内容，授权范围之外的摘要只用于变化检测',async()=>{
  const context=new ContextAssembler(service);
  for(let i=10;i<32;i++) await writeFile(path.join(root,'manuscript/第'+i+'章.md'),'取样标记乙。'.repeat(500));
  const preview=await context.build({...request,budget:6400});
  const withheld=preview.items.filter(row=>!row.included&&row.kind==='manuscript');
  expect(withheld.some(item=>item.previewOnly)).toBe(true);
  expect(withheld.every(item=>item.content.length<=200)).toBe(true);
  const selected=withheld[0];
  const adjusted={...preview,items:preview.items.map(row=>row.id===selected.id?{...row,included:true,manual:true}:row)};
  const updated=await context.build({...request,budget:10000},adjusted);
  const loaded=updated.items.find(item=>item.source===selected.source)!;
  expect(loaded.included).toBe(true);
  expect(loaded.previewOnly).toBeFalsy();
  expect(loaded.content).toBe('取样标记乙。'.repeat(500));
  const hashes=await service.changeSnapshot();
  const before=service.indexStats;
  expect((await service.changeSnapshot())[file]).toBe(hashes[file]);
  expect(service.indexStats.digestReads).toEqual(before.digestReads);
  await writeFile(path.join(root,'AGENTS.md'),'更新作者说明');
  expect((await service.changeSnapshot())['AGENTS.md']).toEqual(hashText('更新作者说明'));
  expect(service.indexStats.digestReads-before.digestReads).toBe(1);
});


it('关联事件一次写入并保持旧版逐行结构，尾行中断时整组不生效，其他记录保持',async()=>{
  const store=service.eventStore;
  const previous=await store.all();
  const payload={id:'t',status:'now',links:[file]};
  const commit=store.appendBatch([
    {type:'task.upsert',payload,source:'author'},
    {type:'agent.task',payload:{id:'r',role:'writer',state:'running',creativeTaskId:'t'},source:'agent'},
    {type:'project.position',payload:{filePath:file}},
  ]);
  payload.status='mutated';
  const saved=await commit;
  expect(saved[0].payload).toMatchObject({status:'now'});
  const rows=(await store.all()).slice(previous.length);
  expect(rows.map(row=>row.type)).toEqual(['task.upsert','agent.task','project.position']);
  expect(rows[0].payload).toMatchObject({status:'now'});
  expect(new Set(rows.map(row=>row.transaction?.id)).size).toBe(1);
  const log=path.join(root,'.novel/events',saved[0].createdAt.slice(0,7),'session-index.jsonl');
  const bytes=await readFile(log,'utf8');
  const tail=bytes.trimEnd().split('\n').slice(-3);
  expect(tail.map(line=>JSON.parse(line).type)).toEqual(rows.map(row=>row.type));
  await atomicWrite(log,bytes.slice(0,-50));
  expect(await store.all()).toEqual(previous);
  expect(store.diagnostics.some(message=>message.includes('不完整'))).toBe(true);
  const next=await store.append('project.position',{filePath:'another.md'});
  expect((await store.all()).map(row=>row.id)).toEqual([...previous.map(row=>row.id),next.id]);
  await atomicWrite(log,bytes.replace(tail[1],JSON.stringify({...JSON.parse(tail[1]),workId:'some-other-work'})));
  expect(await store.all()).toEqual(previous);
  await atomicWrite(log,bytes);
  expect(await store.all()).toHaveLength(previous.length+3);
});
it('无效的组成员不能留下半条决定',async()=>{
  const store=service.eventStore;
  const previous=await store.all();
  await expect(store.appendBatch([
    {type:'project.position',payload:{filePath:file}},
    {type:'comment.updated',payload:{id:'x'}},
  ])).rejects.toThrow('意见');
  expect(await store.all()).toEqual(previous);
});


it('坏记录的嵌套内容不得使历史、审改、当前章节或上下文无法打开',async()=>{
  const store=service.eventStore;
  const earlier=await store.view();
  const log=path.join(root,'.novel/events',new Date().toISOString().slice(0,7),'session-index.jsonl');
  const broken=[
    ['agent.task',{role:'writer',state:'completed',scope:[false]}],
    ['agent.task',{role:'writer',state:'completed',notes:[null]}],
    ['agent.task',{role:'observer',state:'completed',factBasis:[{}]}],
    ['review.report',{sources:[],assessments:[{dimension:'dialogue',status:'clear',finding:'私有字样',evidence:[null]}]}],
    ['review.report',{sources:[],coldReading:{readings:{}}}],
    ['review.report',{sources:[],batchId:'b',batchPlan:{window:2,ordinal:1,total:2,volume:{}}}],
    ['review.report',{sources:[],batchId:'b',batchPlan:{window:2,ordinal:4,total:3}}],
    ['review.report',{sources:[],coldResolutions:[{filePath:file,quote:'甲',decision:'author-choice',reason:'疑点',evidence:[{filePath:file,quote:'甲'}],choice:{messageId:'m',commentId:'c',hash:'h',evidenceIndex:1}}]}],
    ['review.report',{sources:[],rechecks:[{commentId:'old',anchor:{}}]}],
    ['task.upsert',{title:'损坏',status:'now',known:{}}],
    ['fact.upsert',{subject:'旧资料',statement:'私有字样',evidence:[null]}],
    ['comment.updated',{summary:'私有字样',anchor:{filePath:file,start:1,end:2,quote:'甲'},messages:[{body:42}]}],
    ['proposal.created',{routes:[null]}],
    ['file.moved',{from:42,to:file}]
  ] as const;
  const bytes=broken.map(([type,data],i)=>JSON.stringify({...earlier[0],transaction:undefined,type,id:'broken-'+i,payload:{id:'bad-'+i,...data}})).join('\n')+'\n';
  await appendFile(log,bytes);
  await store.append('task.upsert',{id:'legacy',title:'有用的旧任务',status:'now',links:[file]});
  const state=await service.state();
  expect(state.dataWarnings).toHaveLength(broken.length);
  expect(state.dataWarnings.join('')).not.toContain('私有字样');
  expect(state.tasks.at(-1)).toMatchObject({title:'有用的旧任务',known:[],links:[file]});
  const pack=await new ContextAssembler(service).build({task:'重读',filePath:file,role:'editor'});
  expect(JSON.stringify(pack.items)).not.toContain('私有字样');
  expect(await readFile(log,'utf8')).toContain(bytes);
});

it('一章与一份备忘乱码时能读其他章节，不猜测解码，不把跳章说成连读或标记完结',async()=>{
  const {planReview,chapterPositions,continuousGroup,reviewGroup,deliveryGroups}=await import('../src/shared/review-plan.js');
  const {prepareSubmission}=await import('../electron/main/submission.js');
  const broken=Buffer.from([0xd6,0xd0,0xce,0xc4]);
  await writeFile(path.join(root,file),broken);
  await writeFile(path.join(root,'research/旧资料.txt'),broken);
  const state=await service.state();
  expect(state.dataWarnings.join('')).toContain('UTF-8');
  expect(state.files.find(item=>item.path===file)).toMatchObject({unreadable:true});
  expect(state.manuscriptStats.draftedChapterCount).toBe(39);
  expect(await service.search('数据')).toHaveLength(39);
  await expect(service.readFile(file)).rejects.toThrow('UTF-8');
  await expect(service.writeFile(file,'错误覆盖')).rejects.toThrow('UTF-8');
  await expect(prepareSubmission(service,{projectRoot:root,workId:state.manifest.activeWorkId})).rejects.toThrow('UTF-8');
  const context=new ContextAssembler(service);
  const pack=await context.build({...request,task:'对照行文'});
  expect(pack.items.some(item=>item.source===file)).toBe(false);
  expect(pack.gaps.join('')).toContain('不可读');
  await expect(context.build({...request,readPaths:[file]})).rejects.toThrow('不可读');
  const before='manuscript/第4章.md',after='manuscript/第6章.md';
  const plan=planReview(state.files,[],4);
  expect(plan.unreadable).toEqual([file]);
  expect(plan.empty).not.toContain(file);
  expect(plan.groups.some(group=>group.includes(before)&&group.includes(after))).toBe(false);
  expect(new Set(plan.groups.flat()).size).toBe(39);
  expect(reviewGroup(state.files,after,5)).toEqual([after]);
  expect(continuousGroup([before,after],chapterPositions(state.files))).toBe(false);
  expect(deliveryGroups(state.files,[before,after],false).groups).toEqual([[before],[after]]);
  const stats=state.manuscriptStats;
  await expect(service.updateWritingPlan({projectRoot:root,workId:state.manifest.activeWorkId!,expectedPlan:stats.planVersion,
    manuscriptVersion:stats.version,status:'completed',nextNote:'',targetCharacters:0})).rejects.toThrow('不可读');
  expect(await readFile(path.join(root,file))).toEqual(broken);
  await writeFile(path.join(root,file),original);
  await writeFile(path.join(root,'research/旧资料.txt'),'资料文字。');
  const fixed=await service.state();
  expect(fixed.dataWarnings).toEqual([]);
  expect(fixed.manuscriptStats.draftedChapterCount).toBe(40);
  expect(continuousGroup([before,file,after],chapterPositions(fixed.files))).toBe(true);
});


it('单条写入也先检查实际序列化后的数据，不给缺少定位的意见或畸形任务返回成功',async()=>{
  const store=service.eventStore;
  const previous=await store.all();
  await expect(store.append('comment.updated',{id:'missing-anchor'})).rejects.toThrow('意见');
  await expect(store.append('task.upsert',{id:'missing-name',title:{bad:true}})).rejects.toThrow('任务');
  await expect(store.append('task.upsert',{id:'bad-json',toJSON:()=>({id:'x',links:[0]})})).rejects.toThrow('任务');
  expect(await store.all()).toEqual(previous);
  expect(store.diagnostics).toEqual([]);
});

it('按章号和标题组合找章，保存后更新，临时改题只影响当前搜索。不把批注或正文第一句拿来当标题', async () => {
  await service.writeFile(file, '\uFEFF<!-- 旧标题 -->\n# 第五章　雨夜来信\n\n一行正文。');
  const before = (await service.state()).files.find((row) => row.path === file)!;
  expect(before.chapterSubtitle).toBe('雨夜来信');
  expect(await service.search('5 雨夜')).toMatchObject([{ path: file, line: 1 }]);
  const draft = { path: file, content: '# 第5章 新标题\n\n一行正文。' };
  expect(await service.search('五 新标题', draft)).toMatchObject([{ path: file }]);
  expect(await service.search('5 雨夜', draft)).toEqual([]);
  expect(await service.search('5 新标题')).toEqual([]);
  expect((await service.readFile(file)).hash).toBe(before.hash);
  await service.writeFile(file, '第五章：月下归人\n\n一行正文。');
  expect((await service.state()).files.find((row) => row.path === file)?.chapterSubtitle).toBe('月下归人');
  expect(await service.search('5 雨夜')).toEqual([]);
  for (const value of [
    '他翻到第五章，抬头看我。',
    '第五章的事已经说完了。',
    '<!-- # 暂时保密 -->\n正文。',
    '# 第六章 另一章标题\n正文。',
  ]) {
    await service.writeFile(file, value);
    expect((await service.state()).files.find((row) => row.path === file)?.chapterSubtitle).toBeUndefined();
  }
});
