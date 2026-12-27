import {recentEdits,ruleFromExamples} from './edit-examples.js';
import {ManuscriptEdits} from './manuscript-edits.js';
import { UnsentArchive } from './unsent-archive.js';
import {trashSummary} from '../../src/shared/trash-summary.js';
import { acknowledgeChange } from './acknowledge.js';
import { reviewPins } from '../../src/shared/review-selection.js';
import { configuredTask,previewFor } from './agents/invocation.js';
import {readBackup,exportBackup} from './backup-library.js';
import { snapshotLocator } from './relocation.js';
import {Library,localLocation} from './library.js';
import { ProjectUpdates } from '../../src/shared/project-sync.js';
import { prepareSubmission, saveCopy } from './submission.js';
import { submissionText } from '../../src/shared/submission.js';
import { currentWorkTitle } from '../../src/shared/creative-actions.js';
import { decideStory } from './story.js';
import { DeliveryReviews } from './delivery-review.js';
import { ReviewBatch } from './review-batch.js';
import { validateAcceptance } from '../../src/shared/delivery-state.js';
import { isFullReading } from '../../src/shared/review-state.js';
import { ImportService } from './import.js';
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import type { FSWatcher } from 'chokidar';
import path from 'node:path';
import type { CreativeTask, FileWriteResult, ProjectState, ViewScope, WorkbenchApi } from '../../src/shared/types.js';
import { AgentHub } from './agents/hub.js';
import { ContextAssembler } from './context.js';
import { ProjectService } from './project.js';
import { RecoveryStore } from './recovery.js';
import { EventChanges } from './events.js';
import { recordFeedback,recordGoal,recordProposal,editAuthorTask } from './decisions.js';
import { SettingsStore } from './settings.js';
import { AuthorProfileStore } from './profile.js';
import { exists, now, uid, SerialQueue, hashText } from './utils.js';
import { watchProjectFiles } from './watch.js';
import { analyzeCanonImpact } from './canon-impact.js';
import { ProjectTrashStore } from './trash.js';
import { belongsToWork, editableFile, requireEditableFile, validateWritePaths } from '../../src/shared/work-scope.js';
import { mirroredDraft,type BufferedDraft } from './editor-mirror.js';
import { PendingChanges, withDeadline } from './shutdown.js';

type HandlerMap = {
  [K in keyof WorkbenchApi as WorkbenchApi[K] extends (...args: never[]) => Promise<unknown> ? K : never]?: WorkbenchApi[K]
};

// Every renderer call with a ViewScope ends with either the view or a
// view-bound request. A new scoped method or changed argument count must
// update this table at compile time.
type BookActions = {
  [K in keyof HandlerMap as Parameters<WorkbenchApi[K]> extends [...unknown[], ViewScope] ? K : never]:
    Parameters<WorkbenchApi[K]>['length']
};
export const bookActions: Readonly<Partial<Record<keyof WorkbenchApi,number>>> = Object.freeze({
  previewReplacement:2, lastReplacement:1, applyReplacement:2,
  readUnsent:1, saveUnsent:2, askUnsent:1,
  refreshProject:1, syncProject:2, readFile:2, searchProject:2, previousMentions:2, findDiscussionPages:2, repositoryInfo:1, revealProjectFolder:1, listTrash:1,
  addWork: 2, activateWork: 2, updateGitPolicy: 2, analyzeTrash: 2, trashProjectItem: 2,
  restoreTrash: 2, trashCurrentProject: 2, gitCommit: 2, stopAllAgents: 1, observerSession: 2,
  commentFeedback: 2, analyzeCanonImpact: 2, updateTask: 2, updateGoal: 2, decideProposal: 2,
  getEditExamples:1, saveEditPreference:2, getAuthorProfile: 1, upsertStyleRule: 2, deleteStyleRule: 3, exportAuthorProfile: 1, importAuthorProfile: 1,
  runVersions:3, gitFileVersions:2, listRecovery: 2, readBackup: 2, exportBackup: 2, restoreRecovery: 2, writeFile: 1, moveFile: 1, updateWritingPlan: 1, previewSubmission: 1,
  exportSubmission: 1, createRecovery: 1, decideStory: 1, runAgent: 1, reviewBatch: 1, runObserver: 1,
  sendAgentMessage: 3, createContextPack: 1, acceptDelivery: 1, acknowledgeChange: 1, updateBufferState: 1,
} satisfies BookActions);

export class WorkbenchController {
  private readonly updates=new ProjectUpdates(uid('sync'));
  private readonly importer = new ImportService();
  readonly project = new ProjectService(uid('session'));
  readonly settings: SettingsStore;
  readonly recovery: RecoveryStore;
  readonly hub: AgentHub;
  readonly batch:ReviewBatch;
  readonly context: ContextAssembler;
  readonly profile: AuthorProfileStore;
  readonly trash: ProjectTrashStore;
  private watcher?: FSWatcher;
  private watcherRevision = 0;
  private closing = false;
  private switching = false;
  private workEpoch = 0;
  private readonly pendingChanges = new PendingChanges();
  private readonly authorDecisions = new SerialQueue();
  private readonly deliveries:DeliveryReviews;
  private readonly buffers = new Map<string, BufferedDraft>();
  private activeBufferPath = '';
  private observer = { active: false, count: 0, budget: 40, startedAt: undefined as string | undefined };
  private readonly library:Library;
  private readonly unsent:UnsentArchive;
  private readonly replacements:ManuscriptEdits;
  private publishing?:Promise<void>;

  private checkManuscript() {
    if(this.switching || this.batch.running || this.hub.hasActiveTasks || this.deliveries.pending)
      throw new Error('请等写作和审阅结束，再进行跨章替换或撤销。');
    if([...this.buffers.values()].some(buffer=>buffer.dirty))
      throw new Error('编辑器还有未保存的文字，请先保存或处理冲突。');
  }

