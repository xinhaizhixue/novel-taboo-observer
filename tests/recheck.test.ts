import {readingFixture} from './reading-fixture';
import { describe, it, expect } from 'vitest';
import { verifyRechecks, projectComments, reviewTargets, revisionPlan } from '../src/shared/recheck.js';
import { partitionObserverComments } from '../src/shared/comments.js';
import { checkIntent } from '../electron/main/agents/intent.js';
import { linkedExclusions } from '../src/shared/linked-materials.js';
import type { AgentRunRequest, AgentTaskRecord, AnalysisSnapshot, ObserverComment, ProjectState, ReviewReport } from '../src/shared/types.js';

const chapter = 'manuscript/第一章.md';
const source: AnalysisSnapshot = { filePath:chapter, hash:'new', content:'灯亮了。他把伞收好。', editorVersion:0, createdAt:'2',id:'snapshot' };
const original: ObserverComment = {
  id:'one', taskId:'old', anchor:{snapshotHash:'old',snapshotId:'old',filePath:chapter,start:0,end:4,quote:'灯亮了。',prefix:'',suffix:''},
  status:'accepted', issueType:'连续性',severity:'warning',summary:'雨具未交代',suggestedAction:'补伞的动作',evidence:'下一句在室内',reviewCount:0,
  createdAt:'1',updatedAt:'1',messages:[{id:'msg',source:'author',createdAt:'1',body:'采纳'}] };
