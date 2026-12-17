import {readingFixture} from './reading-fixture';
import { describe, expect, it } from 'vitest';
import { policyAwareGitCoverage } from '../scripts/feature-audit-policy.js';

describe('功能审计的项目Git策略', () => {
  it('当前小说明确local-only时不为了验收强迫提交', () => {
    expect(policyAwareGitCoverage({
      currentProjectLocalOnly: true,
      currentCommitCount: 0,
      currentChapterCount: 13,
      currentFileChanges: 20,
      currentUiDiffVerified: true,
      fixtureGitCloneVerified: true
    })).toEqual({ repoGit: true, gitReview: true, crossMachine: true });
  });

  it('local-only仍要求真实可迁移fixture，不能把“不提交”冒充能力证明', () => {
    expect(policyAwareGitCoverage({
      currentProjectLocalOnly: true,
      currentCommitCount: 0,
      currentChapterCount: 13,
      currentFileChanges: 20,
      currentUiDiffVerified: true,
      fixtureGitCloneVerified: false
    })).toEqual({ repoGit: false, gitReview: true, crossMachine: false });
  });

  it('普通检查点策略继续要求当前项目真实提交', () => {
    expect(policyAwareGitCoverage({
      currentProjectLocalOnly: false,
      currentCommitCount: 0,
      currentChapterCount: 13,
      currentFileChanges: 20,
      currentUiDiffVerified: true,
      fixtureGitCloneVerified: true
    })).toEqual({ repoGit: false, gitReview: false, crossMachine: false });
  });
});

import {cloneVerified, deliveryEvidence, verifiedUiReceipt} from '../scripts/feature-audit-policy';
import type {ProjectState} from '../src/shared/types';
import {REQUIRED_UI_STEPS} from '../scripts/ui-acceptance-evidence';

const file='manuscript/章.md';
const call={startedAt:'1',endedAt:'2'};
function flow(){
  const source={filePath:file,hash:'after'};
  const anchor={filePath:file,snapshotHash:'after',snapshotId:'current-text',quote:'原句',start:0,end:2,prefix:'',suffix:''};
  return {
    manifest:{projectId:'project',activeWorkId:'book'},
    files:[{path:file,category:'manuscript',hash:'after',bodyCharacters:2}],
    tasks:[{id:'task',latestRunId:'writer',authorAcceptedAt:'4',status:'completed',authorAcceptedHashes:{[file]:'after'},authorReviewedReports:['review']}],
    comments:[{id:'opinion',status:'resolved',anchor,messages:[{id:'decision',source:'author'}],version:'historical',recheckReportId:'review'}],
    agentTasks:[
      {id:'writer',workId:'book',role:'writer',creativeTaskId:'task',changedFiles:[file],writePaths:[file],startHashes:{[file]:'before'},deliveryHashes:{[file]:'after'},commentIds:['opinion'],state:'completed',endedAt:'1'},
      {id:'reader',workId:'book',role:'observer',checkedWriterId:'writer',state:'completed',calls:[call,call],endedAt:'3'}],
    reviews:[
      {id:'old',sources:[{filePath:file,hash:'before'}],commentIds:['opinion'],createdAt:'0',stale:true},
      {...readingFixture([file],source.hash,'原句'),id:'review',sourceWriterTaskId:'writer',taskId:'reader',
        recheckTargets:[{filePath:file,commentId:'opinion',version:'decision'}],
        rechecks:[{filePath:file,commentId:'opinion',quote:'原句',version:'decision',anchor,result:'resolved',reason:'有依据'}]}
    ]
  } as unknown as ProjectState;
}
it('要求同一交付、底稿和现稿、同一意见、实际两遍报告与作者选择匹配',()=>{
  expect(deliveryEvidence(flow()).loops).toHaveLength(1);
  expect(deliveryEvidence(flow()).accepted).toHaveLength(1);
  for(const alter of [
    (s:ProjectState)=>s.files[0].hash='other',
    (s:ProjectState)=>s.agentTasks[0].state='failed',
    (s:ProjectState)=>s.agentTasks[1].calls?.pop(),
    (s:ProjectState)=>s.agentTasks[1].workId='other',
    (s:ProjectState)=>s.agentTasks[1].checkedWriterId='other',
    (s:ProjectState)=>s.reviews![1].stale=true,
    (s:ProjectState)=>s.reviews![1].gaps.push('材料不足'),
    (s:ProjectState)=>s.reviews![0].commentIds=['other'],
    (s:ProjectState)=>s.reviews![1].rechecks![0].anchor!.end=1,
    (s:ProjectState)=>s.reviews![1].rechecks![0].anchor!.start=Number.NaN,
    (s:ProjectState)=>s.reviews![1].rechecks![0].version='old-decision',
    (s:ProjectState)=>s.reviews![1].rechecks![0].commentId='other',
    (s:ProjectState)=>s.tasks[0].latestRunId='new'
  ]){
    const state=flow();alter(state);expect(deliveryEvidence(state).loops).toHaveLength(0);
  }
});
it('当前项目提交次数不能替代独立副本重开和内容校验',()=>{
  const git=policyAwareGitCoverage({currentProjectLocalOnly:false,currentCommitCount:99,currentChapterCount:10,currentFileChanges:98,
    currentUiDiffVerified:false,fixtureGitCloneVerified:true});
  expect(git.crossMachine).toBe(false);expect(git.gitReview).toBe(false);
  const equal={projectId:true,chapters:true,characters:true,goal:true,focus:true,tasks:true,facts:true,comments:true,chapterHashes:true};
  const receipt={equal,sourceCommit:'v1',cloneHead:'v1',credentialsAbsent:true,status:'passed'};
  expect(cloneVerified(receipt,'v1')).toBe(true);
  expect(cloneVerified(receipt,'v2')).toBe(false);
  expect(cloneVerified({...receipt,equal:{...equal,chapterHashes:false}},'v1')).toBe(false);
});
it('缺失有效版本编号、匹配作品、逐步记录或截图摘要时不标记可见验收',()=>{
  const state=flow();
  const build='d'.repeat(64);
  const row={id:'author-ui-writing-flow',status:'passed',evidenceVersion:3,projectId:'project',workId:'book',
    surface:'Electron',sourceEvidence:{sha256:build},buildSha256:build,screenshots:[{bytes:10000,sha256:build}],
    steps:REQUIRED_UI_STEPS['author-ui-writing-flow'].map(id=>({id,status:'passed',evidence:'可见证据'}))};
  expect(verifiedUiReceipt(row,state,build)).toBe(true);
  for(const patch of [{workId:'wrong'},{buildSha256:'x'.repeat(64)},{steps:row.steps.slice(1)},{screenshots:[]}])
    expect(verifiedUiReceipt({...row,...patch},state,build)).toBe(false);
});