  constructor(appData: string,private readonly isolatedBuild=false) {
    this.unsent=new UnsentArchive(appData);
    this.settings = new SettingsStore(appData);
    this.recovery = new RecoveryStore(appData, () => this.settings.get());
    this.replacements = new ManuscriptEdits(this.project,this.recovery,()=>this.checkManuscript());
    this.profile = new AuthorProfileStore(appData,this.project);
    this.trash = new ProjectTrashStore(appData, this.project);
    this.hub = new AgentHub(appData, this.project,undefined,this.authorDecisions);
    this.context = new ContextAssembler(this.project);
    this.batch = new ReviewBatch(this.project,this.hub,this.settings,()=>this.send('workbench:project-change'),name=>!!this.buffers.get(name)?.dirty);
    this.hub.draftFor = (file) => {
      const buffer = this.buffers.get(file);
      return buffer?.dirty ? buffer.content : undefined;
    };
    this.hub.beforePublish = paths => {
      if (this.closing || this.switching || paths.some(file => this.buffers.get(file)?.dirty)) throw new Error('编辑器有更新的内容，未覆盖作者的修改。');
    };
    this.hub.validateStart=input=>{
      this.checkScope(input);
      if(this.closing||this.switching) throw new Error('作品正在切换，未发起任务。');
    };
    this.hub.preserveCandidate = async edit => {
      await this.recovery.create(this.project.activeManifest.projectId, edit.path, edit.after, 'revision-candidate',false,this.project.localCopyId);
    };
    this.hub.preservePart = async edit => {
      await this.recovery.create(this.project.activeManifest.projectId, edit.path, edit.after, 'writer-opening',false,this.project.localCopyId);
    };
    this.hub.afterPublish = async edits => {
      for (const edit of edits) {
        await this.recovery.create(this.project.activeManifest.projectId, edit.path, edit.after, 'after-writer',false,this.project.localCopyId);
      }
    };
    this.deliveries=new DeliveryReviews(this.project,this.hub,this.settings,
      file=>!!this.buffers.get(file)?.dirty,()=>this.send('workbench:project-change'));
    this.hub.onWriterCompleted = (record) => {if(!this.closing&&!this.switching)this.deliveries.enqueue(record);};
    this.library=new Library(path.join(appData,'runtime.json'));
    this.hub.subscribe((event) => {
      this.send('workbench:agent-event', event);
      if (event.type === 'state' || event.type === 'error') this.send('workbench:project-change');
    });
  }

  private send(channel: string, payload?: unknown) {
    if (this.closing) return;
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
  }

  private async loadWork(load:()=>Promise<import('../../src/shared/types.js').ProjectState>,reconcile=false){
    if(this.hub.hasActiveTasks) throw new Error('请先结束写作和审阅，再切换作品。');
    const previousRevision=this.watcherRevision;
    return this.project.switchRoot(async()=>{
      try {
        const original=await load();
        if(reconcile)await this.hub.reconcileInterrupted();
        const state=reconcile?await this.project.state():original;
        await this.watch();
        this.buffers.clear();
        this.activeBufferPath='';
        this.importer.clear();
        // Recent locations are optional. Failure to save a shortcut must not hide a successful switch.
        try{await this.library.remember(state.root,state.manifest.title);}
        catch{state.dataWarnings.push('最近作品列表没有更新。请记住当前作品的位置。');}
        return state;
      } catch(error) {
        if(!this.closing)this.watcherRevision=previousRevision;
        throw error;
      }
    });
  }

  private async watch() {
    const revision = ++this.watcherRevision;
    const root = this.project.activeRoot;
    const next = await watchProjectFiles(root, {
      canRead:(file)=>revision===this.watcherRevision&&this.project.isActive&&this.project.activeRoot===root&&
        !this.switching&&editableFile(this.project.activeManifest,file),
      onFile: async (change,isCurrent) => {
        // Never send a half-published or rolled-back chapter. The final
        // project notification also reconciles the active editor.
        const live=()=>!this.publishing && isCurrent() && revision===this.watcherRevision && this.project.isActive && this.project.activeRoot===root && !this.switching;
        if(!live())return;
        try{
          await this.project.verifyDirectory();
          if(!live())return;
          const {projectId,activeWorkId:workId}=this.project.activeManifest;
          if(editableFile(this.project.activeManifest,change.path))
            this.send('workbench:external-file-change', { ...change, projectRoot: root, projectId, workId, localCopyId:this.project.localCopyId });
        }catch{
          if(live())this.send('workbench:project-change');
          return;
        }
        // The buffer event keeps an open editor safe, while the project event
        // refreshes the file tree, counts and Git state for newly added,
        // removed or renamed files created by an external Agent.
        this.send('workbench:project-change');
      },
      onProject: () => { if (revision === this.watcherRevision && !this.switching && !this.publishing) this.send('workbench:project-change'); }
    });
    if (revision !== this.watcherRevision || root !== this.project.activeRoot) {
      await next.close();
      return;
    }
    const previous = this.watcher;
    this.watcher = next;
    // A large previous project can take a noticeable amount of time to release
    // all file-system handles. The new project is already being watched, so do
    // not make repository navigation wait for that cleanup.
    if (previous) void previous.close().catch((error) => console.warn('Previous project watcher could not close cleanly:', error));
  }

  private checkScope(input: { projectRoot?: string; workId?: string }) {
    if ((input.projectRoot && input.projectRoot !== this.project.activeRoot) ||
        (input.workId && input.workId !== this.project.activeManifest.activeWorkId))
      throw new Error('作品已切换，未处理旧作品的请求。');
  }

  private checkRequest(input: { projectRoot?: string; workId?: string }) {
    if (!input?.projectRoot || input.projectRoot !== this.project.activeRoot ||
        input.workId !== this.project.activeManifest.activeWorkId)
      throw new Error('请重新确认正在使用的作品和分部，未发起任务。');
  }

