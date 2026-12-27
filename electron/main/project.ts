import { chapterSubtitle } from '../../src/shared/chapter-subtitle.js';
import { requireEditableText } from '../../src/shared/text-position.js';
import { taskOrder } from '../../src/shared/task-progress.js';
import { primaryGoal } from '../../src/shared/creative-goals.js';
import {writingLocation} from './writing-location.js';
import {precedingText, type PriorRequest} from '../../src/shared/prior-text.js';
import {discussionMatches, type DiscussionQuery} from '../../src/shared/prior-phrases.js';
import { checkedTarget, currentPhase, nextWritingNote, type WritingPlanInput } from '../../src/shared/writing-plan.js';
import type { FileDelivery } from './agents/delivery.js';
import { RetainedChanges } from './write-outcome.js';
import { factWithCurrentEvidence } from '../../src/shared/story.js';
import { matchesInFile,sortMatches,titleRanker } from './search.js';
import { taskBlockers } from '../../src/shared/delivery-state.js';
import { projectComments } from '../../src/shared/recheck.js';
import { commentNeedsAction } from '../../src/shared/comments.js';
import { manuscriptCharacters } from '../../src/shared/manuscript.js';
import { moveDocument, currentLocations, scopedJournal } from './relocation.js';
import { lstat,mkdir, readFile, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { bookLayout, initializeBook, prepareNewDirectory, seedFiles } from './book-creation.js';
import { DATA_VERSION, MANIFEST_PATH, PROJECT_FOLDERS, SUPPORTED_TEXT_EXTENSIONS } from '../../src/shared/constants.js';
import { auditPlanning, STORY_PLAN_TEMPLATE, storyPlanPath } from '../../src/shared/planning-audit.js';
import { TextIndex,UnreadableText,revisionOf } from './text-index.js';
import type { AuthorProfile, ContinueCard, CreativeTask, GitPolicy, Goal, ProjectFile, ProjectManifest, ProjectState } from '../../src/shared/types.js';
import { relocateComment } from './observer.js';
import { chapterPositions } from '../../src/shared/review-plan.js';
import { projectExplanations } from './agents/explanation.js';
import { guidanceForWork } from './author-guidance.js';
import { chapterTargets } from '../../src/shared/preference-scope.js';
import { projectReviewDesk } from './review-projection.js';
import {reduceEvents} from './project-journal.js';
import { EventStore, type EventChanges } from './events.js';
import { GitService } from './git.js';
import { editableFile, requireEditableFile, validRelativeFile } from '../../src/shared/work-scope.js';
import { nextWorkNumber, publishManifest, validateManifest } from './manifest.js';
import { checkedPath, SerialQueue, atomicWrite, exists, fileInfo, hashText, now, readJson, safeRelative, uid } from './utils.js';

// A project id travels with a Git clone. Local drafts and removed files
// belong to a particular on-disk directory, even if that directory is renamed.
async function directoryKey(root:string){
 const info=await lstat(root,{bigint:true});
 if(!info.isDirectory()||info.isSymbolicLink())throw new Error('请重新选择原作品目录。');
 return hashText([info.ino,info.birthtimeNs,info.birthtimeNs===0n?info.dev:''].join('/'));
}

export type AuthorReplacement = FileDelivery & {revision:string;chapterKey:string};

export class ProjectService {
  private copyKey='';
  get localCopyId(){return this.copyKey;}

  async verifyDirectory(manifest=false){
    const root=this.activeRoot;
    const key=this.copyKey;
    if(!key||key!==await directoryKey(root).catch(()=>null)||root!==this.root||key!==this.copyKey)
      throw new Error('原作品目录已移动或被替换。请重新打开作品，未写入新目录。');
    if(manifest){
      const current=await readJson<ProjectManifest>(await checkedPath(root,MANIFEST_PATH));
      if(root!==this.root||key!==this.copyKey||JSON.stringify(current)!==JSON.stringify(this.activeManifest))
        throw new Error('作品清单已被其他窗口更改，请重新打开作品再试。');
    }
  }

  deactivate(){
    this.root='';this.copyKey='';
    this.manifest=undefined;this.events=undefined;this.git=undefined;this.index=undefined;
    this.openedDirty.clear();this.agentEdits.clear();this.authorEdits.clear();
    this.authorRevision++;
  }
  private root = '';
  private index?: TextIndex;
  private get textIndex() {
    if (!this.index) throw new Error('尚未打开作品。');
    return this.index;
  }
  get indexStats() { return {...this.textIndex.stats, ...this.eventStore.stats}; }
  async indexedText(file: ProjectFile) {
    if (!editableFile(this.activeManifest, file.path)) throw new Error('请选择当前作品中的文件。');
    const index = this.textIndex;
    const value = await index.read(file);
    if (index !== this.textIndex || (file.hash && file.hash !== value.hash))
      throw new Error('作品或文件已变化，请刷新材料。');
    return value;
  }
  private manifest?: ProjectManifest;
  private events?: EventStore;
  private git?: GitService;
  private openedDirty = new Set<string>();
  private readonly changes = new SerialQueue();
  private authorRevision = 0;

  private mutate<T>(operation: () => Promise<T>) {
    const root = this.activeRoot, index=this.textIndex;
    return this.changes.run(async () => {
      await this.verifyDirectory(true);
      if (root !== this.activeRoot || index!==this.textIndex) throw new Error('作品已切换，未执行旧操作。');
      return operation();
    });
  }

  private async saveManifest(next: ProjectManifest) {
    await publishManifest(this.activeRoot, this.activeManifest, next);
    this.manifest = next;
  }
  private agentEdits = new Map<string, { taskId: string; revision: number; hash: string }>();
  private authorEdits = new Map<string, { revision: number; hash: string }>();
  constructor(private readonly sessionId: string) {}

  /** Keep the old book live until opening, re-reading and watching the new book have all succeeded. */
  async switchRoot<T>(load:()=>Promise<T>) {
    const old={root:this.root,copyKey:this.copyKey,manifest:this.manifest,index:this.index,git:this.git,events:this.events,
      agentEdits:this.agentEdits,authorEdits:this.authorEdits,openedDirty:this.openedDirty,authorRevision:this.authorRevision};
    try{return await load();}
    catch(error){Object.assign(this,old);throw error;}
  }

  get isActive() { return Boolean(this.root && this.manifest); }
  get activeRoot() { if (!this.root) throw new Error('尚未打开作品仓库'); return this.root; }
  get activeManifest() { if (!this.manifest) throw new Error('尚未打开作品仓库'); return this.manifest; }
  get eventStore() { if (!this.events) throw new Error('尚未打开作品仓库'); return this.events; }
  get gitService() { if (!this.git) throw new Error('尚未打开作品仓库'); return this.git; }
  get authorEditRevision() { return this.authorRevision; }

  isAuthorEditSince(file: string, hash: string, revision: number) {
    const edit = this.authorEdits.get(file);
    return Boolean(edit && edit.revision > revision && edit.hash === hash);
  }

  recordAgentEdits(taskId: string, hashes: Record<string, string>) {
    for (const [file, hash] of Object.entries(hashes)) this.agentEdits.set(file, { taskId, hash, revision: ++this.authorRevision });
  }

  isOtherAgentEditSince(taskId: string, file: string, hash: string, revision: number) {
    const edit = this.agentEdits.get(file);
    return Boolean(edit && edit.taskId !== taskId && edit.revision > revision && edit.hash === hash);
  }

  private recordAuthorEdit(file: string, hash: string) {
    // Only in-process workbench operations issue these receipts. A repository
    // event or an Agent's claimed origin is not proof that the author wrote it.
    this.authorEdits.set(file, { revision: ++this.authorRevision, hash });
  }

  async create(input: { root: string; title: string; kind: 'series' | 'novel'; idea?: string; targetCharacters?: number },imported:import('./import.js').ImportedFile[] = []) {
    if (!path.isAbsolute(input.root.trim())) throw new Error('仓库位置必须是绝对路径。可以填写尚不存在的新目录。');
    if (imported.some(file=>!validRelativeFile(file.path)) || new Set(imported.map(file=>file.path.normalize('NFC').toLowerCase())).size!==imported.length)
      throw new Error('导入路径无效或同名，未创建作品。');
    const targetCharacters = checkedTarget(input.targetCharacters ?? 0);
    const root = path.resolve(input.root.trim());
    await prepareNewDirectory(root);
    const timestamp = now();
    const workId = 'work-1';
    const manuscriptRoot = input.kind === 'series' ? 'manuscript/work-1' : 'manuscript';
    const firstChapter = manuscriptRoot + '/' + (imported[0]?.path || '第一章.md');
    const latest = [...imported].reverse().find(file=>manuscriptCharacters(file.content)>0);
    const startPath = latest ? manuscriptRoot + '/' + latest.path : firstChapter;
    const manifest: ProjectManifest = {
      schemaVersion: DATA_VERSION,
      projectId: uid('novel'),
      title: input.title.trim() || '未命名作品',
      kind: input.kind,
      language: 'zh-CN',
      createdAt: timestamp,
      updatedAt: timestamp,
      targetCharacters,
      gitPolicy: 'author-checkpoints',
      activeWorkId: workId,
      works: [{ id: workId, title: input.title.trim() || '未命名作品', manuscriptRoot, status: latest ? 'serializing' : 'planning' }]
    };
    const seeds=seedFiles(manifest,imported,input.idea);
    const position = latest ? {filePath:startPath,stage:'逐章创作与修订',focus:'从导入的最后一章接着写'} :
      {filePath:firstChapter,stage:'灵感与创作意图',focus:'把一句灵感发展为可开书方向'};
    await initializeBook(root,manifest,this.sessionId,seeds,[
      {type:'goal.upsert',payload:this.defaultGoal(input.idea),source:'navigator'},
      {type:'task.upsert',payload:this.defaultTask(input.idea, firstChapter),source:'navigator'},
      {type:'project.position',payload:position,source:'system'}
    ],true);
    await this.activate(root,manifest);
    return this.state();
  }

  /** Read-only diagnostics for an existing work. Never initialize, seed, watch or repair. */
  async inspect(root: string) {
    if (!path.isAbsolute(root)) throw new Error('请选择作品的完整目录。');
    const manifest = await readJson<ProjectManifest>(await checkedPath(root, MANIFEST_PATH));
    validateManifest(root, manifest);
    if (manifest.schemaVersion !== DATA_VERSION) throw new Error('数据版本不同，无法可靠审计。');
    for (const dir of PROJECT_FOLDERS) await checkedPath(root, dir);
    await this.activate(root, manifest);
    return this.state();
  }

  async open(rootInput: string) {
    if (!path.isAbsolute(rootInput)) throw new Error('请选择作品的完整目录。');
    const root = path.resolve(rootInput);
    if (!(await exists(root))) throw new Error('作品目录不存在');
    for (const dir of ['.novel', MANIFEST_PATH, ...PROJECT_FOLDERS]) await checkedPath(root, dir);
    const git = new GitService(root);
    const manifestPath = path.join(root, MANIFEST_PATH);
    let manifest: ProjectManifest;
    const layout=await bookLayout(root);
    if(layout==='import')throw new Error('这是原稿目录。请用“导入稿件”复制到新作品，原目录不会改动。');
    let openedDirty:Set<string>;
    if (layout==='book') {
      manifest = await readJson<ProjectManifest>(manifestPath);
      validateManifest(root, manifest);
      for (const work of manifest.works) await checkedPath(root, work.manuscriptRoot);
      if (manifest.schemaVersion > DATA_VERSION) throw new Error(`项目数据版本 ${manifest.schemaVersion} 高于当前支持版本 ${DATA_VERSION}，请升级工作台`);
      if (manifest.schemaVersion < DATA_VERSION) throw new Error(`项目数据版本 ${manifest.schemaVersion} 低于当前支持版本 ${DATA_VERSION}。工作台没有静默改写：请先备份仓库，再使用对应版本的显式迁移器升级。`);
      await git.ensureRepository();
      openedDirty=new Set((await git.status()).files.map(file=>file.path));
      for (const folder of PROJECT_FOLDERS) await mkdir(path.join(root, folder), { recursive: true });
    } else {
      const title = path.basename(root);
      const timestamp = now();
      manifest = { schemaVersion: DATA_VERSION, projectId: uid('novel'), title, kind: 'novel', language: 'zh-CN', createdAt: timestamp, updatedAt: timestamp, activeWorkId: 'work-1', works: [{ id: 'work-1', title, manuscriptRoot: 'manuscript', status: 'serializing' }] };
      openedDirty=await initializeBook(root,manifest,this.sessionId,
        layout==='empty'?seedFiles(manifest,[],'',false):[],[
          {type:'goal.upsert',payload:this.defaultGoal(),source:'navigator'},
          {type:'task.upsert',payload:this.defaultTask(),source:'navigator'}
        ],false);
    }
    await this.activate(root, manifest, openedDirty);
    const events = await this.eventStore.view();
    if (!events.length && !this.eventStore.diagnostics.length) {
      const active=manifest.works.find(work=>work.id===manifest.activeWorkId)??manifest.works[0];
      const first=(await this.files()).find(item=>item.path.startsWith(active.manuscriptRoot+'/'))?.path;
      await this.eventStore.appendBatch([
        {type:'goal.upsert',payload:this.defaultGoal(),source:'navigator'},
        {type:'task.upsert',payload:this.defaultTask('',first || active.manuscriptRoot+'/第一章.md'),source:'navigator'}
      ]);
    }
    return this.state();
  }

  async addWork(titleInput: string) {
    return this.mutate(() => this.applyAddWork(titleInput));
  }

  private async applyAddWork(titleInput: string) {
    if (this.activeManifest.kind !== 'series') throw new Error('独立小说不需要添加系列作品');
    const title = titleInput.trim();
    if (!title) throw new Error('作品名不能为空');
    const id = uid('work');
    const root = this.activeRoot;
    let number = nextWorkNumber(this.activeManifest);
    // Older manifests have no counter. Reserve even a removed last volume from their event history.
    if (!this.activeManifest.nextWorkNumber) {
      for (const event of await this.eventStore.view()) {
        if (event.type !== 'file.trashed') continue;
        const old = Number(/^manuscript\/work-(\d+)$/.exec(String((event.payload as { originalPath?: string })?.originalPath))?.[1]);
        if (Number.isSafeInteger(old) && old >= number) number = old + 1;
      }
    }
    await checkedPath(root, 'manuscript');
    await mkdir(path.join(root, 'manuscript'), { recursive: true });
    let manuscriptRoot: string;
    for (;;) {
      if (!Number.isSafeInteger(number + 1)) throw new Error('作品清单的分部序号异常，未覆盖任何文件。');
      manuscriptRoot = 'manuscript/work-' + number++;
      try { await mkdir(path.join(root, manuscriptRoot)); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    const work = { id, title, manuscriptRoot, status: 'planning' as const, targetCharacters:0 };
    const next = { ...this.activeManifest, nextWorkNumber: number, activeWorkId: id, updatedAt: now(), works: [...this.activeManifest.works, work] };
    const chapter = path.join(root, manuscriptRoot, '第一章.md');
    const created: Array<[string, string]> = [];
    try {
      const plan = await checkedPath(root, storyPlanPath(next));
      for (const [file, value] of [[chapter, '# 第一章\n\n'], [plan, STORY_PLAN_TEMPLATE]]) {
        await atomicWrite(file, value, { exclusive: true });
        created.push([file, value]);
      }
      await this.saveManifest(next);
    } catch (error) {
      for (const [file, value] of created) {
        if (await readFile(file, 'utf8').catch(() => null) === value) await unlink(file).catch(() => {});
      }
      await rmdir(path.join(root, manuscriptRoot)).catch(() => {});
      throw error;
    }
    this.recordAuthorEdit(`${manuscriptRoot}/第一章.md`, hashText('# 第一章\n\n'));
    this.recordAuthorEdit(storyPlanPath(this.activeManifest), hashText(STORY_PLAN_TEMPLATE));
    await this.eventStore.append('project.position', { filePath: `${manuscriptRoot}/第一章.md`, stage: '灵感与创作意图', focus: `为《${title}》确定可开书方向` }, 'system');
    return this.state();
  }

  async activateWork(workId: string) {
    return this.mutate(() => this.applyActivateWork(workId));
  }

  private async applyActivateWork(workId: string) {
    const work = this.activeManifest.works.find((item) => item.id === workId);
    if (!work) throw new Error('作品不存在');
    await this.saveManifest({ ...this.activeManifest, activeWorkId: workId, updatedAt: now() });
    const previous = reduceEvents(currentLocations(await this.eventStore.view(), this.activeManifest)).lastFile;
    const available = await this.files();
    const firstFile = available.find(file => file.path === previous && file.path.startsWith(work.manuscriptRoot + '/')) ?? available.find((file) => file.path.startsWith(`${work.manuscriptRoot}/`));
    await this.eventStore.append('project.position', { filePath: firstFile?.path || '', stage: work.status === 'planning' ? '灵感与创作意图' : '逐章创作与修订', focus: `继续《${work.title}》` }, 'system');
    return this.state();
  }

  async updateWritingPlan(input:WritingPlanInput) {
    return this.mutate(async () => {
      const manifest = this.activeManifest;
      const work = manifest.works.find(item => item.id === (manifest.activeWorkId || manifest.works[0].id))!;
      if (input.projectRoot!==this.activeRoot || input.workId!==work.id) throw new Error('作品已切换，请重新打开写作计划。');
      const state=await this.state();
      const stats=state.manuscriptStats;
      if (!input.expectedPlan || input.expectedPlan!==stats.planVersion) throw new Error('写作计划已更新，请重新打开后再保存。');
      const nextNote=nextWritingNote(work.nextNote,input);
      if(input.action==='finish-note'||input.action==='restore-note'){
        await this.saveManifest({ ...manifest, updatedAt:now(),
          works:manifest.works.map(item=>item.id===work.id?{...work,nextNote}:item) });
        return this.state();
      }
      const targetCharacters=checkedTarget(input.targetCharacters);
      if(input.status==='completed'&&state.files.some(file=>file.category==='manuscript'&&file.unreadable))
        throw new Error('还有不可读的章节，请先核对原稿再标记完结。');
      if (!stats.draftedChapterCount && input.status!=='planning') throw new Error('有了正文后再标记阶段。');
      if (stats.draftedChapterCount && !['serializing','revision','completed'].includes(input.status)) throw new Error('请重新确认创作阶段。');
      if (input.status==='completed' && input.manuscriptVersion!==stats.version)
        throw new Error('正文已变化，请核对当前稿后再标记完结。');
      const updated = { ...work, targetCharacters, status:input.status, nextNote,
        completedVersion:input.status==='completed' ? stats.version : undefined };
      await this.saveManifest({ ...manifest, updatedAt:now(),
        ...(manifest.kind==='novel'?{targetCharacters}:{}),
        works:manifest.works.map(item=>item.id===work.id?updated:item) });
      return this.state();
    });
  }

  async updateGitPolicy(policy: GitPolicy) {
    return this.mutate(() => this.applyUpdateGitPolicy(policy));
  }

  private async applyUpdateGitPolicy(policy: GitPolicy) {
    if (policy !== 'author-checkpoints' && policy !== 'local-only') throw new Error('不支持的 Git 提交策略');
    const previous = this.activeManifest.gitPolicy ?? 'author-checkpoints';
    if (previous === policy) return this.state();
    await this.saveManifest({ ...this.activeManifest, gitPolicy: policy, updatedAt: now() });
    await this.eventStore.append('project.policy.updated', { git: policy, previousGit: previous, updatedAt: this.activeManifest.updatedAt }, 'author');
    return this.state();
  }

  async markWorkSerializing(filePath?: string) {
    return this.mutate(() => this.applyMarkWorkSerializing(filePath));
  }

  private async applyMarkWorkSerializing(filePath?: string) {
    const normalized = filePath?.replaceAll('\\', '/');
    const target = normalized
      ? this.activeManifest.works.find((work) => normalized === work.manuscriptRoot || normalized.startsWith(`${work.manuscriptRoot.replace(/\/$/, '')}/`))
      : this.activeManifest.works.find((work) => work.id === this.activeManifest.activeWorkId);
    if (!target || target.status !== 'planning') return this.activeManifest;
    await this.saveManifest({
      ...this.activeManifest,
      updatedAt: now(),
      works: this.activeManifest.works.map((work) => work.id === target.id ? { ...work, status: 'serializing' as const } : work)
    });
    return this.activeManifest;
  }

  // Keep the manifest and its associated event group in one serialized
  // operation. publishManifest also checks for edits by another window.
  private changeTrashedWork<T>(change:()=>Promise<T>,commit?:()=>Promise<unknown>) {
    return this.mutate(async()=>{
      const before=this.activeManifest;
      const result=await change();
      try {await commit?.();}
      catch(error){await this.saveManifest(before);throw error;}
      return result;
    });
  }

  async removeWorkForTrash(workId: string,commit?:()=>Promise<unknown>) {
    return this.changeTrashedWork(() => this.applyRemoveWorkForTrash(workId),commit);
  }

  private async applyRemoveWorkForTrash(workId: string) {
    if (this.activeManifest.kind !== 'series') throw new Error('只有系列仓库可以单独移除其中一部作品');
    if (this.activeManifest.works.length <= 1) throw new Error('系列仓库至少保留一部作品；如需删除全部内容，请从作品中心处理整个仓库');
    const index = this.activeManifest.works.findIndex((item) => item.id === workId);
    if (index < 0) throw new Error('系列作品不存在');
    const item = this.activeManifest.works[index];
    const wasActive = this.activeManifest.activeWorkId === item.id;
    const works = this.activeManifest.works.filter((work) => work.id !== item.id);
    await this.saveManifest({ ...this.activeManifest, nextWorkNumber: nextWorkNumber(this.activeManifest), works, activeWorkId: wasActive ? works[0].id : this.activeManifest.activeWorkId, updatedAt: now() });
    return { item, index, wasActive };
  }

  async restoreWorkFromTrash(backup: { item: ProjectManifest['works'][number]; index: number; wasActive: boolean },commit?:()=>Promise<unknown>) {
    return this.changeTrashedWork(() => this.applyRestoreWorkFromTrash(backup),commit);
  }

  private async applyRestoreWorkFromTrash(backup: { item: ProjectManifest['works'][number]; index: number; wasActive: boolean }) {
    if (this.activeManifest.kind !== 'series') throw new Error('当前仓库不是系列作品，无法恢复该作品条目');
    if (this.activeManifest.works.some((item) => item.id === backup.item.id || item.manuscriptRoot === backup.item.manuscriptRoot)) throw new Error('同一系列作品或正文目录已经存在，未覆盖任何内容');
    const works = [...this.activeManifest.works];
    works.splice(Math.max(0, Math.min(backup.index, works.length)), 0, backup.item);
    await this.saveManifest({ ...this.activeManifest, works, activeWorkId: backup.wasActive ? backup.item.id : this.activeManifest.activeWorkId || backup.item.id, updatedAt: now() });
  }

  async linkAuthorProfile(profile: AuthorProfile) {
    const workId=this.activeManifest.activeWorkId;
    return this.mutate(() => {
      if(this.activeManifest.activeWorkId!==workId) throw new Error('分部发生变化，未保存规则。');
      return this.applyLinkAuthorProfile(profile);
    });
  }

  private async applyLinkAuthorProfile(profile: AuthorProfile) {
    // Keep every rule and its status portable. Runtime prompts distinguish
    // confirmed constraints from candidates and rejected proposals.
    const snapshot: AuthorProfile = { ...profile, rules: [...profile.rules] };
    const manifest=this.activeManifest;
    const workId=manifest.activeWorkId??manifest.works[0].id;
    const link={ id: profile.id, snapshot: JSON.stringify(snapshot) };
    const change=manifest.kind==='novel'||workId==='work-1'?{authorProfile:link}:{workProfiles:{...manifest.workProfiles,[workId]:link}};
    await this.saveManifest({ ...manifest, ...change, updatedAt: now() });
    try {await this.eventStore.append('author-profile.linked', {
      id: profile.id,
      totalRuleCount: snapshot.rules.length,
      confirmedRuleCount: snapshot.rules.filter((rule) => rule.status === 'confirmed').length,
      candidateRuleCount: snapshot.rules.filter((rule) => rule.status === 'candidate').length,
      updatedAt: profile.updatedAt
    }, 'author');}
    catch{return '偏好已保存，但本次历史记录未写入。请检查磁盘空间和写入权限。';}
  }

  private async activate(root: string, manifest: ProjectManifest, openedDirty = new Set<string>()) {
    this.agentEdits=new Map();
    this.authorEdits=new Map();
    this.authorRevision += 1;
    this.copyKey=await directoryKey(root);
    this.root = root;
    this.index = new TextIndex(root);
    this.manifest = manifest;
    const copy=this.copyKey;
    this.events = new EventStore(root, this.sessionId, () => this.activeManifest.activeWorkId, async()=>{
      if(await directoryKey(root).catch(()=>null)!==copy)throw new Error('原作品目录已移动或被替换，未追加记录。');
    });
    this.git = new GitService(root);
    this.openedDirty = openedDirty;
  }

  // The recovery service needs links as recorded, before active grants are
  // withheld. Never use this snapshot for a model call or editor action.
  async recordsForRestore(pending: EventChanges) {
    const store = this.eventStore;
    const manifest = this.activeManifest;
    const rows = await store.view();
    if (store !== this.eventStore || manifest !== this.activeManifest) throw new Error('作品已切换，请重新选择。');
    const next = pending.preview(store.sessionId,manifest.activeWorkId);
    const {tasks,comments,facts} = reduceEvents(currentLocations([...rows,...next],manifest));
    return {tasks,comments,facts};
  }

  async state(allWorks = false): Promise<ProjectState> {
    const index=this.textIndex;
    const work=this.activeManifest.activeWorkId;
    await this.verifyDirectory();
    const [{ files, currentTexts, planningDocuments }, events, git] = await Promise.all([this.textSnapshot(allWorks), this.eventStore.view(), this.gitService.status()]);
    if (index!==this.textIndex || work!==this.activeManifest.activeWorkId) throw new Error('作品已切换。');
    const planningScope = this.activeManifest.kind === 'series' ? `planning/${this.activeManifest.activeWorkId || 'work-1'}/` : 'planning/';
    const planningAudit = auditPlanning(planningDocuments.filter((doc) => this.activeManifest.kind !== 'series' || doc.path.startsWith(planningScope) || doc.path.startsWith(`canon/${this.activeManifest.activeWorkId || 'work-1'}/`)));
    const journal=scopedJournal(events,this.activeManifest);
    const reduced=reduceEvents(journal.rows);
    const archivedComments: ProjectState['comments'] = [];
    if (journal.removedComments.size) {
      reduced.comments = reduced.comments.filter(comment => {
        if (!journal.removedComments.has(comment.id)) return true;
        archivedComments.push({...comment,status:'stale',version:'historical'});
        return false;
      });
    }
    // A missing member invalidates the whole grant. Keep unaffected links
    // for navigation, but do not silently narrow or transfer a writer task.
    reduced.tasks = reduced.tasks.map(task => task.removedLinks?.length ? {
      ...task,
      links:task.links.filter(name=>!task.removedLinks!.includes(name)),
      writePaths:[], readPaths:[],
      status:task.status==='next'||task.status==='now'?'blocked':task.status
    } : task);
    const dataWarnings=[...this.eventStore.diagnostics];
    const unreadable=files.filter(file=>file.unreadable&&editableFile(this.activeManifest,file.path));
    if(unreadable.length)dataWarnings.push(unreadable.length+' 份稿件或资料不可读，未纳入字数、搜索和写作材料。请保留原件并转换为 UTF-8 副本。'+unreadable.slice(0,3).map(file=>file.path).join('、'));
    const skipped=this.textIndex.skippedDirectories;
    if(skipped.length)dataWarnings.push('已跳过 '+skipped.length+' 个独立作品或版本库，未把它们作为本书稿件。'+skipped.slice(0,3).join('、'));
    if(journal.ambiguous)dataWarnings.push('有 '+journal.ambiguous+' 条记录的分部和材料不一致，已保留历史原件，未用于当前稿件。');
    const activeFiles = files.filter(file => file.category === 'manuscript' && editableFile(this.activeManifest, file.path));
    const drafted = activeFiles.filter(file => file.bodyCharacters);
    const totalCharacters = drafted.reduce((sum,file) => sum + file.bodyCharacters!, 0);
    if (drafted.length) {
      const launched = new Set(reduced.agentTasks.map(run=>run.creativeTaskId));
      // Retire only the built-in prompt. Leave edited, manually assigned and previously accepted tasks alone.
      reduced.tasks = reduced.tasks.map(task => task.source === 'navigator' && task.assignee === 'navigator'
        && !task.requiresAuthorReadability && !task.latestRunId && !launched.has(task.id) && ['next','now','blocked'].includes(task.status)
        && task.title === '完成开书最小准备' && task.description === '确认故事承诺、主角、核心冲突和第一章目标。'
        ? { ...task, status: 'completed' } : task);
      if (!reduced.stage || ['灵感与创作意图', '全书路线与结局假设', '开篇和前三章', '逐章创作'].includes(reduced.stage)) reduced.stage = '逐章创作与修订';
      if (/^(把一句灵感发展为可开书方向|为《.+》确定可开书方向|完成开书最小准备)$/.test(reduced.focus ?? '')) reduced.focus = undefined;
    }
    const hashes: Record<string,string> = Object.fromEntries(files.filter(file=>file.hash && !file.unreadable && editableFile(this.activeManifest,file.path)).map(file => [file.path,file.hash!]));
    reduced.facts=reduced.facts.map(fact=>factWithCurrentEvidence(fact,currentTexts,hashes,hashText));
    reduced.comments = reduced.comments.map((comment) => {
      if (comment.status!=='open'||!comment.anchor.filePath.startsWith('manuscript/')||comment.anchor.snapshotHash===hashes[comment.anchor.filePath]) return comment;
      const relocated = relocateComment(comment, currentTexts.get(comment.anchor.filePath) ?? '', hashes[comment.anchor.filePath]);
      // The original offsets belong to the snapshot. The editor locates the
      // selected quote in its own (possibly unsaved) text when requested.
      return relocated.status===comment.status ? comment : {...comment,status:relocated.status, originalStatus:comment.status};
    });
    if (reduced.reviews.length) {
      const byId = new Map(reduced.agentTasks.map(run=>[run.id,run]));
      const positions=chapterPositions(activeFiles);
      const texts = new Map(currentTexts);
      for(const item of planningDocuments)texts.set(item.path,item.content);
      const references = [...new Set(reduced.reviews.flatMap((report) => report.sources.map((source) => source.filePath)))].filter((file) => !texts.has(file) && editableFile(this.activeManifest,file));
      for (const file of references) {
        try {
          const reference = await this.readFile(file);
          hashes[file]=reference.hash;
          texts.set(file,reference.content);
        } catch { delete hashes[file]; /* Unreadable references make a report stale. */ }
      }
      const guidance=guidanceForWork(this.activeManifest);
      const hasChoice=reduced.reviews.some(r=>r.coldResolutions?.some(a=>a.decision==='author-choice'));
      const context={tasks:byId,hashes,positions,texts,comments:hasChoice?new Map(reduced.comments.map(row=>[row.id,row])):undefined,reports:new Map(reduced.reviews.map(row=>[row.id,row])),goals:new Map(reduced.goals.map(row=>[row.id,row])),facts:new Map(reduced.facts.map(row=>[row.id,row])),guidanceFor:(paths:string[])=>guidance(chapterTargets(paths,journal.chapterKeys)).hash};
      const desk=projectReviewDesk(reduced.comments,reduced.reviews,context);
      reduced.reviews=desk.reviews;
      reduced.comments=desk.comments;
    } else {
      reduced.comments=projectComments(reduced.comments,[],hashes);
    }
    reduced.comments = projectExplanations(reduced.comments,reduced.agentTasks,reduced.reviews);
    const current = reduced.tasks.filter((item) => item.status === 'now');
    const activeWork = this.activeManifest.works.find((work) => work.id === this.activeManifest.activeWorkId) ?? this.activeManifest.works[0];
    const taskAppliesToWork = (task: CreativeTask) => !activeWork || !task.links.some((file) => file.startsWith('manuscript/')) || task.links.some((file) => file === activeWork.manuscriptRoot || file.startsWith(`${activeWork.manuscriptRoot}/`));
    const currentForWork = current.filter(taskAppliesToWork).sort(taskOrder);
    const next = [...currentForWork, ...reduced.tasks.filter((item) => item.status === 'next' && taskAppliesToWork(item))].sort(taskOrder).slice(0, 3);
    const importantComments = reduced.comments.filter(commentNeedsAction).sort((a,b)=>Number(b.status === 'accepted') - Number(a.status === 'accepted') || b.updatedAt.localeCompare(a.updatedAt)).slice(0,5);
    const activeTask = currentForWork[0];
    const manuscriptFiles = files.filter((file) => !file.unreadable && file.category === 'manuscript' && (!activeWork || file.path === activeWork.manuscriptRoot || file.path.startsWith(`${activeWork.manuscriptRoot}/`)));
    const taskFile = activeTask?.kind === 'writing'
      ? (activeTask.writePaths??activeTask.links).find((file) => !activeTask.readPaths?.includes(file)&&manuscriptFiles.some((item) => item.path === file)) || manuscriptFiles.find((file) => file.path === reduced.lastFile)?.path || manuscriptFiles[0]?.path
      : activeTask?.links.find((file) => files.some((item) => !item.unreadable && item.path === file));
    const lastChapter = activeFiles.find(file => !file.unreadable&&file.path === reduced.lastFile);
    const continueFile = taskFile || (lastChapter && (lastChapter.bodyCharacters || !drafted.length || reduced.focusSource === 'author') ? lastChapter.path : undefined)
      || drafted.at(-1)?.path || activeFiles.find(file=>!file.unreadable)?.path;
    const goal=primaryGoal(reduced.goals,continueFile);
    const taskFocusIsNewer = Boolean(activeTask && (reduced.taskOrder[activeTask.id] ?? -1) > (reduced.focusOrder ?? -1));
    const finishedReviewFocus = !activeTask && !reduced.agentTasks.some(task => task.role === 'writer' && task.state === 'completed' && !task.creativeTaskId && task.changedFiles.includes(continueFile!)) && reduced.focusSource === 'agent' && /^审查.+并推进下一章$/.test(reduced.focus || '');
    const card: ContinueCard = {
      ...writingLocation(journal.rows,manuscriptFiles),
      location: this.locationFrom(manuscriptFiles, continueFile),
      stage: !drafted.length && !planningAudit.attention.length && (!reduced.stage || ['灵感与创作意图', '全书路线与结局假设'].includes(reduced.stage)) ? '开篇和前三章' : reduced.stage || '灵感与创作意图',
      lastFile: continueFile,
      goal,
      focus: !activeTask && drafted.length && !reduced.focus && !next.length ? '接着上次的正文写' : activeTask
        ? (taskFocusIsNewer ? activeTask.title : reduced.focus || activeTask.title)
        : (finishedReviewFocus ? next[0]?.title || goal?.title || reduced.focus : reduced.focus || next[0]?.title || goal?.title) || '确定下一步创作重点',
      next,
      blockers: taskBlockers(reduced.tasks,reduced.agentTasks).filter(taskAppliesToWork).sort(taskOrder),
      importantComments
    };
    const agentFiles = new Set(reduced.agentTasks.flatMap((task) => task.changedFiles));
    const attributedGit = { ...git, files: git.files.map((file) => ({ ...file, origin: this.openedDirty.has(file.path) ? 'pre-existing' as const : agentFiles.has(file.path) ? 'agent' as const : reduced.fileOrigins[file.path] ?? file.origin })) };
    const targetCharacters = activeWork.targetCharacters ?? this.activeManifest.targetCharacters ?? 0;
    const version = hashText(JSON.stringify(activeFiles.map(file=>[file.path,file.hash])));
    const phase = currentPhase(activeWork,version,drafted.length);
    if (phase==='revision'||phase==='completed') card.stage = phase==='completed'?'完结与交稿':'修订与复盘';
    const planVersion=hashText(JSON.stringify([activeWork.id,activeWork.nextNote,activeWork.status,activeWork.completedVersion,targetCharacters]));
    const manuscriptStats = { version, planVersion, phase, totalCharacters, targetCharacters, chapterCount: activeFiles.length,
      draftedChapterCount: drafted.length, progress: targetCharacters>0 ? Math.min(1, totalCharacters / targetCharacters) : 0 };
    if (index!==this.textIndex || work!==this.activeManifest.activeWorkId) throw new Error('作品已切换。');
    return { root: this.activeRoot, localCopyId:this.copyKey,manifest: this.activeManifest, chapterKeys:journal.chapterKeys, files: allWorks ? files : files.filter(file => editableFile(this.activeManifest, file.path)), goals:reduced.goals, tasks:reduced.tasks, facts:reduced.facts,
      removedFacts:reduced.removedFacts.length ? reduced.removedFacts : undefined,
      comments:reduced.comments, archivedComments:archivedComments.length?archivedComments:undefined, reviews:reduced.reviews, agentTasks:reduced.agentTasks, proposals:reduced.proposals, ignoredNotes:reduced.ignoredNotes,
      dataWarnings, manuscriptStats, planningAudit, continueCard: card, git: attributedGit };
  }

  async files() { return this.textIndex.files(); }

  private async textSnapshot(allWorks: boolean) {
    const index = this.textIndex;
    const manifest = this.activeManifest;
    for (let attempt=0; ;attempt++) {
      try {
        return await index.snapshot(await this.files(),manifest,allWorks);
      } catch (error) {
        if (attempt >= 2 || !['ESTALE','ENOENT'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        // External editors often rename while the directory is being enumerated.
        await new Promise(resolve=>setTimeout(resolve,0));
      }
    }
  }

  async readFile(requested: string) {
    const root=this.activeRoot, index=this.textIndex, work=this.activeManifest.activeWorkId;
    const relative=requireEditableFile(this.activeManifest, requested);
    await this.verifyDirectory();
    const data=await fileInfo(await checkedPath(root, relative));
    if(index!==this.textIndex||work!==this.activeManifest.activeWorkId)throw new Error('作品已切换，请重新选择文件。');
    return { path: relative, ...data };
  }

  async previousMentions(input:PriorRequest) {
    const manifest=this.activeManifest;
    if(typeof input?.term!=='string'||!input.path?.startsWith('manuscript/'))throw new Error('请选择正文中的人名、物件或短语。');
    requireEditableFile(manifest,input.path);
    return this.searchSavedPages((files,read)=>precedingText(input,files,read));
  }

  async findDiscussionPages(input:DiscussionQuery) {
    return this.searchSavedPages((files,read)=>discussionMatches(input,files,read));
  }

  private async searchSavedPages<T>(search:(files:ProjectFile[],
    read:(file:ProjectFile)=>Promise<{content:string;hash:string}|undefined>)=>Promise<T>) {
    const index=this.textIndex, manifest=this.activeManifest;
    const assertCurrent=()=>{
      if(index!==this.textIndex||manifest.activeWorkId!==this.activeManifest.activeWorkId)
        throw new Error('作品已切换，请回到正文重新查找。');
    };
    const files=(await this.files()).filter(file=>editableFile(manifest,file.path));
    assertCurrent();
    const result=await search(files,async file=>{
      assertCurrent();
      try{return await this.indexedText(file);}
      catch(error){if(error instanceof UnreadableText)return;throw error;}
    });
    assertCurrent();
    return result;
  }

  async search(queryInput:string,buffer?:{path:string;content:string}) {
    const query = queryInput.trim();
    if (!query) return [];
    const results:ReturnType<typeof matchesInFile> = [];
    const index=this.textIndex, manifest=this.activeManifest;
    const unchanged=()=>{
      if(index!==this.textIndex||manifest.activeWorkId!==this.activeManifest.activeWorkId)
        throw new Error('作品已切换，请重新搜索。');
    };
    const rank=titleRanker(query);
    const files=(await this.files()).filter(file=>editableFile(manifest, file.path))
      .map(file=>{
        const subtitle=buffer?.path===file.path?chapterSubtitle(file.path,buffer.content):file.chapterSubtitle;
        return {file,order:rank(file.path,subtitle),subtitle};
      }).sort((a,b)=>a.order-b.order);
    for(const {file,order,subtitle} of files){
      unchanged();
      const doc=buffer?.path===file.path ? {content:buffer.content,chapterSubtitle:subtitle}
        : file.unreadable?undefined:await this.indexedText(file).catch(error=>{
            if(error instanceof UnreadableText)return;
            throw error;
          });
      if(!doc)continue;
      const name=doc.chapterSubtitle;
      results.push(...matchesInFile(file.path,doc.content,query,300-results.length,name&&!subtitle?rank(file.path,name):order,name));
      if (results.length>=300) break;
    }
    unchanged();
    return sortMatches(results);
  }

  async writeFile(requested: string, content: string, expectedHash?: string, createOnly = false) {
    const work=this.activeManifest.activeWorkId;
    const file=requireEditableFile(this.activeManifest,requested);
    requireEditableText(content);
    return this.mutate(() => {
      if(work!==this.activeManifest.activeWorkId)throw new Error('分部已切换，未执行旧操作。');
      return this.applyWriteFile(file, content, expectedHash, createOnly);
    });
  }

  async publishDelivery(taskId: string, edits: FileDelivery[], check: () => void, verifyReferences?:()=>Promise<void>) {
    await this.publishEdits(edits,check,verifyReferences,taskId);
  }

  async manuscriptRevision(relative:string) {
    if(!relative.startsWith('manuscript/'))throw new Error('只能核对正文章节。');
    return this.fileRevision(requireEditableFile(this.activeManifest,relative));
  }

  private async fileRevision(relative:string){
    return revisionOf(await lstat(await checkedPath(this.activeRoot,relative),{bigint:true}));
  }

  async publishReplacements(edits:AuthorReplacement[], check:()=>void, protect:()=>Promise<void>) {
    const journal=this.eventStore;
    const work=this.activeManifest.activeWorkId;
    const verify=async()=>{
      check();
      if(journal!==this.eventStore || work!==this.activeManifest.activeWorkId)throw new Error('已切换作品，请重新预览。');
      const keys=scopedJournal(await journal.view(),this.activeManifest).chapterKeys;
      for(const entry of edits){
        if((keys[entry.path]??entry.path)!==entry.chapterKey)throw new Error('原章已移动或重建。请重新预览。');
      }
    };
    if(!edits.length || edits.some(entry=>!entry.revision || !entry.path.startsWith('manuscript/') || hashText(entry.before)!==entry.hash) ||
        new Set(edits.map(entry=>entry.path)).size!==edits.length)throw new Error('请选择预览里的正文章节。');
    return this.publishEdits(edits,check,async()=>{
      await verify();
      await protect();
      await verify();
    },undefined,verify);
  }

  private async publishEdits(edits:(FileDelivery & { revision?:string })[], check:()=>void,
    prepare?:()=>Promise<void>, taskId?:string, verify?:()=>Promise<void>) {
    return this.mutate(async () => {
      check();
      const revisions = new Map<string,string>();
      for (const edit of edits) {
        requireEditableText(edit.after);
        if ((await this.readFile(edit.path)).hash !== edit.hash ||
            (edit.revision && await this.fileRevision(edit.path)!==edit.revision))
          throw new Error('执行期间原稿已变化，未覆盖新内容。请查看差异再试。');
      }
      // Author saves, the final version checks, and the whole publication
      // share one lock. Never start to publish if a backup failed.
      await prepare?.();
      const published: typeof edits = [];
      try {
        for (const edit of edits) {
          check();
          const result = await this.applyWriteFile(edit.path, edit.after, edit.hash, false, {
            taskId, check, revision:edit.revision, published:()=>published.push(edit)
          });
          if ('conflict' in result) throw new Error('原稿已变化，停止写入。');
          if(verify)revisions.set(edit.path,await this.fileRevision(edit.path));
        }
        if(verify){
          await verify();
          for(const [name,revision] of revisions) {
            if(await this.fileRevision(name)!==revision)throw new Error('替换期间又有修改，请核对章节。');
          }
          check();
        }
        return revisions;
      } catch (error) {
        // Only undo our own exact bytes. Never undo an intervening author edit.
        const retained: string[] = [];
        for (const edit of published.reverse()) {
          const restored = await this.applyWriteFile(edit.path, edit.before, hashText(edit.after), false, {
            taskId, revision:revisions.get(edit.path), check: () => {}
          }).catch(() => null);
          if (!restored || 'conflict' in restored) retained.push(edit.path);
        }
        if (retained.length) throw new RetainedChanges(retained);
        throw error;
      }
    });
  }

  private async applyWriteFile(requested: string, content: string, expectedHash?: string, createOnly = false, publication?: { taskId?: string; revision?:string; check(): void; published?():void }) {
    const relative = safeRelative(this.activeRoot, requested);
    if (!SUPPORTED_TEXT_EXTENSIONS.has(path.extname(relative).toLowerCase())) throw new Error('只支持 Markdown 和 TXT 正文/资料');
    const root = this.activeRoot;
    const target = await checkedPath(root, relative);
    const disk = async () => fileInfo(target).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { content: '', hash: 'missing', modifiedAt: now(), size: 0 };
    });
    const previous = await disk();
    const conflict = (current: typeof previous) => ({ path: relative, ...current, conflict: { diskContent: current.content, expectedHash: expectedHash ?? previous.hash, actualHash: current.hash } });
    if (createOnly && previous.hash !== 'missing') throw new Error('文件“' + relative + '”已经存在，未覆盖原内容');
    if (expectedHash && previous.hash !== expectedHash) return conflict(previous);
    const changed = new Error('原稿已变更');
    try {
      await atomicWrite(target, content, {
        exclusive: previous.hash === 'missing',
        beforePublish: async () => {
          if (root !== this.activeRoot) throw new Error('作品已切换，未写入。');
          await this.verifyDirectory(true);
          await checkedPath(root, relative);
          if ((await disk()).hash !== previous.hash) throw changed;
          if(publication?.revision && await this.fileRevision(relative)!==publication.revision)throw changed;
          publication?.check();
        }
      });
    } catch (error) {
      if (error !== changed && (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (createOnly) throw new Error('文件“' + relative + '”已经存在，未覆盖原内容');
      return conflict(await disk());
    }
    // Even if the following verification read fails, this path
    // has already been replaced. Rollback needs to account for it.
    publication?.published?.();
    this.textIndex.forget(relative);
    const saved = await disk();
    if (saved.hash !== hashText(content)) return conflict(saved);
    if (publication?.taskId) this.recordAgentEdits(publication.taskId, { [relative]: saved.hash });
    else this.recordAuthorEdit(relative, saved.hash);
    return { path: relative, ...saved };
  }

  async moveFile(from: string, to: string, expectedHash?: string) {
    return this.mutate(async () => {
      const hash=await moveDocument(this.activeRoot,this.activeManifest,from,to,expectedHash,
        async version => {await this.eventStore.append('file.moved',{from,to,hash:version},'author');});
      this.textIndex.forget(from);
      this.textIndex.forget(to);
      this.recordAuthorEdit(from, 'missing');
      this.recordAuthorEdit(to, hash);
      return { from, to };
    });
  }

  async changeSnapshot(work?:ProjectManifest) {
    const index=this.textIndex;
    for(let attempt=0;;attempt++){
      try {
        const hashes=await index.changeSnapshot(work);
        if(index!==this.textIndex)throw new Error('作品已切换。');
        return hashes;
      } catch(error) {
        if(attempt>=2||!['ESTALE','ENOENT'].includes((error as NodeJS.ErrnoException).code||''))throw error;
      }
    }
  }

  async hashFiles(requested: string[]) {
    const root=this.activeRoot, index=this.textIndex, work=this.activeManifest.activeWorkId;
    const files=[...new Set(requested)].map(item=>requireEditableFile(this.activeManifest,item));
    await this.verifyDirectory();
    const result: Record<string, string> = {};
    for (const item of files) {
      try { result[item] = hashText(await readFile(await checkedPath(root, item))); }
      catch (error) {
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
        result[item] = 'missing';
      }
    }
    if(index!==this.textIndex||work!==this.activeManifest.activeWorkId)throw new Error('作品已切换，请重新核对版本。');
    return result;
  }

  private locationFrom(files: ProjectFile[], lastFile?: string) {
    const target = lastFile || files.filter((item) => item.category === 'manuscript').at(-1)?.path;
    return target ? `${this.activeManifest.works.find((item) => item.id === this.activeManifest.activeWorkId)?.title || this.activeManifest.title} · ${path.basename(target, path.extname(target))}` : this.activeManifest.title;
  }

  private defaultGoal(idea = ''): Goal {
    return { id: uid('goal'), level: 'work', title: idea ? '最初的灵感' : '自由创作', description: idea, authority: 'agent-suggestion', status: 'active', updatedAt: now() };
  }

  private defaultTask(idea = '', firstChapter = 'manuscript/第一章.md'): CreativeTask {
    const timestamp = now();
    return {
      id: uid('task'), starter: true, title: '完成开书最小准备', description: '确认故事承诺、主角、核心冲突和第一章目标。', level: 'work', status: 'now', kind: 'writing', assignee: 'navigator', source: 'navigator', priority: 'high',
      whyNow: '可以随时开写，遇到犹豫再讨论。', known: idea ? ['初始灵感 · '+idea] : [], missingDecisions: ['谁正要做什么？', '什么会让眼下的选择变难？'],
      aiPreAnalysis: '想先动笔可以直接试写。需要帮助时，找方向给出一个建议，推演剧情可以比较几种走法。', authorDecision: '决定先写哪一个场面。', agentWork: '结合已有资料，提出一个能写下去的场面，说明人物为什么在此刻行动。', completionCriteria: ['找到可以试写的开场'], links: ['planning/滚动规划.md', firstChapter], dependencies: [], createdAt: timestamp, updatedAt: timestamp
    };
  }
}