const other: ObserverComment = {...original,id:'two',summary:'动作关系'};
const report: ReviewReport = {...readingFixture([chapter],'new',source.content),id:'r',taskId:'new',summary:'无新问题'};
const recheck = {commentId:'one',filePath:chapter,result:'resolved',reason:'收伞的动作已经补上。',quote:'他把伞收好。'};
describe('联读时只改作者勾选的章节',()=>{
  const later='manuscript/第二章.md';
  const review={...readingFixture([chapter,later]),taskId:'old',sourceWriterTaskId:'writer',commentIds:['one','two']};
  const first={...original,version:'current' as const};
  const last={...first,id:'two',anchor:{...first.anchor,filePath:later}};
  const writer={id:'writer',role:'writer',state:'completed',workId:'work',writePaths:[later],
    materialChoices:[{kind:'planning',source:'旧提纲',included:false}]} as AgentTaskRecord;
  const runs=[writer,{...writer,id:'different',writePaths:[chapter]}];
  const project={manifest:{activeWorkId:'work'},tasks:[],comments:[first,last],agentTasks:runs,reviews:[review]} as unknown as ProjectState;
  it.each([
    {selected:[first],paths:[chapter]},
    {selected:[first,last],paths:[chapter,later]},
    {selected:[last,first],paths:[later,chapter]},
  ])('另开范围 $paths，沿用排除与原句版本，不冒用触发联读的写作任务',({selected,paths})=>{
    const plan=revisionPlan(selected,[review],runs);
    const request={...plan,role:'writer',mode:'revise'} as AgentRunRequest;
    expect(plan.writePaths).toEqual(paths);
    expect(plan.commentIds).toEqual(selected.map(c=>c.id));
    expect(plan.commentVersions.one).toBe('msg');
    expect(plan.parentRunId).toBeUndefined();
    expect(linkedExclusions(project,plan)?.choices).toEqual(writer.materialChoices);
    expect(checkIntent(project,request,paths).selected).toHaveLength(selected.length);
    expect(()=>checkIntent(project,{...request,parentRunId:writer.id},paths)).toThrow('不能扩大');
    expect(()=>checkIntent(project,{...request,commentVersions:{one:'旧决定'}},paths)).toThrow('已变化');
  });
  it('原范围内的单章和原本就授权多章的修改继续原轮，缺写作记录不猜',()=>{
    expect(revisionPlan([last],[review],runs).parentRunId).toBe(writer.id);
    expect(revisionPlan([first,last],[review],[{...writer,writePaths:[chapter,later]}]).parentRunId).toBe(writer.id);
    expect(revisionPlan([last],[review],[]).parentRunId).toBeUndefined();
  });
});
describe('联读只改另一章后，原章未取舍的意见',()=>{
  const earlier='manuscript/前章.md';
  const note:ObserverComment={...original,status:'open',messages:[]};
  const joint:ReviewReport={...readingFixture([earlier,chapter],'old'),id:'joint',taskId:'old',
    stale:true,status:'findings',commentIds:[note.id]};
  const hashes={ [earlier]:'new', [chapter]:'old' };
  const doc={ ...source, hash:'old' };
  it('可点名复查，不能据旧报告改稿，不暗中夹带给一般重读',()=>{
    const [check]=projectComments([note],[joint],hashes);
    expect(check.version).toBe('needs-review');
    expect(check.otherChapterChanged).toBe(true);
    expect(partitionObserverComments([check]).actionable).toEqual([]);
    expect(()=>revisionPlan([check],[joint],[])).toThrow();
    expect(reviewTargets([check],[doc])).toEqual([]);
    expect(reviewTargets([check],[doc],[note.id])).toMatchObject([{commentId:note.id}]);
    expect(projectComments([note],[{...joint,stale:false}],{...hashes,[earlier]:'old'})[0].version).toBe('current');
  });
  it('中断和未判不代表旧问题消失，已换章稿、撤题、缺源或有更新完整报告不召回',()=>{
    const again={ ...readingFixture([chapter],'old'),taskId:'again',id:'again',createdAt:'4',completedAt:'5' };
    const failed={...again,id:'failed',taskId:'later',status:'failed' as const,createdAt:'6'};
    for(const status of ['running','cancelled','incomplete','failed'] as const){
      expect(projectComments([note],[joint,{...failed,status}],hashes)[0].version).toBe('needs-review');
    }
    for(const later of [[again],[again,failed],[{...again,stale:true}]]){
      expect(projectComments([note],[...later,joint],hashes)[0].version).toBe('historical');
    }
    for(const altered of [{...hashes,[chapter]:'different'},{[chapter]:'old'},{...hashes,[earlier]:'old'}]){
      expect(projectComments([note],[joint],altered)[0].version).toBe('historical');
    }
    for(const update of [{sourceRemoved:true},{orderChanged:true},{commentIds:[]},{scope:'chapter' as const},
        {sources:joint.sources.map(s=>s.filePath===earlier?{...s,referenceOnly:true}:s)}]){
      expect(projectComments([note],[{...joint,...update}],hashes)[0].version).toBe('historical');
    }
    for(const status of ['deferred','intentional','rejected','resolved','obsolete'] as const){
      expect(projectComments([{...note,status}],[joint],hashes)[0].version).toBe('historical');
    }
  });
});
describe('复查边界',()=>{
  it('整章重读不会因原句仍在把旧意见变成当前待办，也不自动判定解决',()=>{
    const [old] = projectComments([original],[report],{[chapter]:'new'});
    expect(old.status).not.toBe('resolved');
    expect(old.version).toBe('needs-review');
    expect(partitionObserverComments([old]).actionable).toEqual([]);
    expect(original.status).toBe('accepted');
  });
  it('逐条验证意见标识、对应主章、当前位置和逐字引文，漏答与重复均不能通过',()=>{
    const targets = reviewTargets([original,other],[source],['one','two']);
    const result = verifyRechecks(targets,[recheck],[source]);
    expect(result[0].result).toBe('resolved');
    expect(result[1].result).toBe('unknown');
    for(const rows of [[recheck,recheck],[{...recheck,quote:'不存在'}],[{...recheck,reason:''}],[{...recheck,filePath:'b'}]]) {
      expect(verifyRechecks(targets,rows,[source])[0].result).toBe('unknown');
    }
    expect(verifyRechecks(targets,[recheck],[{...source,referenceOnly:true}])[0].result).toBe('unknown');
    expect(verifyRechecks(targets,[recheck],[{...source,content:source.content.repeat(2)}])[0].result).toBe('unknown');
  });
  it('复查不能用作者批注中的文字宣告问题已解决',()=>{
    const targets=reviewTargets([original],[source],['one']);
    const quote='注释里的文字';
    const result=verifyRechecks(targets,[{...recheck,quote}],[{...source,content:source.content+'<!--'+quote+'-->'}]);
    expect(result[0].result).toBe('unknown');
  });
  it('部分解决保留可操作新锚点，旧版复查、过期复查和作者后来否决都不回写本稿',()=>{
    const targets = reviewTargets([original,other],[source],['one','two']);
    const rechecks = verifyRechecks(targets,[recheck,{...recheck,commentId:'two',result:'partial'}],[source]);
    const latest = {...report,status:'findings' as const,rechecks};
    const [first,second] = projectComments([original,other],[latest],{[chapter]:'new'});
    expect(first.status).toBe('resolved');
    expect(first.reviewCount).toBe(1);
    expect(second.status).toBe('partial');
    expect(second.anchor.quote).toBe(recheck.quote);
    expect(partitionObserverComments([first,second]).actionable.map(c=>c.id)).toEqual(['two']);
    expect(projectComments([original],[{...latest,stale:true}],{[chapter]:'new'})[0].status).not.toBe('resolved');
    expect(projectComments([original],[latest],{[chapter]:'other'})[0].status).not.toBe('resolved');
    expect(projectComments([{...original,status:'rejected',updatedAt:'4'}],[latest],{[chapter]:'new'})[0].status).toBe('rejected');
  });
  it('合并修订只接续有明确交付来源的任务，不能挑最近运行过的其他作者会话',()=>{
    const old = {...report,taskId:'old',sourceWriterTaskId:'writer-a',commentIds:['one','two']};
    const plan = revisionPlan([original,other],[old,{...report,sourceWriterTaskId:'writer-b'}],
      [{id:'writer-a',role:'writer',writePaths:[chapter]}]);
    expect(plan.parentRunId).toBe('writer-a');
    expect(plan.commentIds).toEqual(['one','two']);
    expect(plan.writePaths).toEqual([chapter]);
    expect(plan.objective).toContain(other.summary);
    expect(revisionPlan([original],[],[]).parentRunId).toBeUndefined();
    expect(()=>revisionPlan([{...original,version:'needs-review'}],[old],[])).toThrow();
  });
});