  /** The renderer supplies a snapshot, but it cannot promote a stale one to the current text.
   * Re-read the disk even when the editor last reported a clean buffer (watchers can lag). */
  private async checkDraft(file: string, content: string, hash?: string) {
    const disk = this.buffers.get(file)?.dirty ? undefined : await this.project.readFile(file);
    const buffer = this.buffers.get(file);
    const live = buffer?.dirty ? buffer.content : disk?.content;
    if (live === undefined || content !== live || (hash !== undefined && hashText(content) !== hash))
      throw new Error('稿件有变化，请在当前版本重新准备材料或发起检查。');
  }

  private checkDocument(input: { projectRoot?: string; workId?: string; path: string }) {
    this.checkScope(input);
    const manifest = this.project.activeManifest;
    if (!input.projectRoot || (manifest.kind === 'series' && input.workId !== manifest.activeWorkId))
      throw new Error('请重新打开当前作品，确认正在编辑的分部。');
    requireEditableFile(manifest, input.path);
  }

  private async confirmOpen(root: string) {
    if (await exists(path.join(root, '.novel', 'manifest.json')) && await exists(path.join(root, '.git'))) return;
    const result = await dialog.showMessageBox({
      type: 'question', title: '将此目录作为作品打开？', message: '首次使用会在所选目录中建立本地作品记录。',
      detail: root + '\n将按需创建 .novel、正文和资料目录，并在没有 Git 记录时初始化本地版本管理。不会提交或上传文件。',
      buttons: ['取消', '在此建立作品记录'], defaultId: 0, cancelId: 0
    });
    if (result.response !== 1) throw new Error('已取消打开，原目录未改动。');
  }

  async chooseUnsent(exiting: boolean){
    const {response}=await dialog.showMessageBox({
      title:'未发送的文字',type:'question',
      message:exiting?'退出前，保留未发送的创作意图和补充吗？':'离开前，保留未发送的创作意图和补充吗？',
      detail:'开启后，这部作品最近 24 份输入（含从讨论页带来的文字）会暂存在这台电脑的叙舟数据目录，使用本地文件（未加密）。发送或丢弃后清除。不会自动交给助手，不保存选段、授权和联网提问。可在写作助手中关闭。',
      buttons:['开启本机暂存','返回作品',exiting?'不保留并退出':'不保留并离开'],
      defaultId:1,cancelId:1,noLink:true,
    });
    return response===0?'keep' as const:response===2?'discard' as const:'cancel' as const;
  }

