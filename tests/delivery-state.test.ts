import {readingFixture} from './reading-fixture';
import {describe,it,expect} from 'vitest';
import {deliveryState,validateAcceptance} from '../src/shared/delivery-state.js';
import type {ProjectState,AgentTaskRecord,CommentStatus} from '../src/shared/types';

const file='manuscript/第一章.md';
const run={id:'writer',role:'writer',state:'completed',changedFiles:[file],creativeTaskId:'draft'} as AgentTaskRecord;
function state(status:CommentStatus){
  return {root:'A',manifest:{activeWorkId:'part'},agentTasks:[run],files:[{category:'manuscript',path:file,bodyCharacters:6,hash:'current'}],
    tasks:[{id:'draft',latestRunId:'writer',status:'now'}],reviews:[{...readingFixture([file]),id:'r',sourceWriterTaskId:run.id,status:'findings',commentIds:['x']}],comments:[{id:'x',anchor:{filePath:file},status,version:'current'}]} as unknown as ProjectState;
}
describe('采纳、暂缓、拒绝与旧稿',()=>{
  it.each([['open','有意见待取舍'],['accepted','已采纳，待修改'],['deferred','有暂缓意见'],['rejected','待作者顺读'],['intentional','待作者顺读']] as const)('%s 以后首页和审改区反映作者的决定',(status,label)=>{
    const result=deliveryState(state(status),run);
    expect(result.label).toBe(label);
    expect(result.objections).toBe(!['rejected','intentional'].includes(status));
  });
  it('只看过改动片段不可被当作整章已经审过',()=>{
    const current=state('open');current.reviews=[];
    const writer={...run,reviewAfter:{check:'changes'}} as AgentTaskRecord;
    current.agentTasks=[writer,{role:'observer',checkedWriterId:'writer',observation:'selection',snapshotHash:'current',state:'completed'} as AgentTaskRecord];
    expect(deliveryState(current,writer)).toMatchObject({complete:false,label:'只查过局部'});
    expect(()=>validateAcceptance(current,{projectRoot:'A',workId:'part',runId:'writer',hashes:{[file]:'current'},reportIds:[]})).toThrow('尚无完整审阅');
  });
});

it('恢复到有审阅记录的初稿时，不能用旧稿覆盖原有定稿验收',()=>{
  const book=state('accepted');
  book.tasks[0]={...book.tasks[0],status:'completed',authorAcceptedHashes:{[file]:'final'},authorAcceptedAt:'then'};
  const final={...run,deliveryHashes:{[file]:'final'}};
  book.agentTasks=[final];
  book.reviews![0].sourceWriterTaskId='earlier';
  expect(deliveryState(book,final)).toMatchObject({read:true,label:'旧版已验收，正文有变动',accepted:false,canDecide:false});
  expect(()=>validateAcceptance(book,{runId:final.id,workId:'part',projectRoot:'A',reportIds:['r'],authorOnly:true,hashes:{[file]:'current'}})).toThrow('任务已变化');
  book.files[0].hash='final';
  expect(deliveryState(book,final)).toMatchObject({label:'作者已验收',accepted:true,canDecide:false});
});
it('同稿独立精读不会冒充任务复查，最新缺口也不会继承旧的完整结论',()=>{
  const book=state('open');
  const previous={...book.reviews![0],createdAt:'a'};
  const latest={...previous,id:'r2',createdAt:'b',sourceWriterTaskId:undefined};
  book.reviews=[previous,latest];
  expect(deliveryState(book,run)).toMatchObject({complete:false,read:true,reportIds:['r2'],label:'当前稿已精读，未核对本轮要求'});
  book.reviews[1].status='incomplete';
  expect(deliveryState(book,run)).toMatchObject({complete:false,read:false,label:'审阅有缺口'});
});
it('两次写作落在同一章时，后一任务的交付不能替前一任务验收',()=>{
  const book=state('open');
  const prior={...run,startedAt:'a',deliveryHashes:{[file]:'first'}};
  book.agentTasks=[prior,{...run,id:'new',startedAt:'b',creativeTaskId:'other',deliveryHashes:{[file]:'current'}}];
  expect(deliveryState(book,prior)).toMatchObject({closed:true,label:'旧版已结束',canDecide:false});
});
it('局部检查未能启动时显示实际原因，保留同稿已完成的整章精读',()=>{
  const project=state('rejected');
  const full=project.reviews![0];
  const writer={...run,reviewAfter:{check:'changes'}} as AgentTaskRecord;
  const failed={...full,id:'local-failed',sources:[],status:'failed' as const,attemptedCheck:'changes' as const,createdAt:'4',summary:'未能读取改动范围'};
  project.reviews=[failed];
  expect(deliveryState(project,writer)).toMatchObject({label:'片段检查未完成',spotError:failed.summary,reportIds:[],complete:false});
  project.reviews.push(full);
  expect(deliveryState(project,writer)).toMatchObject({complete:true,reportIds:['r'],label:'待作者顺读'});
  project.reviews=[{...failed,stale:true}];
  expect(deliveryState(project,writer).spotError).toBeFalsy();
});

it('设定变化不抹掉正文的阅读记录，确认前须另作取舍。规划调整不强制返工',()=>{
  const book=state('intentional');
  const report=book.reviews![0];
  report.changedMaterials=['planning/日程.md','research/解读.md'];
  expect(deliveryState(book,run)).toMatchObject({read:true,complete:true,basisChanged:false});
  const decision={projectRoot:'A',workId:'part',runId:'writer',hashes:{[file]:'current'},reportIds:['r']};
  report.changedMaterials.push('canon/人物.md');
  expect(deliveryState(book,run)).toMatchObject({read:true,complete:false,label:'设定或约定已更新',pending:[file]});
  expect(()=>validateAcceptance(book,decision)).toThrow(/完整审阅/);
  expect(()=>validateAcceptance(book,{...decision,authorOnly:true})).not.toThrow();
  const task=book.tasks[0];
  task.status='completed';
  task.authorAcceptedAt='2026-12-01';
  task.authorAcceptedHashes=decision.hashes;
  expect(deliveryState(book,run)).toMatchObject({accepted:true,label:'作者已验收'});
});

it('读者试读与改动检查分开，不代替精读或作者验收', () => {
  const current = state('open');
  current.reviews = [];
  const writer = { ...run, reviewAfter: { check: 'reader' } } as AgentTaskRecord;
  const result = { role: 'observer', checkedWriterId: 'writer', observation: 'selection', snapshotHash: 'current',
    state: 'completed', readingLens: 'reader' } as AgentTaskRecord;
  current.agentTasks = [writer, result];
  expect(deliveryState(current, writer)).toMatchObject({ complete: false, label: '已试读本章，未精读' });
  result.readingLens = undefined;
  expect(deliveryState(current, writer)).toMatchObject({ complete: false, label: '待审阅' });
  current.reviews = [{ ...state('open').reviews[0], status: 'failed', attemptedCheck: 'reader', sources: [],
    summary: '超过试读范围' }];
  expect(deliveryState(current, writer)).toMatchObject({
    label: '读者试读未完成', spotError: '超过试读范围', reportIds: [], complete: false
  });
});