it('四条以上意见各自携带作者理由。发回和请求复查能更新版本但不替代真实取舍',()=>{
  const notes=Array.from({length:5},(_,i):ObserverComment=>({...original,id:'comment-'+i,messages:[
    {source:'author',id:'decide-'+i,body:'接受建议：限定改动-'+i,intent:'decision',hasReason:true,createdAt:'1'},
    {source:'author',id:'forward-'+i,body:'已交给助手修订：本轮合并修订',intent:'workflow',createdAt:'2'}
  ]}));
  const plan=revisionPlan(notes,[],[]);
  const targets=reviewTargets(notes,[source],plan.commentIds);
  for(const [i,note] of notes.entries()){
    expect(plan.objective).toContain('限定改动-'+i);
    expect(plan.commentVersions[note.id]).toBe('forward-'+i);
    expect(targets.find(row=>row.commentId===note.id)).toMatchObject({lastDecision:'接受建议：限定改动-'+i,version:'forward-'+i});
  }
  expect(plan.objective).not.toContain('已交给助手');
});
it('主动撤回后不再把旧决定或撤回动作当成改稿要求',()=>{
 const current:ObserverComment={...original,status:'open',messages:[...original.messages,{id:'undo',body:'已撤回选择',intent:'decision',source:'author',createdAt:'4'}]};
 const target=reviewTargets([current],[source],[current.id])[0];
 expect(target.lastDecision).toBeUndefined();
 expect(target.version).toBe('undo');
});


it('同一处再次核对时，区分作者决定的原句和最近复查引用的原句',()=>{
  const row:ObserverComment={...original,status:'partial',messages:[
    {id:'decision',body:'接受建议：保留开场的沉默',source:'author',intent:'decision',decisionQuote:'雨声隔着门。',createdAt:'2'},
    {id:'forward',source:'author',intent:'workflow',body:'已交给助手修订',createdAt:'3'}
  ]};
  expect(reviewTargets([row],[source],[row.id])[0]).toMatchObject({
    quote:row.anchor.quote,decisionQuote:'雨声隔着门。',lastDecision:'接受建议：保留开场的沉默',version:'forward'
  });
});

it('旧评论没有快照哈希，所在文件也不存在时不能被判断为当前稿',()=>{
 const note={...original,anchor:{...original.anchor,snapshotHash:undefined}} as unknown as ObserverComment;
 expect(projectComments([note],[],{})[0].version).toBe('needs-review');
});
