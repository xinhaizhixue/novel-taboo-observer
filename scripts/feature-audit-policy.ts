export interface GitCoverageInput {
  currentProjectLocalOnly: boolean;
  currentCommitCount: number;
  currentChapterCount: number;
  currentFileChanges: number;
  currentUiDiffVerified: boolean;
  fixtureGitCloneVerified: boolean;
  currentCloneVerified?: boolean;
}

/**
 * Capability evidence and the current author's repository policy are separate.
 * A local-only manuscript must not be committed merely to make an acceptance
 * matrix green; use a real portable fixture to prove Git/clone capability.
 */
export function policyAwareGitCoverage(input: GitCoverageInput) {
  if (input.currentProjectLocalOnly) {
    return {
      repoGit: input.currentChapterCount > 1 && input.fixtureGitCloneVerified,
      gitReview: input.currentFileChanges > 0 && input.currentUiDiffVerified,
      crossMachine: input.fixtureGitCloneVerified
    };
  }
  return {
    repoGit: input.currentCommitCount > 1 && input.currentChapterCount > 1,
    gitReview: input.currentCommitCount > 1 && input.currentFileChanges > 0 && input.currentUiDiffVerified,
    crossMachine: input.currentCommitCount > 0 && input.currentCloneVerified === true
  };
}

import type {AgentTaskRecord, ProjectState, ReviewReport} from '../src/shared/types.js';
import {currentReport, isFullReading, primarySources} from '../src/shared/review-state.js';
import {isUiAcceptanceMode, REQUIRED_UI_STEPS} from './ui-acceptance-evidence.js';

export type Receipt = Record<string, unknown>;
const digest=(text:unknown)=>typeof text==='string' && /^[a-f0-9]{64}$/.test(text);
export function verifiedUiReceipt(input:Receipt,state:ProjectState,build?:string){
  if(typeof input.id!=='string'||!isUiAcceptanceMode(input.id)||input.evidenceVersion!==3||input.status!=='passed'||
    !digest(build)||input.buildSha256!==build||input.projectId!==state.manifest.projectId||input.workId!==state.manifest.activeWorkId||
    typeof input.surface!=='string'||!input.surface.trim()||!digest((input.sourceEvidence as Receipt)?.sha256)) return false;
  if(!Array.isArray(input.screenshots)||!input.screenshots.length||
    !input.screenshots.every(entry=>entry?.bytes>0&&digest(entry?.sha256)))return false;
  const steps=input.steps;
  if(!Array.isArray(steps)||steps.some(step=>!step||step.status!=='passed'||!step.evidence?.trim())||
    new Set(steps.map(step=>step.id)).size!==steps.length)return false;
  return REQUIRED_UI_STEPS[input.id].every(id=>steps.some(step=>step.id===id));
}

export function cloneVerified(receipt:Receipt|undefined,head?:string){
  if(!head||!receipt||receipt.status!=='passed'||receipt.sourceCommit!==head||receipt.cloneHead!==head||
    receipt.credentialsAbsent!==true)return false;
  const checks=receipt.equal as Receipt|undefined;
  return ['projectId','chapters','characters','goal','focus','tasks','facts','comments','chapterHashes'].every(key=>checks?.[key]===true);
}

/** A completed runtime process alone is insufficient. Each source must refer to the exact same work and delivery. */
export function deliveryEvidence(state:ProjectState){
  const files=new Map(state.files.filter(file=>file.category==='manuscript'&&file.bodyCharacters).map(file=>[file.path,file.hash]));
  const tasks=new Map(state.tasks.map(task=>[task.id,task]));
  const runs=new Map(state.agentTasks.map(run=>[run.id,run]));
  const comments=new Map(state.comments.map(comment=>[comment.id,comment]));
  const reviews=state.reviews??[];
  const validRun=(run:AgentTaskRecord|undefined)=>run?.workId===state.manifest.activeWorkId && run?.state==='completed' && !!run.endedAt;
  const writers=state.agentTasks.filter(run=>{
    if(run.role!=='writer'||!validRun(run)||!run.changedFiles.length||run.changedFiles.length!==run.writePaths?.length)return false;
    const task=tasks.get(run.creativeTaskId??'');
    if(!task||task.latestRunId!==run.id||task.status==='cancelled')return false;
    return run.changedFiles.every(name=>run.writePaths?.includes(name)&&!!files.get(name)&&files.get(name)===run.deliveryHashes?.[name]&&
      !!run.startHashes?.[name]&&run.startHashes[name]!==files.get(name));
  });
  function checked(report:ReviewReport|undefined,writer:AgentTaskRecord,name:string){
    if(!report||!report.completedAt||!isFullReading(report)||report.sourceWriterTaskId!==writer.id)return false;
    const observer=runs.get(report.taskId);
    return observer?.role==='observer'&&validRun(observer)&&(!observer.checkedWriterId||observer.checkedWriterId===writer.id)&&
      observer.calls?.length===2&&observer.calls.every(call=>!!call.endedAt)&&
      primarySources(report).some(source=>source.filePath===name&&source.hash===files.get(name));
  }
  const readings=writers.filter(writer=>writer.changedFiles.every(file=>checked(currentReport(reviews,file),writer,file)));
  const loops=readings.filter(writer=>writer.commentIds?.length&&writer.commentIds.every(id=>{
    const comment=comments.get(id);
    if(!comment||!writer.changedFiles.includes(comment.anchor.filePath)||comment.version!=='historical')return false;
    const report=currentReport(reviews,comment.anchor.filePath);
    const feedback=comment.messages.filter(message=>message.source==='author').at(-1);
    const recheck=report?.rechecks?.find(item=>item.commentId===id);
    return feedback && report && comment.recheckReportId===report.id && recheck && recheck.result===comment.status &&
      ['resolved','obsolete'].includes(comment.status) && recheck.version===feedback.id && recheck.filePath===comment.anchor.filePath &&
      recheck.anchor?.snapshotHash===files.get(recheck.filePath) && !!recheck.quote.trim() && !!recheck.reason.trim() &&
      report.recheckTargets?.some(target=>target.commentId===id && target.version===feedback.id && target.filePath===recheck.filePath) &&
      reviews.some(previous=>previous.id!==report.id && previous.commentIds.includes(id) &&
        primarySources(previous).some(source=>source.filePath===recheck.filePath && source.hash===writer.startHashes[recheck.filePath]));
  }));
  const accepted=readings.filter(writer=>{
    const task=tasks.get(writer.creativeTaskId!);
    return task?.status==='completed'&&!!task.authorAcceptedAt&&writer.changedFiles.every(name=>
      task.authorAcceptedHashes?.[name]===files.get(name)&&task.authorReviewedReports?.includes(currentReport(reviews,name)?.id??''));
  });
  return {writers,readings,loops,accepted};
}
