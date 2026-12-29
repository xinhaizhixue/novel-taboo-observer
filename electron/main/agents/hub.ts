import { checkRevisionRequest, revisionGuard, describeRevision } from './revision-guard.js';
import { authorisedDesk, historySchema, logHistory } from './history-desk.js';
import { linkedExclusions } from '../../../src/shared/linked-materials.js';
import {checkKeptLines} from '../../../src/shared/kept-lines.js';
import {writingBasis} from './writing-basis.js';
import {ReviewInput} from './review-input.js';
import {type EditorialAdvice, adviceLabel,revisedPlan} from '../../../src/shared/attempts.js';
import {checkIntent,pinIntent,stageIntent} from './intent.js';
import { authorGuidance } from '../author-guidance.js';
import { previousSummary, invocationPreview } from './invocation.js';
import { comparisonPath, deliveryReferences } from '../../../src/shared/review-selection.js';
import { priorFullDeliveries, shouldReadPreceding } from '../../../src/shared/review-plan.js';
import { wholeChapters } from '../../../src/shared/history-grant.js';
import {classifyOutcome, initialResponseTimeout} from './outcome.js';
import {firstReadingDigest} from '../reading-recovery.js';
import {ASSISTANTS, editingPaths} from '../../../src/shared/creative-actions.js';
import {failAttempt, interruptedAttempt, stoppedReport, UnrecordedAttempts} from './attempt-recovery.js';
import {editedPassages} from './edited-passages.js';
import {Launches,LaunchStopped,type Launch} from './launches.js';
import {readsManuscript,ensureReading,readFindings} from './reading.js';
import {reviewResult} from './review-result.js';
import {EventChanges, type EventStore} from '../events.js';
import {currentLocations} from '../relocation.js';
import {acceptNavigationResult,acceptStyleResult,parseObject} from './structured-result.js';
import { spotName } from './spot-check.js';
import { measuredRun } from './usage.js';
import { includedFeedback, selectedRuleEvidence } from './author-memory.js';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {RunFiles,progressForAuthor,initialReplyTimeout,reconnectGrace} from './run-files.js';
import {planAttempt,type StructuredResult} from './attempt-plan.js';
import path from 'node:path';
import type { AgentAdapterInfo, AgentEvent, AgentRunRequest, AgentTaskRecord, ObserverRunRequest } from '../../../src/shared/types.js';
import { ProjectService } from '../project.js';
import { editableFile, requireEditableFile, validateWritePaths } from '../../../src/shared/work-scope.js';
import { captureTargets } from './delivery.js';
import { outputInstructions,prepareWriting } from './writer-output.js';
import { splitWriting } from './split-writing.js';
import { SerialQueue, hashText, now, writeJson } from '../utils.js';
import type { AdapterRunOptions, AgentAdapter } from './adapter.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { coldReadingSchema, coldReadingPrompt, observerPrompt, observerSchema, taskPrompt } from './prompts.js';

import { compareNaturalPath } from '../../../src/shared/natural-sort.js';
import { SelectedSourceError } from '../context.js';
import { prepareAuthorMaterials, type CheckAuthorMaterials } from './author-materials.js';
import { coldReadingGaps, pendingReview, writerReviewOutcome } from '../literary-review.js';
import type { ReviewReport } from '../../../src/shared/types.js';
import { signalAgent } from './terminate.js';
import { withDeadline } from '../shutdown.js';
import { normalizeReviewQuotes } from '../review-quotes.js';

type Intent=Pick<AgentRunRequest,'role'|'objective'|'scope'|'allowNetwork'>;
function matchingIntent(first:Intent,second:Intent){
  if(first.role!==second.role||!!first.allowNetwork!==!!second.allowNetwork)return false;
  if(first.role!=='observer' && first.objective.trim()!==second.objective.trim())return false;
  return first.role==='memory-curator'||(!first.scope.length&&!second.scope.length)||scopesOverlap(first.scope,second.scope);
}
function alreadyRunning(input:Intent){
  return new Error('相同的“'+ASSISTANTS[input.role].name+'”任务已经在运行。请等待结果或先停止，避免重复消耗。');
}

interface ActiveTask {
  requestId?:string;
  cancellation?: Promise<void>;
  process: ChildProcessWithoutNullStreams;
  record: AgentTaskRecord;
  adapter: AgentAdapter;
  settled: Promise<void>;
}

