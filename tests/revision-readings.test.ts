import { expect, it } from 'vitest';
import { readingFixture } from './reading-fixture';
import { revisionReadings } from '../src/lib/revision-readings';
import type { AgentTaskRecord, ProjectState } from '../src/shared/types';

const file='manuscript/2.md';
function fixture() {
  const old={...readingFixture(['manuscript/1.md',file],'a'),id:'early',taskId:'r1',stale:true};
  old.coldReading!.readings[1].understanding='等她回家。';
  const current={...readingFixture([file],'b'),id:'new',taskId:'r2',createdAt:'6',completedAt:'7',sourceWriterTaskId:'w'};
  const writer={id:'w',state:'completed',role:'writer',workId:'book',mode:'revise',startHashes:{[file]:'a'},
    deliveryHashes:{[file]:'b'},startedAt:'4',endedAt:'5'} as AgentTaskRecord;
  const project={agentTasks:[writer,...['a','b'].map((hash,i)=>({
    role:'observer',id:'r'+(i+1),state:'completed',workId:'book',snapshotHash:hash,endedAt:i?'7':'3',
  } as AgentTaskRecord))],files:[{path:file,hash:'b'}],manifest:{activeWorkId:'book'},reviews:[current,old]} as ProjectState;
  return {project,current,old,writer,read:()=>revisionReadings(project,current,writer)};
}
it('从联读定位改前正文，只看同章，保留彼此的阅读范围，且不改变交付依据',()=>{
  const f=fixture();
  f.project.reviews!.unshift({...f.old,id:'another',completedAt:'3.8',sources:f.old.sources.map(s=>({...s,hash:'c'}))});
  const frozen=structuredClone(f.project);
  expect(f.read()).toMatchObject({
    original:{response:'等她回家。',report:'early',paths:['manuscript/1.md',file],hash:'a'},
    current:{report:'new',paths:[file],hash:'b'},
  });
  expect(f.project).toEqual(frozen);
});
it.each<[string,(f: ReturnType<typeof fixture>)=>void]>([
  ['当前稿另有手改', f=>{f.project.files[0].hash='c';}],
  ['改前本次只用作参考',f=>{f.old.sources[1].referenceOnly=true;}],
  ['历史稿移走',f=>{f.old.sourceRemoved=true;}],
  ['未读完的历史稿',f=>{f.old.status='failed';}],
  ['只有一遍',f=>{f.old.assessments=[];}],
  ['另一作品的同名章',f=>{f.project.agentTasks[1].workId='other';}],
  ['缺读者记录',f=>{f.project.agentTasks.pop();}],
  ['新稿后才读的历史稿',f=>{f.old.completedAt='8';}],
  ['同版本',f=>{f.writer.startHashes[file]='b';}],
  ['另一个写作任务',f=>{f.writer.id='another';}],
  ['同时编辑',f=>{f.writer.concurrentAuthorFiles=[file];}],
  ['当前报告已过期',f=>{f.current.stale=true;}],
  ['复读时没有回答',f=>{f.project.agentTasks[2].state='failed';}],
  ['原文不对应',f=>{f.project.agentTasks[1].snapshotHash='b';}],
  ['继续写而未改稿',f=>{f.writer.mode='continue';}],
])('%s 不能拿来作改稿前后反馈',(_,change)=>{
  const f=fixture();change(f);expect(f.read()).toBeUndefined();
});