  register() {
    const handlers: HandlerMap = {
      readUnsent: scope=>this.unsent.open({...scope,localCopyId:this.project.localCopyId}),
      saveUnsent: (input,scope)=>this.unsent.save({...scope,localCopyId:this.project.localCopyId},input),
      askUnsent: ()=>this.chooseUnsent(false),
      inspectImport: async mode => {
        if (mode && typeof mode==='object') {
          const root=localLocation(mode.location);
          return mode.fromOpen?this.importer.inspectLooseDirectory(root):this.importer.inspect([root]);
        }
        const selection=await dialog.showOpenDialog(mode==='folder' ?
          {title:'选择已有稿件目录',properties:['openDirectory']} :
          {title:'选择一个或多个章节文件',properties:['openFile','multiSelections'],filters:[{name:'中文稿件',extensions:['txt','md','markdown']}]});
        if (selection.canceled || !selection.filePaths.length) return null;
        return this.importer.inspect(selection.filePaths);
      },
      suggestLocation: async title => {
        const folder = title.trim().replace(/[\\/:*?"<>|\0-\x1F]/g,'_').replace(/^\.+/,'').slice(0,75) || '未命名作品';
        return path.join(app.getPath('documents'),'叙舟',folder);
      },
      chooseProject: async () => (await dialog.showOpenDialog({ title: '选择作品目录', properties: ['openDirectory', 'createDirectory'] })).filePaths[0] ?? null,
      createProject: async input=>{
        const normalized={...input,root:localLocation(input.root)};
        const files=await this.importer.prepare(normalized);
        return this.loadWork(()=>this.project.create(normalized,files));
      },
      openProject: async requested=>{
        const root=localLocation(requested);
        if(!await exists(root))throw new Error('找不到这个作品目录。请确认它没有移动，或重新选择。');
        await this.confirmOpen(root);
        return this.loadWork(()=>this.project.open(root),true);
      },
      addWork: (title) => this.project.addWork(title),
      activateWork: (workId) => this.project.activateWork(workId),
      syncProject: async base => this.updates.next({...await this.hub.workspaceState(), reviewProgress:this.batch.status},base),
      refreshProject: async () => ({...await this.hub.workspaceState(), reviewProgress:this.batch.status}),
      readFile: (filePath) => this.project.readFile(requireEditableFile(this.project.activeManifest, filePath)),
      previousMentions:input=>this.project.previousMentions(input),
      findDiscussionPages:input=>this.project.findDiscussionPages(input),
      previewReplacement: input=>this.replacements.preview(input),
      lastReplacement: ()=>this.replacements.last(),
      applyReplacement: input=>this.replacements.execute(input),
      searchProject: query => {
        const buffer=this.buffers.get(this.activeBufferPath);
        return this.project.search(query,buffer?.dirty && buffer.content!==undefined?{path:this.activeBufferPath,content:buffer.content}:undefined);
      },
      writeFile: async (input) => {
        this.checkDocument(input);
        if (!input.createOnly && !input.expectedHash) throw new Error('保存缺少原稿版本，请重新打开文件。');
        if (path.isAbsolute(input.path) || input.path.split(/[\\/]/).some(part => ['..', '.', ''].includes(part))) throw new Error('文件路径无效。');
        const previous = this.buffers.get(input.path);
        const result = await this.project.writeFile(input.path, input.content, input.expectedHash, input.createOnly) as FileWriteResult;
        if (!result.conflict) {
          // A newer editor IPC may have arrived while the old version was being written.
          if (this.buffers.get(input.path) === previous && (!previous?.dirty || previous.content === input.content))
            this.buffers.delete(input.path);
          try {
            await this.project.eventStore.append('file.changed', { path: input.path, origin: 'author', reason: input.reason || 'workbench-write', previousHash: input.expectedHash, hash: result.hash }, 'author');
          } catch {
            // The verified disk write already succeeded. Returning a failed save
            // would retry against the old hash and manufacture a conflict.
            result.warning='文件已经保存，但本次修改记录未写入。请检查作品目录的可用空间和写入权限。';
          }
          this.send('workbench:project-change');
        }
        return result;
      },
      moveFile: async (input) => {
        this.checkDocument({ ...input, path: input.from });
        requireEditableFile(this.project.activeManifest, input.to);
        if (this.hub.hasActiveTasks || this.batch.running) throw new Error('请先等写作和审阅结束，再移动文件。');
        const buffer = this.buffers.get(input.from);
        if (buffer?.dirty) throw new Error(`“${input.from}”还有未保存内容，请先保存再移动文件。`);
        if(!input.expectedHash)throw new Error('请先刷新稿件，再移动文件。');
        const before=await this.project.readFile(input.from);
        if(before.hash!==input.expectedHash)throw new Error('文件已经改变，请刷新后再移动。');
        await this.recovery.create(this.project.activeManifest.projectId,input.from,before.content,'before-move',false,this.project.localCopyId);
        const moved = await this.project.moveFile(input.from, input.to,input.expectedHash);
        if (buffer) { this.buffers.delete(input.from); this.buffers.set(moved.to, buffer); }
        if(this.activeBufferPath===moved.from)this.activeBufferPath=moved.to;
        this.hub.resetRecords();
        this.send('workbench:project-change');
        return this.project.state();
      },
      repositoryInfo: () => this.project.gitService.info(),
      updateWritingPlan: async input => {
        this.checkScope(input);
        if('status' in input && input.status==='completed' && (this.hub.hasActiveTasks || [...this.buffers.values()].some(buffer=>buffer.dirty)))
          throw new Error('请先保存正文并等待助手结束，再标记完结。');
        const state=await this.project.updateWritingPlan(input);
        this.send('workbench:project-change');
        return state;
      },
      updateGitPolicy: async (policy) => { const state = await this.project.updateGitPolicy(policy); this.send('workbench:project-change'); return state; },
      revealProjectFolder: async () => { const error = await shell.openPath(this.project.activeRoot); if (error) throw new Error(error); },
      copyText: async (text) => { clipboard.writeText(text); },
      previewSubmission: input => prepareSubmission(this.project, input, file => !!this.buffers.get(file)?.dirty),
      exportSubmission: async input => {
        this.checkScope(input);
        if (!input.token || !['copy','file'].includes(input.target)) throw new Error('请先预览交稿内容。');
        let destination: string | undefined;
        if (input.target === 'file') {
          if(input.destination) destination=localLocation(input.destination);
          else {
          const title = currentWorkTitle(this.project.activeManifest).replace(/[\\/:*?"<>|\x00-\x1f]/g,' ').trim().slice(0,72);
          const result = await dialog.showSaveDialog({ title:'保存正文副本', defaultPath:(title || '正文') + ' 交稿.txt',
            filters:[{name:'纯文本', extensions:['txt']}] });
          if (result.canceled || !result.filePath) return null;
          destination = result.filePath;
          }
        }
        const preview = await prepareSubmission(this.project, input, file => !!this.buffers.get(file)?.dirty);
        if (!preview.chapters.some(chapter => chapter.text)) throw new Error('所选章节还没有正文。');
        if (destination) {
          await saveCopy(destination, this.project.activeRoot, preview);
          return '已在本机保存 ' + destination;
        }
        clipboard.writeText(submissionText(preview));
        return '已复制所选正文';
      },
      analyzeTrash: (input) => this.trash.analyze(input.kind, input.path),
      trashProjectItem: async (input) => {
        if (this.hub.hasActiveTasks) throw new Error('请先停止正在运行的 Agent，再删除或移走作品内容');
        for (const [filePath, buffer] of this.buffers) if (buffer.dirty && (filePath === input.path || filePath.startsWith(`${input.path.replace(/\/$/, '')}/`))) throw new Error('待删除范围还有未保存内容，请先保存或恢复后再删除');
        if (!input.token) throw new Error('请先预览移除范围。');
        const result = await this.trash.trash(input.kind, input.path, input.confirmation,input.token);
        for (const filePath of [...this.buffers.keys()]) if (filePath === input.path || filePath.startsWith(`${input.path.replace(/\/$/, '')}/`)) this.buffers.delete(filePath);
        this.send('workbench:project-change');
        return {state:result.state,entry:trashSummary(result.entry)};
      },
      listTrash: () => this.trash.list(),
      restoreTrash: async (id) => { const state = await this.trash.restore(id); this.send('workbench:project-change'); return state; },
      trashCurrentProject: async (input) => {
        if (this.hub.hasActiveTasks) throw new Error('请先停止正在运行的 Agent，再删除整个仓库');
        if ([...this.buffers.values()].some((buffer) => buffer.dirty)) throw new Error('仍有未保存正文，请先保存或恢复后再删除整个仓库');
        const title = this.project.activeManifest.title;
        if (input.confirmation.trim() !== title) throw new Error(`请输入“${title}”确认把整个仓库移到系统废纸篓`);
        const root = this.project.activeRoot;
        ++this.watcherRevision;
        try{
          await this.watcher?.close();
          this.watcher=undefined;
          await this.project.verifyDirectory(true);
          await shell.trashItem(root);
        }catch(error){
          if(!this.closing)await this.project.verifyDirectory().then(()=>this.watch()).catch(()=>{});
          throw error;
        }
        // Move exactly the selected root. Keep recovery and removed items
        // usable if this directory is put back from the system trash.
        this.project.deactivate();
        await this.library.forget(root).catch(()=>{});
        this.buffers.clear();
      },
      createRecovery: async (input) => { this.checkDocument(input); await this.recovery.create(this.project.activeManifest.projectId, input.path, input.content, input.reason, input.sessionEnd,this.project.localCopyId); },
      listRecovery: async (query) => {
        const manifest = this.project.activeManifest;
        const drafts = typeof query==='object' && query?.kind==='drafts';
        const filePath = query===undefined || drafts ? undefined : requireEditableFile(manifest,query as string);
        const entries=await this.recovery.list(manifest.projectId,undefined,this.project.localCopyId,drafts);
        if(!entries.length)return [];
        const locate=snapshotLocator(await this.project.eventStore.view(),manifest);
        return entries
          .map(entry=>({...entry,...locate(entry)}))
          .filter(entry => (!filePath||entry.path===filePath)&&(!entry.detached||(!filePath&&!drafts))&&editableFile(manifest, entry.path));
      },
      readBackup: ref=>readBackup(this.project,this.recovery,ref),
      exportBackup: ref=>exportBackup(this.project,this.recovery,ref),
      restoreRecovery: async (ref) => {
        if(ref?.detached)throw new Error('原稿已移入回收站。请先恢复原稿，或从本机备份另存副本。');
        const content=await readBackup(this.project,this.recovery,ref);
        const disk=await this.project.readFile(ref.path);
        return {...disk, content};
      },
      decideStory:(input)=>this.authorDecisions.run(async()=>{
        this.checkScope(input);
        await decideStory(this.project,input,file=>{if(this.buffers.get(file)?.dirty)throw new Error('请先保存涉及的章节和资料。');});
        this.send('workbench:project-change');
      }),
      runVersions: async (id, file) => {
        const record = await this.hub.record(id);
        const hash = record?.deliveryHashes?.[file] || record?.verifiedTextFiles?.find(item => item.path === file)?.hash;
        const before = record?.startHashes[file];
        if (!record || !record.changedFiles.includes(file) || !hash || !before || !editableFile(this.project.activeManifest, file))
          throw new Error('本次交付没有可核对的改前或改后版本。');
        const current = await this.project.readFile(file).catch(() => null);
        const read=await this.recovery.comparisonReader(this.project);
        const oldContent = before === 'missing' ? '' : await read(file,before);
        const newContent = current?.hash === hash ? current.content : await read(file,hash);
        return { path: file, oldContent, newContent, oldExists: before !== 'missing', newExists: true, binary: false, current: current?.hash === hash, token: hash };
      },
      gitFileVersions: (filePath) => this.project.gitService.versions(filePath),
      gitCommit: (input) => {
        if ((this.project.activeManifest.gitPolicy ?? 'author-checkpoints') === 'local-only') throw new Error('当前作品设置为“仅本地、不提交”。如需建立检查点，请先在项目设置中修改 Git 提交策略。');
        if (!input.previews) throw new Error('请先预览要保留的版本。');
        if (this.hub.hasActiveTasks || input.paths.some(file => this.buffers.get(file)?.dirty)) throw new Error('请先保存选中稿件并等当前任务结束，再保留版本。');
        return this.project.gitService.commit(input.message, input.paths, input.explicitAuthorization, input.previews);
      },
      listAgents: () => this.hub.list(),
      runAgent: input=>this.hub.launches.run(input.requestId,async launch=>{
        if (this.batch.running) throw new Error('请暂停分组审阅，再发起其他任务。');
        this.checkRequest(input);
        if (input.role === 'observer') throw new Error('请从正文或审改区提交带有版本的审阅。');
        const writes = validateWritePaths(this.project.activeManifest, input.role === 'researcher' && !input.writePaths?.length ? 'editor' : input.role, input.writePaths ?? []);
        if (['writer', 'researcher'].includes(input.role) && JSON.stringify(input.scope) !== JSON.stringify(writes)) throw new Error('授权范围发生变化，请重新确认。');
        if (writes.length) {
          await this.assertNoDirtyBuffers(writes);
          if (writes.some(file => !input.contextPack?.items.some(item => item.source === file && item.hash && item.included))) throw new Error('请先准备当前选中章节的材料。');
          await this.preserveWriterBaseline(writes);
        }
        const settings = await this.settings.get();
        return this.hub.runTask(configuredTask({...input,trackIntent:true},settings,writes.length),launch);
      }),
      reviewBatch: async input => {
        if('action' in input){
          if(typeof input.batchId!=='string'||!input.batchId||!Number.isSafeInteger(input.done))
            throw new Error('请先确认正在审阅的分组。');
          if(input.action==='boundary')return this.batch.setBoundary(input.batchId,input.done,input.enabled);
          if(input.action!=='pause')throw new Error('请选择正在审阅的分组。');
          return this.batch.pause(input.batchId,input.done);
        }
        if(this.deliveries.pending)throw new Error('正在准备交稿后的检查，请等本轮结束再发起分组审阅。');
        return this.batch.start(input);
      },
      runObserver: input=>this.hub.launches.run(input.requestId,async launch=>{
        this.checkRequest(input);
        if (this.batch.running) throw new Error('请先暂停分组审阅。');
        if (!belongsToWork(this.project.activeManifest, input.snapshot.filePath) || !input.snapshot.filePath.startsWith('manuscript/')) throw new Error('文学审阅只接受正文文件；规划和设定请使用相应的 Agent。');
        requireEditableFile(this.project.activeManifest, input.snapshot.filePath);
        if (!['automatic','manual','selection','review','explain'].includes(input.mode) || !input.snapshot.hash)
          throw new Error('请选择稿件和检查方式。');
        await this.checkDraft(input.snapshot.filePath, input.snapshot.content, input.snapshot.hash);
        const {expectedHashes,referenceHashes}=reviewPins(input);
        const group=[...Object.keys(expectedHashes??{}),...Object.keys(referenceHashes??{})];
        if(group.some(file=>this.buffers.get(file)?.dirty))
          throw new Error('组内还有未保存的章节，请保存后再连读。');
        const settings = await this.settings.get();
        const session=this.observer;
        if (input.mode === 'automatic') {
          if (!session.active) throw new Error('Observer 会话未开启');
          const state = await this.project.state();
          const existing = [...(state.reviews ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).find((report) => report.protocolVersion === 4 && !report.stale && state.agentTasks.some((record) => record.id === report.taskId && record.role === 'observer') && report.sources.some((source) => !source.referenceOnly && source.filePath === input.snapshot.filePath && source.hash === input.snapshot.hash));
          const task = existing && state.agentTasks.find((record) => record.id === existing.taskId);
          // A cancelled or incomplete attempt suppresses automatic billing too, but has no conclusion to reuse.
          if (task) return {...task,reused:task.state==='completed' && isFullReading(existing) && !existing?.changedMaterials?.length};
          if(settings.observer.inline!=='model'||settings.observer.mode==='manual'||input.adapterId!==settings.observer.adapter||
             !session.active||session!==this.observer)throw new Error('本次会话未开启该助手的自动片段检查。');
          if (this.observer.count >= this.observer.budget) throw new Error('Observer 自动分析已达到本会话软预算，请确认继续或切换手动模式');
          this.observer.count += 1;
        }
        try {
          const result=await this.hub.runObserver({ ...input, coverage:undefined, expectedHashes, referenceHashes, batchId:undefined, batchPlan:undefined, force:input.mode==='manual' && input.force, sourceWriterTaskId:['automatic','selection','explain'].includes(input.mode)?undefined:input.sourceWriterTaskId, model: input.model || (input.adapterId === 'codex' ? settings.agents.codexReviewModel || undefined : undefined), reasoningEffort: input.reasoningEffort || settings.agents.reviewReasoning },launch);
          if(input.mode==='automatic'&&result.reused)session.count--;
          return result;
        }catch(error){
          if(input.mode==='automatic')session.count--;
          throw error;
        }
      }),
      cancelAgent: (id) => this.hub.cancel(id),
      stopAllAgents: async () => {
        this.deliveries.invalidate();
        if (this.batch.running) await this.batch.pause();
        await this.hub.cancelAll();
      },
      sendAgentMessage: (id, message, scope)=>this.hub.launches.run(undefined,async launch=>{
        this.checkRequest(scope);
        const record = await this.hub.record(id);
        if (!record) throw new Error('此任务不属于当前作品。');
        const writes = record.writePaths || [];
        if (writes.length) {
          if (writes.length !== 1 || writes[0] !== this.activeBufferPath) throw new Error('当前文件与本次修改目标不一致，请重新选择目标。');
          await this.assertNoDirtyBuffers(writes);
          await this.preserveWriterBaseline(writes);
        }
        const settings = await this.settings.get();
        await this.hub.sendMessage(id, message, record.adapterId === 'codex' ? {
          model: (record.role === 'writer' ? settings.agents.codexWriterModel : settings.agents.codexReviewModel) || undefined,
          reasoningEffort: record.role === 'writer' ? settings.agents.writerReasoning : settings.agents.reviewReasoning
        } : undefined,launch);
      }),
      createContextPack: async (input) => {
        this.checkRequest(input);
        if(input.projectId && this.project.activeManifest.projectId!==input.projectId)
          throw new Error('作品已切换，请重新选择材料。');
        if (input.filePath && input.content !== undefined) {
          requireEditableFile(this.project.activeManifest, input.filePath);
          await this.checkDraft(input.filePath, input.content);
        }
        const pack=await this.context.build(input,input.preferences);
        if(input.intent&&input.role&&input.role!=='observer'){
          const parent=input.intent.parentRunId?await this.hub.record(input.intent.parentRunId):undefined;
          if(input.intent.parentRunId&&(!parent||parent.workId!==pack.workId||parent.role!==input.role||parent.allowNetwork||parent.retiredScope))
            throw new Error('上一轮已失效，请重新选择任务。');
          const origin = input.intent.chapterReplyId && input.intent.chapterReplyId!==parent?.id
            ? await this.hub.record(input.intent.chapterReplyId) : undefined;
          const settings=await this.settings.get();
          this.checkRequest(input);
          pack.plan=previewFor(pack,input.intent,settings,parent,origin);
        }
        return pack;
      },
      observerSession: async (action) => {
        const settings = await this.settings.get();
        if (action === 'start') this.observer = { active: true, count: 0, budget: settings.observer.sessionSoftBudget, startedAt: now() };
        if (action === 'stop') this.observer.active = false;
        return { ...this.observer };
      },
      commentFeedback: (input) => this.authorDecisions.run(() => this.decide((changes,state)=>recordFeedback(changes,input,state.comments.find(item=>item.id===input.commentId)))),
      acknowledgeChange: input=>this.authorDecisions.run(async()=>{
        await acknowledgeChange(this.project,input,file=>!!this.buffers.get(file)?.dirty);
        this.hub.invalidateRecord(input.runId);
        this.send('workbench:project-change');
      }),
      acceptDelivery: (input) => this.authorDecisions.run(async () => {
        const state = await this.project.state();
        const current = validateAcceptance(state,input);
        const run = state.agentTasks.find(item => item.id === input.runId)!;
        const hashes = await this.project.hashFiles(run.changedFiles);
        if (run.changedFiles.some(name=>hashes[name] !== input.hashes[name] || this.buffers.get(name)?.dirty) ||
            state.agentTasks.some(item=>item.state === 'running' && item.writePaths?.some(name=>run.changedFiles.includes(name))))
          throw new Error('稿件还在修改，请保存并顺读最新版本。');
        const timestamp = now();
        const accepted:CreativeTask = {...current, status:'completed', authorAcceptedAt:timestamp, authorAcceptedHashes:hashes,
          authorReviewedReports:input.reportIds, authorDecision:input.authorOnly ? '作者自行审稿并确认本版' : '作者顺读后确认本版',
          cancellationReason:undefined,updatedAt:timestamp};
        await this.project.eventStore.append('task.upsert',accepted,'author');
        this.send('workbench:project-change');
        return accepted;
      }),
      analyzeCanonImpact: (input) => analyzeCanonImpact(this.project, input),
      updateTask: (input) => this.authorDecisions.run(() => this.decide((changes,state)=>editAuthorTask(changes,state,input))),
      updateGoal: (input) => this.authorDecisions.run(()=>this.decide((changes,state)=>recordGoal(changes,state,input))),
      decideProposal: (input) => this.authorDecisions.run(()=>this.decide((changes,state)=>recordProposal(changes,state,input))),
      getEditExamples: () => recentEdits(this.project,this.recovery,file=>!!this.buffers.get(file)?.dirty),
      saveEditPreference: input=>this.authorDecisions.run(async()=>{
        const rows=await recentEdits(this.project,this.recovery,file=>!!this.buffers.get(file)?.dirty);
        const rule=ruleFromExamples(rows,input);
        const selected=rows.filter(r=>input.ids.includes(r.id));
        const profile=await this.profile.upsert(rule,async()=>{
          const versions=await this.project.hashFiles(selected.map(r=>r.filePath));
          if(selected.some(r=>this.buffers.get(r.filePath)?.dirty||versions[r.filePath]!==r.currentHash))
            throw new Error('所依据的稿件已变化，请重新查看改稿。');
        });
        this.send('workbench:project-change');
        return profile;
      }),
      getAuthorProfile: () => this.profile.get(),
      upsertStyleRule: async (input) => { const profile = await this.profile.upsert(input); this.send('workbench:project-change'); return profile; },
      deleteStyleRule: async (id,updatedAt) => { const profile = await this.profile.remove(id,updatedAt); this.send('workbench:project-change'); return profile; },
      exportAuthorProfile: async ({selection}) => {
        const scope={projectRoot:this.project.activeRoot,workId:this.project.activeManifest.activeWorkId};
        const result = await dialog.showSaveDialog({ title: '另存偏好副本', defaultPath: '写作偏好.json', filters: [{ name: '作者档案', extensions: ['json'] }] });
        if (result.canceled || !result.filePath) return null;
        this.checkScope(scope);
        await this.profile.exportFile(result.filePath,selection);
        return result.filePath;
      },
      importAuthorProfile: async () => {
        const scope={projectRoot:this.project.activeRoot,workId:this.project.activeManifest.activeWorkId};
        const result = await dialog.showOpenDialog({ title: '导入作者档案', properties: ['openFile'], filters: [{ name: '作者档案', extensions: ['json'] }] });
        const file = result.filePaths[0];
        if (result.canceled || !file) return null;
        this.checkScope(scope);
        const profile = await this.profile.importFile(file);
        this.send('workbench:project-change');
        return profile;
      },
      getSettings: () => this.settings.get(),
      updateSettings: (input) => this.settings.update(input),
      listRecent:()=>this.library.list(),
      forgetRecent:root=>this.library.forget(root),
      resumeSession: async()=>{
        if (!this.project.isActive) return null;
        const project = await this.hub.workspaceState();
        const pending = this.buffers.entries().next().value;
        const session={project, observer:{...this.observer},activePath:this.activeBufferPath};
        if(!pending) return session;
        const [file,buffer]=pending;
        requireEditableFile(project.manifest,file);
        let unreadable=false;
        const disk=await this.project.readFile(file).catch((cause:NodeJS.ErrnoException)=>{
          unreadable=cause?.code!=='ENOENT';
          return undefined;
        });
        return {...session,draft:{path:file,content:buffer.content,hash:buffer.hash,disk,
          baseContent:buffer.baseContent,mergeDraft:buffer.mergeDraft,unreadable}};
      },
      backupDrafts:()=>this.backupDrafts('renderer-reload'),
      getRecentProject:async()=>(!this.isolatedBuild&&process.env.NOVEL_OBSERVER_PROJECT)||this.library.last(),
      updateBufferState: async (input) => {
        this.checkDocument(input);
        const openedNewFile = !input.dirty && this.activeBufferPath !== input.path;
        if (typeof input.dirty !== 'boolean' || (input.dirty && typeof input.content !== 'string'))
          throw new Error('编辑状态不完整，保留上次未保存的输入。');
        if (input.dirty) this.buffers.set(input.path, mirroredDraft(input,this.buffers.get(input.path)));
        else this.buffers.delete(input.path);
        if (openedNewFile) {
          this.activeBufferPath = input.path;
          await this.project.eventStore.append('project.position', { filePath: input.path }, 'system');
          this.send('workbench:project-change');
        }
      }
    };
    const transitions = new Set(['createProject', 'openProject', 'addWork', 'activateWork', 'trashCurrentProject', 'restoreTrash', 'trashProjectItem', 'moveFile']);
    const readOnly = new Set(['previewReplacement','lastReplacement','readUnsent','chooseProject', 'getSettings', 'listAgents', 'getRecentProject', 'listRecent', 'copyText', 'listRecovery', 'readBackup', 'listTrash', 'repositoryInfo', 'getEditExamples', 'getAuthorProfile', 'runVersions', 'gitFileVersions', 'readFile', 'refreshProject', 'syncProject', 'searchProject','previousMentions','findDiscussionPages']);
    for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('workbench:' + name, async (_event, ...args) => {
      if (this.closing) throw new Error('正在保存并退出，请稍候。');
      const arity=bookActions[name as keyof WorkbenchApi];
      if(arity){
        const scope=args.at(-1) as ViewScope|undefined;
        if(!this.project.isActive||args.length!==arity||!scope?.projectRoot||scope.projectRoot!==this.project.activeRoot||
           !scope.projectId||scope.projectId!==this.project.activeManifest.projectId||scope.localCopyId!==this.project.localCopyId||scope.workId!==this.project.activeManifest.activeWorkId)
           throw new Error('作品或分部已经切换，旧窗口的操作没有生效。');
        // A copy ID is local to this device. Do not persist it to a portable
        // event, model input, or exported chapter.
        const {localCopyId, ...payload}=scope;
        args[arity-1]=payload;
      }
      const epoch=this.workEpoch;
      const transition = transitions.has(name);
      const shelfWork=(name==='trashProjectItem'||name==='restoreTrash')?this.project.activeManifest.activeWorkId:undefined;
      const change = !readOnly.has(name);
      if (this.switching && !['listAgents','getSettings','getRecentProject','listRecent','copyText'].includes(name)) throw new Error('正在切换作品，请稍候。');
      const editing=name==='applyReplacement';
      if(this.publishing && change && !['updateBufferState','createRecovery','saveUnsent','askUnsent','stopAllAgents'].includes(name))
        throw new Error('正在跨章保存。请等本轮结束。');
      if(editing){
        this.checkManuscript();
        if(this.pendingChanges.busy) throw new Error('还有操作正在保存，请稍后再试。');
      }
      if (transition) {
        if (this.batch.running || this.hub.hasActiveTasks || this.deliveries.pending) throw new Error('请先结束写作和审阅，再切换作品。');
        if ([...this.buffers.values()].some(buffer => buffer.dirty)) throw new Error('还有未保存内容，请先保存或处理冲突。');
        if (this.pendingChanges.busy) throw new Error('上一项操作还在保存，请稍后再切换。');
        this.switching = true;
        this.workEpoch++;
        this.deliveries.invalidate();
        this.replacements.clear();
      }
      let complete:(()=>void)|undefined;
      if(editing)this.publishing=new Promise<void>(resolve=>{complete=resolve;});
      const finish = change ? this.pendingChanges.begin() : undefined;
      try {
        // Preserve dirty buffers synchronously and allow stopping or making
        // a local backup even when the external drive has just disappeared.
        const withoutDisk = name==='saveUnsent'||name==='askUnsent'||name==='stopAllAgents' || name==='updateBufferState' || name==='createRecovery' ||
          (name==='observerSession' && args[0]!=='start') ||
          (name==='reviewBatch' && ['pause','boundary'].includes((args[0] as {action?:string})?.action ?? ''));
        const checkRead=()=>{
          if(arity && !change && this.workEpoch!==epoch)
            throw new Error('正在查看的作品已切换，请在当前作品重新打开。');
        };
        if(arity && !change && this.publishing)await this.publishing;
        if(arity && !withoutDisk)await this.project.verifyDirectory(true);
        // A read need not delay the switch. It must never reach the new
        // project's handler, nor return its answer to the previous view.
        checkRead();
        const state = await (handler as (...values: unknown[]) => unknown)(...args);
        checkRead();
        if (transition) {
          const keptBook=shelfWork!==undefined&&shelfWork===this.project.activeManifest.activeWorkId;
          if (keptBook) this.hub.resetRecords();
          if (name !== 'moveFile' && !keptBook) {
            this.buffers.clear();
            this.activeBufferPath = '';
            this.hub.resetRecords();
            this.observer = { ...this.observer, active: false, count: 0, startedAt: undefined };
          }
          this.batch.clear();
          this.updates.clear();
        }
        return state;
      } finally {
        finish?.();
        if(complete){
          this.publishing=undefined;
          complete();
          this.send('workbench:project-change');
        }
        if (transition) this.switching = false;
      }
    });
  }

  private async preserveWriterBaseline(scope: string[]) {
    for (const file of await this.project.files()) {
      if (!scope.includes(file.path)) continue;
      const source = await this.project.readFile(file.path);
      await this.recovery.create(this.project.activeManifest.projectId, file.path, source.content, 'before-writer',false,this.project.localCopyId);
    }
  }

  private async assertNoDirtyBuffers(scope: string[]) {
    for (const [file, buffer] of this.buffers) {
      const intersects = scope.some((item) => file === item || file.startsWith(`${item.replace(/\/$/, '')}/`));
      if (!intersects || !buffer.dirty) continue;
      if (buffer.content !== undefined) await this.recovery.create(this.project.activeManifest.projectId, file, buffer.content, 'before-agent-conflict',false,this.project.localCopyId);
      throw new Error(`“${file}”还有未保存修改。请先保存、放弃或另存后再让 Writer 修改该范围。`);
    }
  }

  async backupDrafts(reason:'renderer-reload'|'session-end'='renderer-reload') {
    if (!this.project.isActive) return;
    const repositoryId=this.project.activeManifest.projectId,localCopyId=this.project.localCopyId;
    for (const [file,buffer] of this.buffers) {
      if(!buffer.dirty || buffer.content===undefined)continue;
      await withDeadline(this.recovery.create(repositoryId,file,buffer.content,reason,true,localCopyId),5000,
        '“'+file+'”恢复副本保存超时，请先保留未保存的文字。');
      if(buffer.mergeDraft && buffer.mergeDraft.content!==buffer.content)
        await withDeadline(this.recovery.create(repositoryId,file,buffer.mergeDraft.content,'merge-interrupted',true,localCopyId),5000,
          '“'+file+'”手动合并的文字备份超时，请先保留合并稿。');
    }
  }

  async prepareToClose() {
    this.closing = true;
    try {
      if (this.pendingChanges.busy)
        await withDeadline(this.pendingChanges.drain(), 8000, '作品还有操作正在保存，请等保存结束再退出。');
      await this.backupDrafts('session-end');
    } catch (error) {
      this.closing = false;
      this.send('workbench:project-change');
      throw error;
    }
    this.deliveries.invalidate();
    try {
      if (this.batch.running) await withDeadline(this.batch.pause(),8000,'分组审阅停止超时');
      await withDeadline(this.hub.cancelAll(), 8_000, 'Agent 停止超时');
    } catch (error) {
      this.hub.forceStopAll();
      console.warn('Agent cleanup did not finish:', error);
    }
    ++this.watcherRevision;
    const watcher = this.watcher;
    this.watcher = undefined;
    if (watcher) await withDeadline(watcher.close(), 2_000, '文件监听关闭超时').catch((error) => console.warn(error));
  }

  private async decide<T>(makeDecision:(changes:EventChanges,state:ProjectState)=>T) {
    const state=await this.project.state();
    const changes=new EventChanges();
    const value=makeDecision(changes,state);
    await changes.commit(this.project.eventStore);
    this.send('workbench:project-change');
    return value;
  }
}