export function scopesOverlap(left: string[], right: string[]) {
  const normalize = (value: string) => value.replace(/^\.\//, '').replace(/\/$/, '');
  return left.some((a) => right.some((b) => {
    const first = normalize(a); const second = normalize(b);
    return first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`);
  }));
}

export class AgentHub {
  preserveCandidate?: (edit: import('./delivery.js').FileDelivery) => Promise<void>;
  preservePart?: (edit: import('./delivery.js').FileDelivery) => Promise<void>;
  afterPublish?: (edits: import('./delivery.js').FileDelivery[]) => Promise<void>;
  draftFor?: (path:string)=>string|undefined;
  beforePublish?: (paths: string[]) => void;
  validateStart?: (input:AgentRunRequest)=>void;
  onWriterCompleted?: (record: AgentTaskRecord) => void;

  async waitForTask(taskId: string) { await this.active.get(taskId)?.settled; }
  async waitForReviews() { await Promise.all([...this.active.values()].filter((task) => task.record.role === 'observer').map((task) => task.settled.catch(() => {}))); }
  private readonly adapters: Map<AgentAdapterInfo['id'], AgentAdapter>;
  private readonly active = new Map<string, ActiveTask>();
  private readonly reading:ReviewInput;
  private startingReview = false;
  readonly launches=new Launches();
  private readonly preparingIntents=new Set<AgentRunRequest>();
  private readonly startingWriters = new Map<string, string[]>();
  private readonly unrecorded = new UnrecordedAttempts();
  private readonly records = new Map<string, AgentTaskRecord>();
  private recordsFor = '';
  private recordKey() {
    if(!this.project.isActive)return '';
    const {projectId, activeWorkId} = this.project.activeManifest;
    return JSON.stringify([this.project.activeRoot, projectId, activeWorkId,this.project.localCopyId]);
  }
  private readonly listeners = new Set<(event: AgentEvent) => void>();

  constructor(private readonly appData: string, private readonly project: ProjectService, adapters: AgentAdapter[] = [new CodexAdapter(), new ClaudeAdapter(), new CodexAdapter(process.env.NOVEL_OBSERVER_TRAEX_PATH || 'traex', false, undefined, 'traex')], private readonly decisions=new SerialQueue()) {
    this.reading=new ReviewInput(appData,project,file=>this.draftFor?.(file));
    this.adapters = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  }

  subscribe(listener: (event: AgentEvent) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  get hasActiveTasks() { return this.launches.busy || this.active.size>0; }
  resetRecords() { this.records.clear(); this.recordsFor = this.recordKey(); }
  invalidateRecord(taskId:string) {
    if (!this.active.has(taskId)) this.records.delete(taskId);
  }
  async record(taskId: string) {
    if (this.recordsFor !== this.recordKey()) this.resetRecords();
    const cached = this.records.get(taskId);
    if (cached) return cached;
    const restored = (await this.project.state()).agentTasks.find((item) => item.id === taskId);
    if (restored) this.records.set(taskId, restored);
    return restored;
  }
  async workspaceState() {
    const store=this.project.eventStore;
    if(!this.unrecorded.has(store))return this.project.state();
    return this.decisions.run(async()=>{
      const state=await this.project.state();
      if(store!==this.project.eventStore)return state;
      return this.unrecorded.reconcile(store,state,async(record,report)=>{
        const changes=new EventChanges();
        if(report)changes.add('review.report',report,'observer');
        await this.finishAttempt(record,undefined,changes,store);
      });
    });
  }

  async reconcileInterrupted() {
    const changes=new EventChanges();
    const state = await this.project.state();
    const versions=new Map(state.files.flatMap(file=>file.hash?[[file.path,file.hash] as const]:[]));
    for (const record of state.agentTasks.filter((item) => item.state === 'running' || item.state === 'queued')) {
      if (this.active.has(record.id)) continue;
      const interrupted=interruptedAttempt(record,versions);
      if(interrupted.state==='awaiting-author')interrupted.verifiedTextFiles=await this.verifiedTextFiles(interrupted.changedFiles);
      this.records.set(interrupted.id, interrupted);
      changes.add('agent.task',interrupted,'system');
      await this.syncCreativeTask(interrupted,changes);
    }
    for (const report of (state.reviews ?? []).filter((item) => item.status === 'running')) {
      if (this.active.has(report.taskId)) continue;
      const summary = '上次审阅在形成完整结论前中断。本次未自动重跑，请按当前版本重新审阅。';
      const interrupted: ReviewReport = {
        ...report, status: 'failed', completedAt: now(), summary,
        gaps: [...new Set([...report.gaps, '审阅没有存活的执行任务，未获得完整结论。'])]
      };
      changes.add('review.report',interrupted,'system');
    }
    await changes.commit(this.project.eventStore);
  }
  private emit(event: AgentEvent) {
    for (const listener of this.listeners) {
      try { listener(event); } catch { console.warn('任务通知没有送到窗口。'); }
    }
  }
  async list() { return Promise.all([...this.adapters.values()].map((adapter) => adapter.info())); }

  private async verifiedTextFiles(files: string[]) {
    const verified = [];
    for (const file of [...new Set(files)]) {
      if(!editableFile(this.project.activeManifest,file))continue;
      try {
        const read = await this.project.readFile(file);
        verified.push({
          path: file,
          totalCharacters: read.content.length,
          nonWhitespaceCharacters: read.content.replace(/\s/g, '').length,
          hash: read.hash
        });
      } catch { /* Deleted or unsupported paths remain visible in changedFiles. */ }
    }
    return verified;
  }

  private reserveWriter(taskId: string, scope: string[], ignoreTaskId?: string) {
    const activeCollision = [...this.active.entries()].find(([id, item]) => id !== ignoreTaskId && scopesOverlap(scope, editingPaths(item.record)));
    const startingCollision = [...this.startingWriters.entries()].find(([id, item]) => id !== ignoreTaskId && scopesOverlap(scope, item));
    const collision = activeCollision?.[1].record ?? (startingCollision ? { id: startingCollision[0], objective: '正在准备改稿' } : undefined);
    if (collision) throw new Error(`已有助手在重叠范围工作（${collision.objective}）。请等待完成或先停止任务，避免同时改动这份稿件。`);
    this.startingWriters.set(taskId, scope);
  }

  async runTask(input: AgentRunRequest, launch?:Launch):Promise<AgentTaskRecord> {
    if(!launch)return this.launches.run(input.requestId,item=>this.runTask(input,item));
    launch.check();
    const key=input.creativeTaskId;
    if (key && ([...this.preparingIntents].some(task=>task.creativeTaskId===key) ||
      [...this.active.values()].some(task=>task.record.creativeTaskId===key)))
      throw new Error('这项任务已经开始，请等待结果或停止本轮。');
    if([...this.preparingIntents].some(task=>matchingIntent(task,input)))throw alreadyRunning(input);
    this.preparingIntents.add(input);
    try { return await this.prepareTask(input,launch); }
    finally { this.preparingIntents.delete(input); }
  }

  private async prepareTask(input: AgentRunRequest,launch:Launch) {
    const manifest = this.project.activeManifest;
    if ((input.workId && input.workId !== manifest.activeWorkId) || (input.projectRoot && input.projectRoot !== this.project.activeRoot))
      throw new Error('作品已切换，请重新指定写作目标。');
    checkKeptLines(input,input.writePaths??input.scope);
    if(input.twoPartFromHash !== undefined && (input.twoPart !== true ||
      typeof input.twoPartFromHash !== 'string' || !/^[a-f0-9]{64}$/.test(input.twoPartFromHash)))
      throw Error('请重新选择要分两次接写的保存稿。');
    if(input.twoPart && (input.role!=='writer' || input.mode!=='continue' || input.passage ||
      input.parentRunId || input.creativeTaskId || input.onlyChapter || input.commentIds?.length))
      throw Error('请直接选择一个章节开始分次写作。');
    if (input.allowNetwork && input.role !== 'researcher') throw new Error('只有作者单独开启的资料研究可以联网。');
    if (!input.objective.trim()) throw new Error('请描述这次要做的事。');
    if (input.chapterReplyId && (!input.onlyChapter || !input.parentRunId || !readsManuscript(input.role)))
      throw new Error('上轮摘要仅限同章追问，请重新选择。');
    if(input.publicRetryId&&!input.allowNetwork)throw new Error('公开问题须单独选择本轮是否联网。');
    if(input.allowNetwork){
      if(input.objective.length>1500||input.contextPack||input.writePaths?.length||input.readPaths?.length||
        input.scope.length||input.parentRunId||input.creativeTaskId||input.passage||input.authorReviewId!==undefined||input.commentIds?.length)
        throw new Error('公开资料检索只接受独立问题。请移除作品材料、改动范围和历史关联。');
      // Separate request, no history or caller-controlled criteria. Never call the book assembler.
      const request:AgentRunRequest={role:'researcher',adapterId:input.adapterId,objective:input.objective.trim(),
        workId:manifest.activeWorkId,projectRoot:this.project.activeRoot,allowNetwork:true,trackIntent:input.trackIntent,
        model:input.model,reasoningEffort:input.reasoningEffort,readPaths:[],writePaths:[],scope:[],completionCriteria:[]};
      if(input.publicRetryId){
        const state=await this.project.state();
        const parent=state.agentTasks.find(row=>row.id===input.publicRetryId);
        const task=state.tasks.find(row=>row.id===parent?.creativeTaskId);
        if(!parent?.allowNetwork || parent.role!=='researcher'||parent.workId!==manifest.activeWorkId ||
          !['failed','cancelled','interrupted'].includes(parent.state)|| !task || task.latestRunId!==parent.id ||
          task.status==='cancelled'||task.authorAcceptedAt||revisedPlan(task))throw new Error('原公开问题已结束或不属于本书，请单独提出新问题。');
        request.creativeTaskId=task.id;
        request.taskVersion=task.updatedAt;
        request.parentRunId=parent.id;
      }
      return this.start(launch,request,taskPrompt(request),true);
    }
    if (!!input.onlyChapter !== !!input.contextPack?.onlyChapter ||
        (input.onlyChapter && (input.scope.length!==1 || input.scope[0]!==input.contextPack?.filePath)))
      throw new Error('只读本章的材料范围有变化，请重新选择。');
    const modifies = input.role === 'writer' || (input.role === 'researcher' && (input.writePaths ?? input.scope).length > 0);
    const writePaths = modifies ? validateWritePaths(manifest, input.role, input.writePaths ?? input.scope) : [];
    if (!modifies && input.writePaths?.length) throw new Error('只读助手不能改动文件。');
    if (input.readPaths?.some(file => writePaths.includes(file))) throw new Error('同一文件不可同时设为只读参考与修改目标。');
    if (input.contextPack?.projectId && (input.contextPack.projectId !== manifest.projectId || input.contextPack.workId !== manifest.activeWorkId))
      throw new Error('上次预览来自其他作品，请重选材料。');
    let originalPrimary:string|undefined;
    let priorRound:AgentRunRequest['priorRound'];
    if (input.parentRunId || input.creativeTaskId || input.authorReviewId!==undefined || input.commentIds?.length || input.readingRef) {
      const state=await this.project.state();
      const intent=checkIntent(state,input,writePaths);
      if (linkedExclusions(state,input) && (!input.contextPack?.previewed || !input.contextPack.plan))
        throw new Error('相关任务有排除项。请在“本轮材料”核对后再发起。尚未调用模型。');
      input=pinIntent(input,intent);
      if(intent.parent){
        originalPrimary=intent.parent.primaryFile;
        if(intent.parent.onlyChapter&&!input.onlyChapter)
          throw new Error('单章追问不能扩大阅读范围，请另起一项任务。');
        const origin = input.chapterReplyId && input.chapterReplyId!==intent.parent.id
          ? state.agentTasks.find(row=>row.id===input.chapterReplyId) : undefined;
        priorRound=previousSummary(intent.parent,input,origin);
      }
    }
    const previous = input.contextPack;
    const curate=input.role==='memory-curator';
    if(curate)input={...input,readPaths:[],scope:[],passage:undefined};
    const filePath = curate ? undefined : writePaths[0] || previous?.filePath || originalPrimary || input.readPaths?.[0];
    if(!modifies && originalPrimary && originalPrimary!==filePath)
      throw new Error('已切换文件，请回到原文继续或另起一项任务。');
    for (const reference of input.readPaths ?? []) requireEditableFile(manifest, reference);
    const current = filePath ? await this.project.readFile(requireEditableFile(manifest, filePath)) : undefined;
    const previewBuffer = previous?.items.find(item => item.kind === 'current-buffer' && item.source === filePath);
    const content = !modifies && filePath ? this.draftFor?.(filePath) ?? current?.content : current?.content;
    if (!modifies && previewBuffer && (content === undefined || (previewBuffer.hash
          ? hashText(content) !== previewBuffer.hash : previewBuffer.content !== content)))
      throw new Error('预览后稿件有变化，请在当前版本重新准备材料。');
    const {pack:contextPack,checkMaterials} = await prepareAuthorMaterials(this.project,{
      task: input.objective, filePath, content, sourceKeys:previous?.sourceKeys, onlyChapter:input.onlyChapter, intent:input, passage: input.passage, role: input.role, mode: input.mode, readPaths: input.readPaths, writePaths,
      budget: Math.min(80_000, Math.max(previous?.budget ?? 28_000, writePaths.length * 8_000))
    }, previous).catch((cause: unknown) => {
      if (cause instanceof SelectedSourceError) throw new Error(cause.message + '本轮没有调用模型。', { cause });
      throw cause;
    });
    if (modifies && previous && writePaths.some(path => {
      const old = previous.items.find(item => item.source === path && item.hash);
      return old && old.hash !== contextPack.items.find(item => item.source === path)?.hash;
    })) throw new Error('预览之后原稿已变化，请重新预览当前稿再发起。');
    if(previous?.previewed && (!previous.inputHash || previous.inputHash!==contextPack.inputHash))
      throw new Error('预览后资料或作者取舍有变化，请点“本轮材料”重新核对。尚未调用模型。');
    input = { ...input, priorRound, workId: manifest.activeWorkId, contextPack, writePaths, scope: modifies ? writePaths : input.scope };
    if(previous?.previewed && previous.plan && previous.plan.signature!==invocationPreview(input).signature)
      throw new Error('助手、写作要求或交稿方式已变化，请点“本轮材料”核对后再发起。尚未调用模型。');
    const omitted=(input.readPaths||[]).filter(name=>!contextPack.items.some(row=>row.source===name&&(row.included||row.manual)));
    if(omitted.length)throw new Error('指定的参考材料没有完整加入，请检查文件或减少所选章节。');
    if (input.reviewAfter?.referenceHash !== undefined) {
      const hash = input.reviewAfter.referenceHash;
      const path = comparisonPath(input.readPaths, input.reviewAfter.referencePath);
      const state = await this.project.state();
      const prior = priorFullDeliveries(state.files, state.agentTasks, state.manifest.activeWorkId);
      if (shouldReadPreceding(prior, writePaths, input.reviewAfter.interval))
        throw new Error('这次会连读前章，请取消单章对照后再发起。尚未调用模型。');
      if (!path || this.draftFor?.(path) !== undefined ||
          deliveryReferences(state.files, writePaths[0], [path])[0]?.hash !== hash ||
          !wholeChapters([{ filePath: path, hash }], contextPack).has(path))
        throw new Error('对照章已变化或没有整章带入，请保存后重新选择。尚未调用模型。');
    }
    ensureReading(input);
    const structured = ['navigator', 'architect'].includes(input.role) ? 'navigation' : input.role==='memory-curator' ? 'style' : readsManuscript(input.role)?'reading':undefined;
    if(structured==='style'){
      const feedback=includedFeedback(contextPack);
      if(selectedRuleEvidence(feedback.map(entry=>entry.id),feedback).length<2)
        throw new Error('还需要至少两处不同原文上的作者取舍理由。可以直接记录已确定的写作习惯，本次没有调用模型。');
    }
    return this.start(launch,input, taskPrompt(input) + (modifies ? '\n\n' + outputInstructions(input) : ''), !modifies, undefined, structured,checkMaterials);
  }

  private async waitForConcurrentWriters(taskId: string) {
    const running = () => [...this.active.entries()].some(([id, task]) => id !== taskId && editingPaths(task.record).length>0);
    if (!running()) return;
    this.emit({ taskId, type: 'message', at: now(), payload: '审读已返回，正在等待同期改稿结束，以核对文件改动。' });
    while (running() && this.active.get(taskId)?.record.state !== 'cancelled') await new Promise((resolve) => setTimeout(resolve, 100));
  }

  async runObserver(input: ObserverRunRequest,launch?:Launch):Promise<AgentTaskRecord> {
    if(!launch)return this.launches.run(input.requestId,item=>this.runObserver(input,item));
    launch.check();
    if (this.startingReview || [...this.active.values()].some(item => item.record.role === 'observer'))
      throw new Error('已有审阅正在进行，请等本次结束。');
    this.startingReview = true;
    const store=this.project.eventStore, workId=this.project.activeManifest.activeWorkId;
    try {
      const prepared=await this.reading.prepare(input,launch);
      if(store!==this.project.eventStore||workId!==this.project.activeManifest.activeWorkId)
        throw new Error('作品已切换，请在当前作品重新审阅。');
      if('cached' in prepared)return prepared.cached;
      const {run,input:reading,prompt}=prepared;
      try { return await this.start(launch,run,prompt,true,reading,undefined,prepared.checkMaterials); }
      catch(error){
        if(reading.reportId && !this.records.has(launch.id))await store.append('review.report',{
          ...pendingReview(reading,launch.id),status:error instanceof LaunchStopped?'cancelled':'failed',
          completedAt:now(),summary:error instanceof Error?error.message:String(error)
        },'observer',workId);
        throw error;
      }
    }
    finally { this.startingReview = false; }
  }

  /** One durable launch. If a write is interrupted, recovery never sees
   * a half-created task, forwarded opinion or unattached running report. */
  async beforeStart(record:AgentTaskRecord,input:AgentRunRequest,observer?:ObserverRunRequest,check?:()=>void,checkMaterials?:CheckAuthorMaterials){
    const store=this.project.eventStore;
    const source=observer?'observer':'agent';
    const withIntent=!observer&&(input.trackIntent||input.creativeTaskId||input.parentRunId||input.authorReviewId!==undefined||input.commentIds?.length);
    const register=async()=>{
      check?.();
      this.validateStart?.(input);
      const changes=new EventChanges();
      if(withIntent)stageIntent(changes,await this.project.state(),record,input);
      if(observer?.reportId)changes.add('review.report',pendingReview(observer,record.id),'observer');
      changes.add('agent.task',record,source);
      await checkMaterials?.();
      check?.();
      this.validateStart?.(input);
      await changes.commit(store,record.workId);
    };
    return withIntent ? this.decisions.run(register): register();
  }

  private async start(launch:Launch,input: AgentRunRequest, prompt: string, readOnly: boolean, observer?: ObserverRunRequest, structured?: StructuredResult,checkMaterials?:CheckAuthorMaterials) {
    launch.check();
    if(launch.requestId&&[...this.active.values()].some(run=>run.requestId===launch.requestId))throw new Error('本次任务正在运行。');
    const id = launch.id;
    const root = this.project.activeRoot;
    const work = this.project.activeManifest;
    const workId = work.activeWorkId;
    const store = this.project.eventStore;
    const switched = () => this.project.eventStore !== store || workId !== this.project.activeManifest.activeWorkId;
    const interrupted = '作品或分部已切换，未继续使用原任务的材料。请回到原作品重新发起。';
    if (this.recordsFor !== this.recordKey()) this.resetRecords();
    if([...this.active.values()].some(item=>matchingIntent(item.record,input)))throw alreadyRunning(input);
    if (!readOnly) this.reserveWriter(id, input.scope);
    let persisted:AgentTaskRecord|undefined;
    let startingFiles:RunFiles|undefined;
    try {
    const adapter = this.adapters.get(input.adapterId);
    if (!adapter) throw new Error(`未知 Agent 适配器：${input.adapterId}`);
    const info = await adapter.info();
    launch.check();
    if (!info.available) throw new Error(info.reason || `${info.name} 当前不可用`);
    checkRevisionRequest(input);
    const desk=await authorisedDesk(this.project,input);
    if (switched()) throw new Error(interrupted);
    launch.check();
    const targets = readOnly ? undefined : await captureTargets(this.project, input);
    const parts = splitWriting(input,targets,this.preservePart);
    let deliveryRequest = input;
    if (targets) this.beforePublish?.(input.scope);
    const authorRevision = this.project.authorEditRevision;
    const baselineHashes = await this.project.changeSnapshot(work);
    if(observer)this.reading.checkReadingGroup(observer,baselineHashes);
    const basis=targets?writingBasis(this.project,input,file=>this.draftFor?.(file)):undefined;
    if (desk?.previews.length) {
      if (!basis) throw Error('无法核对查找线索的版本。');
      basis.relyOn(desk.previews);
    }
    // Adapter detection may take seconds. Compare the assembled text against the
    // snapshot taken *after* discovery and before recording the intent or invoking a model.
    if(!observer) for(const row of input.contextPack?.items??[]){
      if(!row.included || !row.hash || row.kind==='author-feedback')continue;
      const draft = row.kind==='current-buffer' && readOnly ? this.draftFor?.(row.source) : undefined;
      const current = row.kind==='author-profile' ? authorGuidance(this.project.activeManifest,input.contextPack?.preferenceTargets).hash :
        draft===undefined ? baselineHashes[row.source] : hashText(draft);
      if(row.hash!==current)throw new Error('准备期间稿件或参考资料发生变化，请点“本轮材料”重新核对。尚未调用模型。');
    }
    basis?.check(baselineHashes);
    const persistedStartHashes = targets ? Object.fromEntries([...targets].map(([path, file]) => [path, file.hash])) : {};
    if (targets && [...targets].some(([file, source]) => baselineHashes[file] !== source.hash)) throw new Error('作品在准备期间又有变化，请重新预览。');
    const {record,schema,spot}=planAttempt({id,workId,input,prompt,startHashes:persistedStartHashes,writable:!!targets,observer,structured});
    const runtime=await RunFiles.create(this.appData,work.projectId,id);
    startingFiles=runtime;
    const {directory}=runtime;
    const twoPass=observer&&!spot&&!observer.reuseReadingId;
    const paths=twoPass ? await runtime.prepare(coldReadingSchema(observer),true) : await runtime.prepare(schema);
    if (switched()) throw new Error(interrupted);
    launch.check();
    try {
      await this.beforeStart(record,input,observer,()=>{
        if(switched())throw new Error(interrupted);
        launch.check();
      },checkMaterials);
      persisted=record;
    }catch(cause){
      // append/fsync/close may report an error after the complete batch became
      // visible. Never repeat a launch or invent a task when the write failed.
      const events=await store.view().catch(()=>undefined);
      if(events?.some(row=>row.type==='agent.task' && (row.payload as {id?:string})?.id===record.id))persisted=record;
      if(!events)this.unrecorded.remember(store,{...record,state:'failed',endedAt:now(),
        error:'未能核对任务登记，本次未启动模型。请检查磁盘并刷新。'});
      throw cause;
    }
    let sessionPersistence = Promise.resolve();
    let activeTask: ActiveTask | undefined;
    const onSessionId = (sessionId: string) => {
      if (record.sessionId === sessionId) return;
      record.sessionId = sessionId;
      const snapshot: AgentTaskRecord = { ...record, startHashes: { ...record.startHashes }, changedFiles: [...record.changedFiles] };
      sessionPersistence = sessionPersistence.then(() => store.append('agent.task', snapshot, input.role === 'observer' ? 'observer' : 'agent',workId)).then(() => undefined).catch((error: Error) => {
        this.emit({ taskId: id, type: 'error', at: now(), payload: `会话恢复标识保存失败：${error.message}` });
      });
      this.emit({ taskId: id, type: 'state', at: now(), payload: { state: record.state, role: record.role, phase: 'connected' } });
    };
    const reconnectGraceMs = adapter.id === 'codex' ? reconnectGrace(record) : 0;
    const timing = (verification: boolean) => {
      const startupTimeoutMs = initialReplyTimeout(record, observer?.reviewScope,
        verification && observer?.mode === 'manual');
      return {
        startupTimeoutMs, reconnectGraceMs,
        emit: progressForAuthor(id, event => this.emit(event), startupTimeoutMs, reconnectGraceMs),
      };
    };
    const runOptions:AdapterRunOptions={
      ...paths,taskId:id,model:record.model,prompt,reasoningEffort:record.reasoningEffort,
      ...timing(!!observer?.reuseReadingId && !spot),
      env:{...process.env,GIT_TERMINAL_PROMPT:'0'},readOnly:true,isolateTools:true,ignoreUserConfig:true,
      networkAccess:!!input.allowNetwork, validateOutput:runtime.check,recordRaw:runtime.record,onSessionId,
    };
    const openingPaths = parts && await runtime.prepare(schema,'opening');
    const openingOptions = (context:string): AdapterRunOptions => {
      if (!parts || !openingPaths) throw Error('本轮没有选择分次写作。');
      return {...runOptions, ...openingPaths, prompt:parts.prompt(context), onSessionId:undefined};
    };
    const firstOptions=desk?
      {...runOptions,...await runtime.prepare(historySchema,true),prompt:desk.prompt,pureText:true,onSessionId:undefined}:twoPass?
      {...runOptions,prompt:coldReadingPrompt(observer),pureText:true}:parts?openingOptions(''):runOptions;
    if (observer) await this.reading.checkSelectedFiles(observer,true);
    await checkMaterials?.();
    await basis?.verify();
    await runtime.check();
    if (switched()) throw new Error(interrupted);
    launch.check();
    const run = measuredRun(adapter,firstOptions,record,
      desk?'查找前文':parts?'写作前段':twoPass?'独立阅读':observer?.reuseReadingId?'依据复核':observer?spotName(observer):targets?'写作交付':'建议');

    activeTask = { requestId:launch.requestId,process: run.process, record, adapter, settled: Promise.resolve() };
    this.active.set(id, activeTask);
    this.startingWriters.delete(id);
    this.records.set(id, record);
    this.emit({ taskId: id, type: 'state', at: now(), payload: { state: 'running', role: input.role } });
    const completed = run.completed.then(async (first) => {
      if ((!twoPass && !desk && !parts) || first.exitCode !== 0 || record.state === 'cancelled') return first;
      // A project switch is an interruption. Exit 143 is reserved for an
      // explicit stop. Never pass a lookup reply to the writing protocol.
      if (switched()) return desk || parts ? {...first,exitCode:1} : first;
      let extraContext='';
      if(desk){
        const result=desk.resolve(first.finalMessage);
        if(!basis)throw new Error('无法核对补读依据，未继续写作。');
        basis.relyOn(result.selected);
        await checkMaterials?.();
        await basis.verify();
        await runtime.check();
        if(switched())return {...first,exitCode:1};
        if(this.active.get(id)?.record.state!=='running')return {...first,exitCode:143};
        logHistory(record,desk.prompt,result);
        extraContext=result.context;
        this.emit({taskId:id,type:'message',at:now(),payload:result.selected.length?
          '补读 '+result.selected.length+' 处原文，正在写作。':'本轮没有补读片段，正在写作。'});
      }
      if(parts) {
        const confirmOpening=()=>{
          if(switched() || this.active.get(id)?.record.state!=='running')throw Error('本轮已停止，前段不会写入正文。');
          this.beforePublish?.(input.scope);
        };
        confirmOpening();
        const options=desk ? openingOptions(extraContext) : firstOptions;
        if(desk) {
          const opening=measuredRun(adapter,options,record,'写作前段');
          activeTask!.process=opening.process;
          this.emit({taskId:id,type:'state',at:now(),payload:{state:'running',role:input.role,phase:'drafting'}});
          const reply=await opening.completed;
          first={...reply,raw:[...first.raw,...reply.raw]};
          if(first.exitCode!==0)return first;
        }
        confirmOpening();
        const held=await parts.hold(first.finalMessage,options.prompt);
        if(!held)return first; // A validated request for clarification, never a partial edit.
        deliveryRequest=held.continuation;
        record.openingSaved=held.saved;
        confirmOpening();
        await checkMaterials?.();
        await basis?.verify();
        const [file]=input.scope;
        if((await this.project.readFile(file)).hash!==record.startHashes[file])
          throw Error('写作中章节已变化。前段留在本地历史，未继续写作。');
        await runtime.check();
        confirmOpening();
        this.emit({taskId:id,type:'message',at:now(),payload:'前段已存入本地历史，正在接着写。整章完成后才写入正文。'});
      }
      if(desk || parts) {
        const secondPrompt=[taskPrompt(deliveryRequest),extraContext,outputInstructions(deliveryRequest)].filter(Boolean).join('\n\n');
        record.promptDigest=hashText(secondPrompt);
        if(switched())return {...first,exitCode:1};
        if(this.active.get(id)?.record.state!=='running')return {...first,exitCode:143};
        const writer=measuredRun(adapter,{...runOptions,prompt:secondPrompt},record,'写作交付');
        activeTask!.process=writer.process;
        this.emit({taskId:id,type:'state',at:now(),payload:{state:'running',role:input.role,phase:'drafting'}});
        const reply=await writer.completed;
        return {...reply,raw:[...first.raw,...reply.raw]};
      }
      if (!twoPass) throw new Error('本轮不需要两遍审阅。');
      const originalReading = parseObject(first.finalMessage);
      await runtime.check();
      const normalizedReading = normalizeReviewQuotes(originalReading, observer.bundle!.sources, 'reading');
      const reading = normalizedReading.value as unknown as import('../../../src/shared/types.js').ColdReading;
      observer.quoteNormalizations = normalizedReading.normalizations;
      if(observer.quoteNormalizations.length)await writeJson(path.join(directory, 'cold-reading-original.json'),originalReading);
      const readingGaps = coldReadingGaps(reading, observer.bundle!.sources);
      if (readingGaps.length) throw new Error(`第一遍正文阅读未覆盖全文，不能宣布审查完成：${readingGaps.join('；')}`);
      observer.coldReading = reading;
      await store.append('review.report', { ...pendingReview(observer, id), coldReading: reading, summary: '独立正文阅读已完成，正在结合上下文复核。' }, 'observer',workId);
      await this.reading.checkSelectedFiles(observer,true);
      await checkMaterials?.();
      await runtime.check();
      if (this.active.get(id)?.record.state === 'cancelled') return { ...first, exitCode: 143 };
      this.emit({ taskId: id, type: 'state', at: now(), payload:{state:'running',role:'observer',phase:'checking'} });
      if (this.active.get(id)?.record.state === 'cancelled'||switched()) return first;
      const secondPrompt = observerPrompt(observer);
      const reviewPaths = await runtime.prepare(observerSchema(observer));
      if (this.active.get(id)?.record.state === 'cancelled'||switched()) return first;
      const second = measuredRun(adapter,{ ...runOptions, ...reviewPaths, ...timing(true), prompt: secondPrompt },record,'依据复核');
      activeTask!.process = second.process;
      const result = await second.completed;
      if (record.state === 'running' && !switched() && !result.finalMessage.trim() &&
          initialResponseTimeout(result.exitCode, result.raw) && !observer.recheckTargets?.length) {
        record.coldReadAfterTimeout = firstReadingDigest(pendingReview(observer, id));
      }
      return { ...result, raw: [...first.raw, ...result.raw] };
    });
    const settled = completed.then(async (result) => {
      if (readOnly) await this.waitForConcurrentWriters(id);
      await sessionPersistence;
      if (this.project.eventStore!==store) throw new Error(interrupted);
      record.sessionId = result.sessionId ?? record.sessionId;
      record.finalMessage = targets ? undefined : result.finalMessage.trim();
      let advice:EditorialAdvice|undefined;
      if (targets && result.exitCode === 0 && record.state === 'running') {
        await checkMaterials?.();
        const prepared = prepareWriting(deliveryRequest, targets, result.finalMessage);
        if(input.compareRevision && !prepared.advice){
          const [edit]=prepared.edits;
          const comparison=revisionGuard(input,edit);
          const confirmCurrent=()=>{
            if(switched()||this.active.get(id)?.record.state!=='running')throw new Error('已停止两稿比较，保留原稿。');
            this.beforePublish?.(input.scope);
          };
          confirmCurrent();
          if(this.preserveCandidate)await this.preserveCandidate(edit);
          const comparePaths=await runtime.prepare(comparison.schema,true);
          await checkMaterials?.();
          await basis?.verify();
          if((await this.project.readFile(edit.path)).hash!==edit.hash)throw new Error('原稿已变，已停止两稿比较。');
          this.emit({taskId:id,type:'message',at:now(),payload:'试改未写入正文。正在独立比较两稿。'});
          confirmCurrent();
          const reader=measuredRun(adapter,{
            ...runOptions,...comparePaths,prompt:comparison.prompt,pureText:true,onSessionId:undefined
          },record,'匿名比较');
          activeTask!.process=reader.process;
          const assessment=await reader.completed;
          confirmCurrent();
          await runtime.check();
          if(assessment.exitCode!==0)throw new Error('独立比较未完成，已保留原稿。');
          const verdict=comparison.finish(assessment.finalMessage,!!this.preserveCandidate);
          await checkMaterials?.();
          await basis?.verify();
          if((await this.project.readFile(edit.path)).hash!==edit.hash)throw new Error('原稿已变，未采用旧稿上的比较结果。');
          confirmCurrent();
          record.revisionVerdict=verdict;
          prepared.summary=describeRevision(verdict);
          if(!verdict.adopt)advice='kept';
        }
        if(prepared.advice||advice){
          advice=prepared.advice||advice;
          record.finalMessage=prepared.summary;
        }else{
          const confirm = () => {
            if (record.state !== 'running' || root !== this.project.activeRoot || switched())
              throw new Error('任务已停止或作品已切换，未交付改动。');
            basis?.check();
            this.beforePublish?.(input.scope);
          };
          await this.project.publishDelivery(id, prepared.edits, confirm,basis?.verify);
          record.deliveryHashes = Object.fromEntries(prepared.edits.map(edit => [edit.path, hashText(edit.after)]));
          record.changedFiles = prepared.edits.map(edit=>edit.path);
          const [edit]=prepared.edits;
          if(prepared.edits.length===1&&input.reviewAfter?.check==='changes'){
            record.coverage=editedPassages(edit.before,edit.after);
            record.changedRange=record.coverage?.ranges[0];
          }
          record.notes = prepared.evidence;
          record.finalMessage = prepared.summary;
          try { await this.afterPublish?.(prepared.edits); }
          catch { record.finalMessage += '\n改后快照未能保存，请及时保留这一稿。'; }
          this.emit({ taskId: id, type: 'file-change', at: now(), payload: { paths: input.scope } });
        }
      }
      record.endedAt = now();
      const endHashes = await this.project.changeSnapshot(work);
      for (const name of Object.keys(baselineHashes)) if(!(name in endHashes))endHashes[name]='missing';
      const observedChanges = Object.keys(endHashes).filter((file) => endHashes[file] !== baselineHashes[file]);
      record.concurrentAuthorFiles = observedChanges.filter((file) => this.project.isAuthorEditSince(file, endHashes[file], authorRevision));
      record.concurrentAgentFiles = observedChanges.filter((file) => this.project.isOtherAgentEditSince(id, file, endHashes[file], authorRevision));
      record.changedFiles = observedChanges.filter((file) => !record.concurrentAuthorFiles!.includes(file) && !record.concurrentAgentFiles!.includes(file));
      record.verifiedTextFiles = switched()?[]:await this.verifiedTextFiles(record.changedFiles);
      classifyOutcome(record,readOnly?[]:input.scope,endHashes,result.exitCode,result.raw,advice);
      await this.decisions.run(async()=>{
        const changes=new EventChanges();
        if (switched() && record.state!=='cancelled') {
          record.state='interrupted';
          record.error=interrupted;
          record.finalMessage=undefined;
        }
        if (record.state==='completed'&&readOnly) await checkMaterials?.();
        if (record.state==='completed' && observer) {
          // An explanation is projected onto a live opinion. A dirty reference
          // has no new disk hash yet, but cannot support a current answer.
          if (observer.mode==='explain') this.reading.checkReadingGroup(observer,endHashes);
          const reading=await reviewResult(this.project,observer,parseObject(record.finalMessage||'{}'),id,baselineHashes,changes);
          record.finalMessage=reading.summary;
          record.readingExcerpt=reading.excerpt;
          record.checkedExcerpts=reading.checkedExcerpts;
          if(reading.report && observer.sourceWriterTaskId)
            await this.settleWriterTask(observer.sourceWriterTaskId,{report:reading.report,changes});
        } else if (record.state==='completed' && structured==='navigation') {
          acceptNavigationResult(input,record,(await this.project.state()).continueCard.stage,changes);
        } else if (record.state==='completed' && structured==='style') {
          acceptStyleResult(input,record);
        } else if (record.state==='completed' && structured==='reading'){
          const reading=await readFindings(this.project,input,parseObject(record.finalMessage||'{}'));
          record.findings=reading.findings;
          record.readingLimits=reading.readingLimits;
          record.finalMessage=reading.summary;
        }
        await this.finishAttempt(record,observer,changes,store);
      });
      this.active.delete(id);
      if (!switched() && record.state === 'completed' && record.role === 'writer') {
        try { this.onWriterCompleted?.(record); } catch {
          this.emit({taskId:id,type:'error',at:now(),payload:'正文已保存，未能启动自动检查。可以从审改手动发起。'});
        }
      }
      this.emit({ taskId: id, type: record.state === 'failed' ? 'error' : 'state', at: now(), payload: { state: record.state, role: record.role, changedFiles: record.changedFiles, error: record.error ?? null } });
    }).catch(async (error: Error) => {
      await sessionPersistence;
      failAttempt(record,error);
      if(record.state==='awaiting-author'&&!record.verifiedTextFiles?.length&&!switched())
        record.verifiedTextFiles=await this.verifiedTextFiles(record.changedFiles);
      if(observer||structured)record.finalMessage=undefined;
      await this.recordFailure(record,observer,store);
      this.active.delete(id);
      this.emit({ taskId: id, type: 'error', at: now(), payload: { state: record.state, role: record.role, changedFiles:record.changedFiles, error: record.error || error.message } });
    }).finally(async() => { this.active.delete(id); await runtime.close(); });
    startingFiles=undefined;
    activeTask.settled = settled;
    void settled.catch((error) => console.error('Agent finalization failed:', error));
    return record;
    } catch (cause) {
      await startingFiles?.close();
      if(persisted && !this.active.has(id)){
        persisted.state=cause instanceof LaunchStopped?'cancelled':'failed';persisted.endedAt=now();
        persisted.error=cause instanceof Error ? cause.message : String(cause);
        if(!switched())this.records.set(id,persisted);
        await this.recordFailure(persisted,observer,store);
        this.emit({taskId:id,type:'error',at:now(),payload:{state:persisted.state,role:persisted.role,error:persisted.error}});
      }
      throw cause;
    } finally {
      this.startingWriters.delete(id);
    }
  }

  private async recordFailure(record:AgentTaskRecord,observer:ObserverRunRequest|undefined,store:EventStore) {
    try {
      await this.decisions.run(async()=>{
        // A failed sync can still have left a complete transaction on disk.
        // Never replace it with a second, contradictory result.
        if(store===this.project.eventStore && this.project.activeManifest.activeWorkId===record.workId){
          const actual=(await this.project.state()).agentTasks.find(run=>run.id===record.id);
          if(actual && !['running','queued'].includes(actual.state)){
            Object.assign(record,actual,{error:actual.error});
            return;
          }
        }
        await this.finishAttempt(record,observer,new EventChanges(),store);
      });
    }catch{
      this.unrecorded.remember(store,record);
      record.error=(record.error||'任务未完成。')+' 结束记录未能保存，请检查磁盘后刷新。';
    }
  }

  private async finishAttempt(record:AgentTaskRecord,observer:ObserverRunRequest|undefined,changes:EventChanges,store:EventStore){
    if(observer?.reportId && record.state!=='completed')changes.add('review.report',stoppedReport(pendingReview(observer,record.id),record),'observer');
    changes.add('agent.task',record,record.role==='observer'?'observer':'agent');
    if(store===this.project.eventStore && record.workId===this.project.activeManifest.activeWorkId){
      await this.syncCreativeTask(record,changes);
      await this.syncProjectPosition(record,changes);
    }
    await changes.commit(store,record.workId);
  }

  private async syncCreativeTask(record: AgentTaskRecord,changes:EventChanges) {
    if (!record.creativeTaskId) return;
    const task = (await this.project.state()).tasks.find((item) => item.id === record.creativeTaskId);
    if (!task || task.status==='cancelled' || task.authorAcceptedAt || (task.latestRunId && task.latestRunId !== record.id)) return;
    const awaitingChoice=record.state==='completed'&&['navigator','architect'].includes(record.role);
    const waitingForReview = record.state === 'completed' && record.role === 'writer';
    const completed = record.state === 'completed' && !['writer', 'navigator', 'architect'].includes(record.role);
    const updated = {
      ...task,
      status: completed ? 'completed' as const : adviceLabel(record.state)?'next' as const : (waitingForReview||awaitingChoice) ? 'now' as const : 'blocked' as const,
      whyNow: task.whyNow,
      agentWork: record.state==='awaiting-author' ? record.error : waitingForReview ? `Writer已交付正文，尚待文学审阅与写作要求核对。\n${record.finalMessage || ''}` : record.finalMessage || record.error || task.agentWork,
      links: [...new Set([...task.links, ...record.changedFiles])],
      updatedAt: now(),
      cancellationReason: completed || waitingForReview || awaitingChoice ? undefined : ['cancelled', 'failed', 'interrupted','awaiting-author'].includes(record.state) ? record.error || `Agent ${record.state}` : task.cancellationReason
    };
    changes.add('task.upsert', updated, 'agent');
  }

  private async syncProjectPosition(record: AgentTaskRecord,changes:EventChanges) {
    if (record.state !== 'completed' || record.role !== 'writer') return;
    const manuscriptRoots = this.project.activeManifest.works.map((work) => work.manuscriptRoot.replace(/\/$/, ''));
    const filePath = [...record.changedFiles].sort(compareNaturalPath).reverse().find((file) => manuscriptRoots.some((root) => file === root || file.startsWith(`${root}/`)));
    if (!filePath) return;
    await this.project.markWorkSerializing(filePath);
    const workRoot = manuscriptRoots.find((root) => filePath === root || filePath.startsWith(`${root}/`));
    const lastPosition = currentLocations(await this.project.eventStore.view(),this.project.activeManifest).filter((event) => event.type === 'project.position').at(-1);
    const lastFile = String((lastPosition?.payload as Record<string, unknown> | undefined)?.filePath || '');
    if (workRoot && lastFile && (lastFile === workRoot || lastFile.startsWith(`${workRoot}/`)) && compareNaturalPath(lastFile, filePath) > 0) return;
    const chapter = path.basename(filePath).replace(/\.(?:md|markdown|txt)$/i, '');
    changes.add('project.position', {
      filePath,
      stage: '逐章创作、观察和修订',
      focus: `审查${chapter}并推进下一章`
    }, 'agent');
  }

  private async settleWriterTask(writerId: string,pending?:{changes:EventChanges;report:ReviewReport}) {
    const writer = await this.record(writerId);
    if (!writer?.creativeTaskId) return;
    const state = await this.project.state();
    const task = state.tasks.find((item) => item.id === writer.creativeTaskId);
    if (!task || (task.latestRunId && task.latestRunId !== writerId)) return;
    if (['completed','cancelled'].includes(task.status)) return;
    const files = writer.changedFiles.filter((file) => state.files.some((item) => item.path === file && item.category === 'manuscript'));
    const changes=pending?.changes??new EventChanges();
    const reports=state.reviews?.filter(row=>row.id!==pending?.report.id)??[];
    if(pending){
      const stale=pending.report.sources.some(source=>{
        const current=state.files.find(file=>file.path===source.filePath);
        return !current || (current.hash && current.hash!==source.hash);
      });
      reports.push({...pending.report,stale});
    }
    const result = writerReviewOutcome(writerId, files, reports);
    changes.add('task.upsert', {
      ...task, requiresAuthorReadability:true, status:task.status === 'next' ? 'next' : 'now',
      agentWork:result.complete ? '本轮审阅未见新问题，待作者顺读并确认当前版本。' : '有意见或审阅缺口，请核对 ' + result.missing.join('、'),
      updatedAt:now(), cancellationReason:undefined
    },'observer');
    if(!pending)await changes.commit(this.project.eventStore);
  }

  async cancel(taskId: string) {
    const task = this.active.get(taskId) || (taskId?.startsWith('launch-')?[...this.active.values()].find(run=>run.requestId===taskId):undefined);
    if (!task && this.launches.stop(taskId))return;
    if (!task) throw new Error('任务已经结束或不存在');
    if (task.cancellation) return task.cancellation;
    if(task.record.state!=='running')return task.settled;
    task.record.state = 'cancelled'; task.record.endedAt = now(); task.record.error = '作者停止了任务。';
    // Signal before persistence: a slow disk must not leave the Writer running.
    signalAgent(task.process, 'SIGTERM');
    task.cancellation = (async () => {
      try { await withDeadline(task.settled, 3_000, 'Agent 未响应停止请求'); }
      catch {
        signalAgent(task.process, 'SIGKILL');
        await withDeadline(task.settled, 2_000, 'Agent 已强制停止，结束记录尚未完成');
      }
    })();
    return task.cancellation;
  }

  forceStopAll() {
    this.launches.stopAll();
    for (const task of this.active.values()) {
      try { signalAgent(task.process, 'SIGKILL'); }
      catch (error) { console.warn('Agent could not be killed:', error); }
    }
  }

  async cancelAll() { this.launches.stopAll();await Promise.all([...this.active.keys()].map((id) => this.cancel(id))); }

  /** A follow-up is a new bounded attempt. Never resume a CLI with its prior filesystem permissions. */
  async sendMessage(taskId: string, message: string, overrides?: Pick<AgentRunRequest, 'model' | 'reasoningEffort'>,launch?:Launch) {
    const record = await this.record(taskId);
    if (!record || this.active.has(taskId) || record.role === 'observer') throw new Error('请从已结束的任务继续。审阅请在当前稿重新发起。');
    if (record.workId !== this.project.activeManifest.activeWorkId) throw new Error('原任务没有当前作品授权，请从本章重新发起。');
    if (record.retiredScope) throw new Error('文件已移动，请重新选择材料和本次修改范围。');
    if (record.onlyChapter) throw new Error('请从单章任务中追问，核对本轮材料。');
    if (record.keepPassages?.length) throw new Error('原任务指定了保留原句，请按最新正文重新核对。');
    if (record.passage) throw new Error('原任务限定了选段，请在最新正文重新选择后发起。');
    if (record.role === 'writer' && !record.writePaths?.length) throw new Error('旧任务缺少明确章节授权，请重新选择正文。');
    const latest = record.creativeTaskId && (await this.project.state()).tasks.find(task => task.id === record.creativeTaskId);
    if (latest && latest.latestRunId && latest.latestRunId !== record.id) throw new Error('已有更新的尝试，请从最新一次继续。');
    return this.runTask({
      adapterId: record.adapterId, role: record.role, scope: record.scope, readPaths: record.readPaths, writePaths: record.writePaths,
      parentRunId: taskId, creativeTaskId: record.creativeTaskId, objective: message.trim(),
      mode: record.role === 'writer' ? 'revise' : undefined, completionCriteria: record.completionCriteria,
      model: overrides?.model || record.model, reasoningEffort: overrides?.reasoningEffort || record.reasoningEffort,
      expectedHashes: record.deliveryHashes ?? record.startHashes
    },launch);
  }
}
