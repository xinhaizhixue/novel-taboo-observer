import { bookFileNames, FileNames } from './lib/file-names';
import {primaryShortcut} from './lib/shortcuts';
import type { Mention } from './shared/prior-text';
import type { LineRef } from './shared/idea-lines';
import type { SearchResult } from './shared/types';
import { commentVersion } from './shared/comment-decisions';
import { editableFile, viewScope, within } from './shared/work-scope';
import type { FollowReading } from './components/ManuscriptFindings';
import { ReadingChoiceDialog } from './components/ReadingChoiceDialog';
import { adoptOmission, currentChoice, prepareReadingChange, type ReadingChoice } from './lib/reading-choice';
import { MoveDialog } from './components/MoveDialog';
import { ProjectHubModal, TrashDialog, RepositoryTrashDialog } from './components/LibraryDialogs';
import { WorkbenchFrame,WorkspaceNavigation,WritingStatus,areaFor,singleSidebar,type View } from './components/WorkbenchFrame';
import { AssistantPanel, type RightTab } from './components/AssistantPanel';
import { ConflictDialog } from './components/ConflictDialog';
import { ProjectSession } from './lib/project-session';
import { useProjectSignals } from './lib/use-project-signals';
import { rebuildMaterials, watchPreview } from './lib/context-pack';
import { panelReader } from './lib/panel-reading';
import { chapterReading } from './lib/chapter-reading';
import { prepareFactCheck } from './shared/story-range';
import { StoryPanel, type StoryBookmark } from '@/components/StoryPanel';
import { DirectionPanel } from './components/DirectionPanel';
import { IdeaRoom, type ParkedTalk } from './components/IdeaRoom';
import type { RevisitIdea } from './components/IdeaOnReturn';
import { writingRequest } from './shared/ideas';
import { placePractice, practiceRequest } from './shared/try-in-chapter';
import { manuscriptBody } from './shared/manuscript';
import { TasksPanel } from './components/TasksPanel';
import { directionMemo, nextScene, type DirectionExcerpt } from './shared/direction-notes';
import { prepareTaskAction } from './lib/agent-task';
import { CommentsPanel, type CommentActions } from './components/CommentsPanel';
import { pinRecheck,revisionPlan } from './shared/recheck';
import { originalComparison } from './shared/review-selection';
import { beginChange,changedNote,type ManualChange } from './lib/manual-recheck';
import { recentReadingTime } from './shared/review-policy';
import {useDraftProtection} from './lib/use-draft-protection';
import { PassageInquiry } from './components/PassageInquiry';
import {useDraftReview} from './lib/use-draft-review';
import { Modal } from '@/components/Modal';
import { GitPanel, StylePanel, HelpPanel, SettingsPanel, ReplacementForm } from './components/DeferredPanels';
import { ContextPanel } from '@/components/ContextPanel';
import { AssistPanel } from '@/components/AssistPanel';
import { followupPlan,type AssistantPreset } from '@/lib/agent-followup';
import { SubmissionDialog } from '@/components/SubmissionDialog';
import type { BackupRef } from './shared/types';
import { RecoveryDialog } from '@/components/RecoveryDialog';
import type { DraftRef } from './lib/recovery';
import { RoundComparison } from '@/components/RoundComparison';
import { discussionLocation, writingResume } from './lib/writing-resume';
import { editingTask } from '@/shared/creative-actions';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useEditorLocation } from './lib/use-editor-location';
import type { EditorView } from '@codemirror/view';
import { LoaderCircle, X } from 'lucide-react';
import { CreateFileDialog,type FileCreation } from './components/CreateFileDialog';
import { EditorWorkspace } from './components/EditorWorkspace';
import { WritingHome } from './components/WritingHome';
import { readingPosition, restorePosition, movePosition, positionKey, type ReadingPosition } from './lib/editor-position';
import { revisedPlan } from './shared/attempts';
import { selectedPassage } from './lib/selection-passage';
import { editorText, originalNewlines } from './shared/text-position';
import { useUnsent } from './lib/use-unsent';
import { UnsentHome } from './components/UnsentDrawer';
import { useChapterActivity } from './lib/use-chapter-activity';
import type { SettingsSection } from './components/SettingsPanel';
import { ModelDialog, type ConnectionTarget } from './components/AgentModelSettings';
import { ReviewPanel } from '@/components/ReviewPanel';
import type { FeedbackPosition } from './lib/feedback-navigation';
import { commentLocation, commentReferences, evidenceBack, locateEvidence, moveEvidenceReturn, type EvidenceReturn, type ReviewVisit, type EvidenceTarget } from './lib/evidence-navigation';
import { commentNeedsAction } from '@/shared/comments';
import { chapterLabel, characters, errorMessage, sha256 } from '@/lib/format';
import { Welcome, StartBook, type StartMode, type CreateBook } from './components/Welcome';
import { DEFAULT_SETTINGS } from '@/shared/constants';
import { STORY_PLAN_TEMPLATE, storyPlanPath } from '@/shared/planning-audit';
import { nextChapterName } from '@/shared/natural-sort';
import type { AgentAdapterInfo, AgentEvent, AgentRole, AgentTaskRecord, ContextPack, CreativeTask, ImportPreview, StoryFact, ProjectFile, ProjectState, WritingMode, Settings, TrashSummary, TrashKind } from '@/shared/types';

import { DraftProtectionError, DocumentSession, documentScope, sameDocumentScope, sameDraft, type BufferState } from '@/lib/document-session';

function existingStoryPlan(project: ProjectState): string | undefined {
  const target = storyPlanPath(project.manifest);
  return project.files.find((file) => file.path === target)?.path
    || (project.manifest.kind === 'novel' ? project.files.find((file) => file.category === 'planning' && /(?:总纲|全书大纲)/.test(file.name))?.path : undefined);
}
export default function App() {
  const api = window.workbench;
  const browserPreview = String(api.platform) === 'browser';
  const [project, publishProject] = useState<ProjectState | null>(null);
  const bookKey=project?JSON.stringify(viewScope(project)):'';
  const [view, setView] = useState<View>('continue');
  const [rightTab, setRightTab] = useState<RightTab>('comments');
  const [rightOpen, setRightOpen] = useState(false);
  const [buffer, setBuffer] = useState<BufferState | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [modelDialog, setModelDialog] = useState<ConnectionTarget>();
  const [settingsSection,setSettingsSection]=useState<SettingsSection>();
  const [agents, setAgents] = useState<AgentAdapterInfo[]>([]);
  const detection = useRef(0);
  const detectAgents=useCallback(async()=>{
    const id=++detection.current;
    const next=await api.listAgents();
    if(id===detection.current)setAgents(next);
    return next;
  },[api]);
  const updateSettings=useCallback(async(patch:Partial<Settings>)=>{
    const next=await api.updateSettings(patch);
    setSettings(next);
  },[api]);
  const [agentEvents, setAgentEvents] = useState<AgentEvent[]>([]);
  const [contextPack, setContextPack] = useState<ContextPack | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string; unsaved?: boolean } | null>(null);
  useEffect(() => {
    if (notice?.unsaved && (!buffer || buffer.state === 'saved'))
      setNotice(previous => previous === notice ? null : previous);
  }, [notice, buffer?.state]);
  useEffect(()=>{
    if(notice?.kind!=='info') return;
    const timeout=window.setTimeout(()=>setNotice(previous=>previous===notice?null:previous),6500);
    return ()=>window.clearTimeout(timeout);
  },[notice]);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [submissionOpen,setSubmissionOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState<boolean | BackupRef | DraftRef>(false);
  const [agentPreset, setAgentPreset] = useState<AssistantPreset | null>(null);
  const [evidenceReturn,setEvidenceReturn]=useState<EvidenceReturn>();
  const [storyEntry,setStoryEntry]=useState<{runId?:string;threadsThrough?:string;nonce:number}>();
  const [storyReturn,setStoryReturn]=useState<StoryBookmark & {filePath:string}>();
  const [resumeEvidence,setResumeEvidence]=useState<ReviewVisit>();
  const [reviewFocus,setReviewFocus]=useState<{id:string;path:string}>();
  const [inspectRun,setInspectRun]=useState<{id:string;nonce:number}>();
  const [readingChoice,setReadingChoice]=useState<ReadingChoice>();
  const [comparison, setComparison] = useState<AgentTaskRecord | null>(null);
  const [query, setQuery] = useState('');
  const [replacement,setReplacement]=useState<string>();
  const [replacementLocked,lockReplacement]=useState(false);
  const [searchFocus,setSearchFocus]=useState(0);
  const [returnPoint,setReturnPoint]=useState<{path:string; where:ReadingPosition}>();
  const [restorePoint,setRestorePoint]=useState<typeof returnPoint>();
  const [leftOpen,setLeftOpen]=useState(true);
  const [narrow,setNarrow]=useState(singleSidebar(window.innerWidth));
  useEffect(()=>{
    const resize=()=>setNarrow(singleSidebar(window.innerWidth));
    window.addEventListener('resize',resize);
    return ()=>window.removeEventListener('resize',resize);
  },[]);
  const [fileCreate, setFileCreate] = useState<FileCreation | null>(null);
  const [fileMove, setFileMove] = useState<(ProjectFile & {hash:string}) | null>(null);
  const [newWork, setNewWork] = useState<{ title: string; error: string; submitting: boolean } | null>(null);
  const [looseDraft,setLooseDraft]=useState<ImportPreview>();
  const [discussion,updateDiscussion]=useState<{owner:string;parked?:ParkedTalk;seed?:string;chapter?:string;direction?:DirectionExcerpt;revisit?:RevisitIdea;excerpts?:LineRef[];
    practice?:{source:BufferState;quote:string}}>();
  const talk=(next:typeof discussion)=>{
    if(next && discussion?.parked && next.owner===discussion.owner){
      if(next.practice || next.excerpts || next.direction || next.revisit){
        setNotice({kind:'info',text:'底栏还有一轮讨论。请先回去看完并关闭，再带新材料来聊。'});
        return;
      }
      updateDiscussion({...discussion,parked:undefined});
      return;
    }
    updateDiscussion(next);
  };
  const opening=useRef(false);
  const [projectHub, setProjectHub] = useState<'home' | StartMode | null>(null);

  const [trashTarget, setTrashTarget] = useState<{ kind: TrashKind; path: string } | null>(null);
  const [repositoryTrashOpen, setRepositoryTrashOpen] = useState(false);
  const lastReadChapter=useRef<string|undefined>(undefined);
  const editorRef = useRef<EditorView | null>(null);
  useEffect(()=>{
    if (!restorePoint || restorePoint.path!==buffer?.path || !['editor','planning'].includes(view)) return;
    const frame=requestAnimationFrame(()=>{
      const editor=editorRef.current;
      if (!editor?.dom.isConnected) return;
      restorePosition(editor,restorePoint.where);
      editor.focus();
      setRestorePoint(undefined);
    });
    return ()=>cancelAnimationFrame(frame);
  },[restorePoint,buffer?.path,view]);
  const [commentTarget,setCommentTarget] = useState<{id:string;nonce:number;resume?:FeedbackPosition;manual?:ManualChange}>();
  const [documents] = useState(() => new DocumentSession(api, setBuffer, (error) => setNotice({ kind: 'error', text: errorMessage(error), unsaved:error instanceof DraftProtectionError })));
  const setLocate=useEditorLocation(documents,editorRef,view==='editor'||view==='planning',setNotice);
  const [syncError,setSyncError]=useState('');
  const [projectSession]=useState(()=>new ProjectSession(api,documents,publishProject,setSyncError));
  const {refresh,setProject}=projectSession;
  const [switching, setSwitching] = useState(false);
  const unsent=useUnsent(api,project,bookKey,documents,projectSession);
  const fileNames=useMemo(()=>bookFileNames(project?.files??[]),[project?.files]);
  const checkPreview=useMemo(()=>watchPreview(contextPack,project?.files,project?.chapterKeys),[contextPack,project?.files,project?.chapterKeys]);
  const changedSource=checkPreview?.(buffer);
  const activePack=useRef(contextPack);
  useLayoutEffect(()=>{ activePack.current=contextPack; },[contextPack]);
  const [buildingPack,setBuildingPack]=useState<string>();
  const [sendingPack,setSendingPack]=useState<string>();
  const rebuildPack=useCallback(async (preferences:ContextPack)=>{
    const scope=projectSession.owner;
    const epoch=projectSession.epoch;
    const draft=documents.current;
    if(!scope||activePack.current?.id!==preferences.id)throw new Error('任务已切换，请返回写作助手重新准备。');
    setBuildingPack(preferences.id);
    try{
      const pack=await rebuildMaterials(api,scope,draft,preferences,()=>!projectSession.switching &&
        epoch===projectSession.epoch && documents.current===draft && activePack.current?.id===preferences.id);
      setContextPack(current=>current?.id===preferences.id?{...pack,previewed:true}:current);
    }finally{setBuildingPack(current=>current===preferences.id?undefined:current);}
  },[api,documents,projectSession]);
  const lastWriterDiskSync = useRef('');
  const { activeBufferFile,orderedRuns,hasRunningProjectAgent,assistantBusy,writerOwnsCurrentBuffer,lastDelivery,lastChange,recentSpot }
    = useChapterActivity(project,buffer);

  useProjectSignals(projectSession,api,hasRunningProjectAgent);

  const showComments=useCallback(()=>{setRightOpen(true);setRightTab('comments');},[]);
  const {observer,setObserver,observerAdapter,observerRunning,observerTaskId,readingTask,readingReport,activeBatch,observerError,explaining,explanationFailure,explain,localHints,
    selectedSpot,inquiry,askError,askSelection,cancelInquiry,sendInquiry,
    reviewEvent,resetReview,analyze,cancelObserver,toggleBoundary,toggleObserver,updateContent}=useDraftReview({
      api,documents,project,bookKey,settings,agents,buffer,editorRef,writerOwnsCurrentBuffer,refresh,setNotice,showComments,
    });

  const applyDiskChange = useCallback((change: Parameters<DocumentSession['external']>[0]) => documents.external(change), [documents]);
  const syncBufferFromDisk = useCallback((filePath: string) => { void documents.refresh(filePath); }, [documents]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([api.getSettings(), api.getRecentProject().catch(()=>null),api.resumeSession()]).then(async ([nextSettings, recent,session]) => {
      if (cancelled) return;
      setSettings(nextSettings);
      if (session) {
        const {project:active,draft,activePath}=session;
        setProject(active);
        setObserver(session.observer);
        const scope=viewScope(active);
        if (draft) {
          documents.resume(scope,draft);
          setView(draft.path.startsWith('manuscript/')?'editor':'planning');
          if(draft.path.startsWith('manuscript/'))lastReadChapter.current=draft.path;
          setNotice({kind:'info',text:'已找回界面中断前的文字。请核对正文和保存状态。'});
        } else if (activePath && active.files.some(item=>item.path===activePath)) {
          const file=await documents.open(scope,activePath,false);
          if(!cancelled&&file){
            setView(file.path.startsWith('manuscript/')?'editor':'planning');
            if(file.path.startsWith('manuscript/'))lastReadChapter.current=file.path;
            if(await documents.checkHistory(file,scope,api.listRecovery)==='offer'&&!cancelled)setRecoveryOpen(true);
          }
        }
      } else if (recent) {
        try { const next = await api.openProject(recent); if (!cancelled) setProject(next); } catch (error) { if(!cancelled)setNotice({kind:'error',text:'上次的作品未能打开。'+errorMessage(error)}); }
      }
      if (!cancelled) setLoading(false);
    }).catch((error) => { if (!cancelled) { setLoading(false); setNotice({ kind: 'error', text: `工作台初始化失败：${errorMessage(error)}` }); } });
    void detectAgents().catch(() => { if (!cancelled) setNotice({ kind: 'info', text: '正在检查写作助手。可以先写，稍后可在设置里重新检测。' }); });
    return () => { cancelled = true; };
  }, [api, documents, detectAgents, setProject]);

  useEffect(() => {
    const onError = (event: ErrorEvent) => setNotice({ kind: 'error', text: `界面操作失败：${event.message || '未知错误'}` });
    const onRejection = (event: PromiseRejectionEvent) => setNotice({ kind: 'error', text: `操作未完成：${errorMessage(event.reason)}` });
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection); };
  }, []);

  useEffect(() => api.onAgentEvent((event) => {
    setAgentEvents((events) => [...events.slice(-199), event]);
    const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload as Record<string, unknown> : undefined;
    const state = String(payload?.state ?? '');
    const role = String(payload?.role ?? '');
    const taskError = payload ? String(payload.error ?? '') : typeof event.payload === 'string' ? event.payload : '';
    if(event.type==='file-change'&&Array.isArray(payload?.paths)){
      const current=documents.current;
      if(current&&payload.paths.includes(current.path))syncBufferFromDisk(current.path);
    }
    if (role==='observer')reviewEvent(event.taskId,state,taskError);
    if (role === 'observer' && state === 'running') void refresh();
    if (event.type==='error' && !state && taskError) setNotice({kind:'error',text:taskError});
    if (state && state !== 'running') {
      if (state==='awaiting-author' && taskError) setNotice({kind:'info',text:taskError});
      if ((role === 'writer' || role==='researcher') && Array.isArray(payload?.changedFiles)) {
        const current = documents.current;
        if (current && payload.changedFiles.map(String).includes(current.path)) syncBufferFromDisk(current.path);
      }
      void refresh();
    }
  }), [api, refresh, syncBufferFromDisk,reviewEvent]);

  useEffect(() => api.onExternalFileChange(applyDiskChange), [api, applyDiskChange]);

  useEffect(() => {
    if (!buffer || !writerOwnsCurrentBuffer) return;
    syncBufferFromDisk(buffer.path);
    const timer = window.setInterval(() => syncBufferFromDisk(buffer.path), 1_000);
    return () => window.clearInterval(timer);
  }, [buffer?.path, syncBufferFromDisk, writerOwnsCurrentBuffer]);
  useEffect(() => {
    if (!buffer || !lastDelivery) return;
    const key = JSON.stringify([bookKey, buffer.path, lastDelivery.id, lastDelivery.endedAt]);
    if (lastWriterDiskSync.current === key) return;
    lastWriterDiskSync.current = key;
    syncBufferFromDisk(buffer.path);
  }, [bookKey,buffer?.path,lastDelivery,syncBufferFromDisk]);

  const openFile = useCallback(async (filePath: string, owner = project) => {
    if (!owner || !filePath || !projectSession.owns(owner)) return;
    const previous = documents.current;
    const epoch = projectSession.epoch;
    try {
      const file = await documents.open(viewScope(owner), filePath, settings.autosave.saveOnBlur);
      if (!file || epoch!==projectSession.epoch || projectSession.switching) return;
      if (previous?.path !== file.path) {
        setAgentPreset(null); setCommentTarget(undefined); setLocate(undefined);
        setContextPack(null);
        setRecoveryOpen(false);
        setPreview(false);
      }
      if(file.path.startsWith('manuscript/'))lastReadChapter.current=file.path;
      setView(file.path.startsWith('manuscript/') ? 'editor' : 'planning');
      const result=await documents.checkHistory(file,viewScope(owner),api.listRecovery);
      if(epoch!==projectSession.epoch||projectSession.switching||result==='superseded')return;
      if(result==='offer')setRecoveryOpen(true);
      return file;
    } catch (error) { if(epoch===projectSession.epoch)setNotice({ kind: 'error', text: errorMessage(error) }); }
  }, [api, documents, project, projectSession, settings.autosave.saveOnBlur]);

  const inaccessible=!!activeBufferFile?.unreadable;
  useEffect(()=>{
    const opened=documents.current;
    if(!inaccessible||!opened||opened.composing||opened.editorId!==buffer?.editorId)return;
    void api.createRecovery({...documentScope(opened),path:opened.path,content:opened.content,reason:'unreadable-disk'})
      .catch(()=>{ if(documents.current?.editorId===opened.editorId)setNotice({kind:'error',text:'磁盘稿无法读取，本机备份也未成功。请先复制当前文字到安全位置。'}); });
  },[api,documents,inaccessible,buffer?.editorId,buffer?.composing]);

  const openHistory=async (ref:BackupRef | Extract<DraftRef,{openingHash:string}>)=>{
    const opened=await openFile(ref.path);
    if(opened && documents.current?.path===ref.path)setRecoveryOpen(ref);
  };
  const save = useCallback(() => documents.save(), [documents]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode===229 || event.defaultPrevented || document.querySelector('[aria-modal=true]')) return;
      if (event.key==='Escape' && focusMode) { event.preventDefault(); setFocusMode(false); return; }
      if (!primaryShortcut(event,event.key.toLowerCase()==='f')) return;
      switch(event.key.toLowerCase()){
        case 's':event.preventDefault();void save();break;
        case 'b':
          event.preventDefault();setFocusMode(false);
          if(narrow&&rightOpen){setRightOpen(false);setLeftOpen(true);}else setLeftOpen(v=>!v);
          break;
        case 'f': {
          event.preventDefault();setFocusMode(false);setLeftOpen(true);
          if(narrow)setRightOpen(false);
          setSearchFocus(i=>i+1);
        }break;
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [save,focusMode,narrow,rightOpen]);

  const protectOnBlur=useDraftProtection(documents, buffer, settings);

  const comments = useMemo(() => buffer ? project?.comments.filter(comment=>comment.anchor.filePath===buffer.path)??[]:[], [project?.comments, buffer?.path]);
  const currentReading = useMemo(() => {
    if (!rightOpen || rightTab !== 'comments' || !buffer?.path.startsWith('manuscript/') || !project) return;
    return chapterReading(buffer.path, buffer.diskHash, project.files, project.reviews ?? []);
  }, [buffer?.path, buffer?.diskHash, project?.files, project?.reviews, rightOpen, rightTab]);
  const sideReferences=useMemo(()=>{
    if (!comments.length || !rightOpen || rightTab!=='comments') return;
    return commentReferences([...(project?.reviews??[])].sort((left,right)=>right.createdAt.localeCompare(left.createdAt)));
  },[comments,project?.reviews,rightOpen,rightTab]);
  const selectedComment=useMemo(()=>{
    if(!commentTarget||!buffer||!rightOpen||rightTab!=='comments')return;
    const selected=comments.find(item=>item.id===commentTarget.id);
    if(selected)return {...commentTarget,comparison:commentLocation(selected.anchor,buffer,selected.pastRecheck?.quote).comparison};
  },[commentTarget,buffer,comments,rightOpen,rightTab]);
  const activeComments=useMemo(()=>comments.filter(commentNeedsAction),[comments]);
  const recheckTime=useMemo(()=>recentReadingTime(orderedRuns,observerAdapter,'full',
    observerAdapter==='codex'?settings.agents.codexReviewModel:undefined), [orderedRuns,observerAdapter,settings.agents.codexReviewModel]);
  const changeObserverAdapter = async (adapter: AgentAdapterInfo['id']) => {
    try {
      await updateSettings({ observer: { ...settings.observer, adapter } });
    } catch (error) { setNotice({ kind: 'error', text: errorMessage(error) }); }
  };

  const changeProject = async (load: () => Promise<ProjectState>, resume = false, shelf?:{moved?:string;work?:boolean}) => {
    const owner=projectSession.epoch;
    if (projectSession.switching || (project && !projectSession.owns(project)) ||
        !await documents.canLeave(settings.autosave.saveOnBlur) ||
        owner!==projectSession.epoch || !documents.readyToLeave(true)) return;
    projectSession.beginSwitch();
    setSwitching(true);
    let next: ProjectState;
    try {
      if(unsent.retention && (!shelf || shelf.work)) {
        if(!await unsent.retention.beforeSwitch()) {
          setNotice({kind:'info',text:'仍在当前作品，请先处理未发送的文字。'});
          return;
        }
      }
      next = await load();
      if(shelf&&JSON.stringify(viewScope(next))===bookKey) {
        const moved=shelf.moved;
        if(moved){
          const affected=(value?:string)=>!!value&&within(moved,value);
          if(affected(lastReadChapter.current))lastReadChapter.current=undefined;
          if(affected(documents.current?.path)){
            documents.reset();resetReview();setAgentPreset(null);setContextPack(null);
            setReviewFocus(undefined);setCommentTarget(undefined);setLocate(undefined);setRestorePoint(undefined);
            setReturnPoint(undefined);setEvidenceReturn(undefined);setStoryReturn(undefined);
            setPreview(false);setFocusMode(false);setView('continue');
          } else if([...agentPreset?.writePaths??[],...agentPreset?.readPaths??[]].some(affected)){
            setAgentPreset(null);setContextPack(null);setRightOpen(false);
          }
        }
        setProject(next);setProjectHub(null);setTrashTarget(null);
        return next;
      }
      documents.reset();
      setNotice(null);resetReview();setModelDialog(undefined);
      lastReadChapter.current=undefined;
      setReviewFocus(undefined);setEvidenceReturn(undefined);setStoryReturn(undefined);setStoryEntry(undefined);setResumeEvidence(undefined);setInspectRun(undefined);setComparison(null);setReadingChoice(undefined); setLocate(undefined); setCommentTarget(undefined); setReturnPoint(undefined); setRestorePoint(undefined); setSearchFocus(0); setLeftOpen(true);
      setSubmissionOpen(false);setRepositoryTrashOpen(false);setTrashTarget(null);
      setFileMove(null);setFileCreate(null);setRightTab('comments');
      setProject(next);setLooseDraft(undefined);talk(undefined);
      setAgentPreset(null); setContextPack(null); setAgentEvents([]); setQuery(''); setReplacement(undefined); setPreview(false);
      setRecoveryOpen(false); setView('continue'); setRightOpen(false); setProjectHub(null); setFocusMode(false);
      setObserver(await api.observerSession('status', viewScope(next)));
    } finally {
      projectSession.endSwitch();
      setSwitching(false);
    }
    if (resume && next.continueCard.lastFile) await openFile(next.continueCard.lastFile, next);
    return next;
  };

  const chooseAndOpen = async (requested?:string) => {
    if(opening.current || projectSession.switching)return;
    opening.current=true;
    const epoch=projectSession.epoch;
    try {
      const root=requested||await api.chooseProject();
      if(!root || epoch!==projectSession.epoch)return;
      const preview = await api.inspectImport({ location:root,fromOpen:true });
      if(epoch!==projectSession.epoch||projectSession.switching)return;
      if(preview){setProjectHub(null);setLooseDraft(preview);return;}
      await changeProject(()=>api.openProject(root));
    } catch(error) {
      setNotice({kind:'error',text:errorMessage(error)});
    } finally { opening.current=false; }
  };

  const createBook:CreateBook = async (input,talkFirst) => {
    const next = await changeProject(()=>api.createProject(input),Boolean(input.import));
    if (!next) throw new Error('请先保存或处理原作品的未保存修改。');
    if (talkFirst) talk({ owner:JSON.stringify(viewScope(next)), seed:input.idea });
  };

  const openProjectHub = async (mode: 'home' | StartMode = 'home') => {
    setProjectHub(mode);
  };

  const requestTrash = (kind: TrashKind, path: string) => setTrashTarget({ kind, path });

  const openAgent = (role: AgentRole, objective: string, navigationScope?: 'work', details?: Partial<AssistantPreset>) => {
    setFocusMode(false);setInspectRun(undefined);setContextPack(null);
    const taskVersion=details?.creativeTaskId ? details.taskVersion ?? project?.tasks.find(task=>task.id===details.creativeTaskId)?.updatedAt : undefined;
    setAgentPreset({ ...details, taskVersion,role, objective, navigationScope, nonce: Date.now() });
    setRightOpen(true);
    setRightTab('agents');
  };

  const continueRun = async (record: AgentTaskRecord, retry: boolean) => {
    if (!project) return;
    if(record.role==='release-assistant'){setSubmissionOpen(true);return;}
    const epoch=projectSession.epoch;
    try{
      const {target,preset,notice}=followupPlan(project,record,retry);
      if(target&&documents.current?.path!==target&&!await openFile(target))return;
      if(epoch!==projectSession.epoch||projectSession.switching||(target&&documents.current?.path!==target))return;
      openAgent(preset.role,preset.objective,preset.navigationScope,preset);
      if(notice)setNotice({kind:'info',text:notice});
    }catch(error){setNotice({kind:'info',text:errorMessage(error)});}
  };

  const homeDestination = (target?:string) => {
    if (!project || !projectSession.owns(project)) return;
    const point=writingResume(project, documents.current, target);
    if(target && point.chapter!==target){
      setNotice({kind:'info',text:'写作位置已有变化，请重新选择。'});
      return;
    }
    return point;
  };

  const openHomeChapter = async (chapter:string) => {
    if(!project || !projectSession.owns(project))return;
    const owner=projectSession.epoch;
    const opened=await openFile(chapter);
    const here=documents.current;
    if(!opened || !here || owner!==projectSession.epoch || !projectSession.owns(project) ||
       opened.path!==chapter || here.path!==chapter || here.diskHash!==opened.hash || here.content!==opened.content ||
       !sameDocumentScope(here,viewScope(project)) || here.conflict || here.composing)return;
    return here;
  };

  const startWriting = async (note?:string, target?:string, discussionPacket?:string, talkReadings?: AssistantPreset['talkReadings']) => {
    const point=homeDestination(target);
    if(!project || !point)return;
    const { chapter, fresh: opening } = point;
    if (!chapter) { createFile('manuscript'); return; }
    if (!await openHomeChapter(chapter)) return;
    const idea = project.continueCard.goal?.description?.replace(/^让 Navigator 根据现有正文和计划提出建议。$/,'');
    const transferred = discussionPacket === undefined ? undefined
      : unsent.fromDiscussion(chapter, writingRequest(note || '', discussionPacket));
    openAgent('writer', transferred?.text || note || (opening ? '从这句灵感试写开头，先写出一场有变化的戏。' + (idea || '') : ''), undefined,
      { writePaths: [chapter], mode: 'continue', pendingTextToken: transferred?.token, talkReadings });
    return true;
  };

  const openStoryPlan = async (route?:import('./shared/types').StoryRoute) => {
    if (!project || !projectSession.owns(project)) return;
    const owner=projectSession.epoch;
    const target = storyPlanPath(project.manifest);
    const existing = existingStoryPlan(project);
    try {
      if (!existing) {
        const created=await api.writeFile({ ...viewScope(project), path: target, content: STORY_PLAN_TEMPLATE, createOnly: true, reason: 'author-create-story-plan' });
        if(owner!==projectSession.epoch || !projectSession.owns(project))return;
        if(created.warning)setNotice({kind:'error',text:created.warning});
      }
      await refresh();
      if(owner!==projectSession.epoch || !await openFile(existing || target) || !route || owner!==projectSession.epoch)return;
      const current=documents.current;
      if(!current || current.path!==(existing||target)||current.state==='conflict'||current.composing||!sameDocumentScope(current,viewScope(project)))return;
      const note=directionMemo(project,route);
      if(editorText(current.content).includes(note)){setNotice({kind:'info',text:'大纲中已有这段记录。'});return;}
      const addition=originalNewlines(current.content,'\n\n'+note+'\n');
      documents.replace(current.content+addition);
      setLocate({path:current.path,start:current.content.length,end:current.content.length+addition.length,quote:addition});
      setNotice({kind:'info',text:'已加入大纲末尾，请按自己的想法调整。'});
    } catch (cause) { setNotice({ kind: 'error', text: `打开全书路线失败：${errorMessage(cause)}` }); }
  };

  const planWithAgent = () => openAgent('architect','从已有的灵感、正文和设定出发，推演两三种能写下去的方向。比较人物选择、近期场面、长远代价和需要保留的悬念，指出哪些还需要作者决定。','work');

  const createFile = (category: ProjectFile['category'],continuation?:FileCreation['continuation']) => {
    const activeWorkRoot = project?.manifest.works.find((work) => work.id === project.manifest.activeWorkId)?.manuscriptRoot || 'manuscript';
    const chapters=project?.files.filter(file=>file.category==='manuscript' && file.path.startsWith(activeWorkRoot+'/')).map(file=>file.path)??[];
    const base=category==='manuscript'?nextChapterName(chapters):'新资料';
    const source=continuation?.from || buffer?.path;
    const activeFolder = category === 'manuscript' && source?.startsWith(activeWorkRoot+'/') ? source.split('/').slice(activeWorkRoot.split('/').length, -1).join('/') : '';
    setFileCreate({ category, continuation, epoch:projectSession.epoch, name: [activeFolder, base].filter(Boolean).join('/'), error: '', submitting: false });
  };

  const submitCreateFile = async (submittedName?: string) => {
    if (!fileCreate || !project || fileCreate.submitting) return;
    if(fileCreate.epoch!==projectSession.epoch || !projectSession.owns(project)){
      setFileCreate(null);setNotice({kind:'info',text:'作品已经切换，请重新新建。'});return;
    }
    const {continuation}=fileCreate;
    if(continuation && writingResume(project,documents.current).end!==continuation.from){
      setFileCreate({...fileCreate,error:'末章已变化。请取消，回到首页重新选择。'});return;
    }
    const entered = (submittedName ?? fileCreate.name).trim();
    if (!entered) { setFileCreate({ ...fileCreate, error: '请输入文件名或相对路径。', submitting: false }); return; }
    const activeWorkRoot = project.manifest.works.find((work) => work.id === project.manifest.activeWorkId)?.manuscriptRoot || 'manuscript';
    const category = fileCreate.category;
    const dataFolder = category === 'decision' ? 'decisions' : category;
    const folder = category==='manuscript' ? activeWorkRoot :
      dataFolder+(project.manifest.kind==='series'?'/'+project.manifest.activeWorkId:'');
    const normalized = entered.replaceAll('\\', '/').replace(/^\/+/, '');
    if (normalized.split('/').some(part => ['.', '..', ''].includes(part))) {
      setFileCreate({ ...fileCreate, error: '请在当前目录内填写文件名，不能跳转到其他目录。', submitting: false });
      return;
    }
    const owner=projectSession.epoch;
    setFileCreate({ ...fileCreate, error: '', submitting: true });
    if(!await documents.canLeave(settings.autosave.saveOnBlur)|| owner!==projectSession.epoch||
        !projectSession.owns(project)||!documents.readyToLeave()){
      if(owner===projectSession.epoch)setFileCreate({...fileCreate,error:'请先保存或处理当前稿的冲突，再新建。',submitting:false});
      return;
    }
    const relative = `${folder}/${/\.(?:md|markdown|txt)$/i.test(normalized) ? normalized : `${normalized}.md`}`;
    try {
      const heading = normalized.split('/').at(-1)?.replace(/\.(?:md|markdown|txt)$/i, '') || '新文件';
      const created=await api.writeFile({ ...viewScope(project), path: relative, content: `# ${heading}\n\n`, createOnly: true, reason: 'author-create-file' });
      if(owner!==projectSession.epoch || !projectSession.owns(project))return;
      if(created.conflict || created.path!==relative)throw new Error('同名文件或目录已变化，未打开新文件。请核对后换一个名称。');
      if(created.warning)setNotice({kind:'error',text:created.warning});
      await refresh();
      if(owner!==projectSession.epoch)return;
      const opened=await openHomeChapter(relative);
      if(owner!==projectSession.epoch)return;
      setFileCreate(null);
      if(continuation?.carry && continuation.note && opened && opened.diskHash===created.hash && opened.content===created.content &&
         documents.current?.content===opened.content && !created.warning){
        openAgent('writer',continuation.note,undefined,{writePaths:[relative],mode:'continue'});
      }
    } catch (error) { setFileCreate((current) => current ? { ...current, error: errorMessage(error), submitting: false } : current); }
  };

  if (loading) return <div className="loading-screen"><LoaderCircle className="spin" /><span>正在恢复写作现场…</span></div>;
  const importDraft=looseDraft && <StartBook key={looseDraft.id} mode="import" initial={looseDraft}
    onCreate={createBook} onClose={()=>setLooseDraft(undefined)}/>;
  if (!project) return <><Welcome onOpen={chooseAndOpen} onCreate={createBook} notice={notice} />{importDraft}</>;

  const area=areaFor(view);
  const showLeft=leftOpen && !focusMode && !(narrow&&rightOpen);
  const showRight=rightOpen && !focusMode;
  const toggleLeft=()=>{
    if(!showLeft&&narrow)setRightOpen(false);
    setLeftOpen(!showLeft);
  };
  const goBack=returnPoint ? async()=>{
    if(!await openFile(returnPoint.path))return;
    setLocate(undefined);setRestorePoint(returnPoint);setReturnPoint(undefined);
  }:undefined;
  const exploreFromHome = async (target?:string) => {
    const point=homeDestination(target);
    if (!project || !point) return;
    const { chapter, fresh } = point;
    if (chapter && !await openHomeChapter(chapter)) return;
    openAgent('architect', fresh
      ? '围绕这句灵感，比较几种不同的开篇。说清人物的处境和读者想继续读的理由。'+(project.continueCard.goal?.description || '')
      : '我在「'+(chapter ? chapterLabel(chapter) : project.continueCard.location)+'」卡住了。结合已有正文，找出卡住的原因，比较不同选择和下一场戏的写法。');
  };
  const returnToChapter=(target?:string)=>{
    const point=homeDestination(target);
    if(!point)return;
    const {chapter}=point;
    if (chapter) void openFile(chapter);
    else createFile('manuscript');
  };
  const selectNavigation = (next:View,rail=false,storyRun?:string,threadsThrough?:string) => {
    if(documents.current?.composing){
      setNotice({kind:'info',text:'请先完成选字，再切换工作区。'});return;
    }
    setReviewFocus(undefined);
    if(next==='review')setEvidenceReturn(undefined);
    if(next==='settings')setSettingsSection(undefined);
    if(next==='story'){
      setStoryEntry(storyRun||threadsThrough?{runId:storyRun,threadsThrough,nonce:Date.now()}:undefined);
      if(storyRun||threadsThrough)setStoryReturn(undefined);
    }
    setFocusMode(false);
    if(next==='continue')setRightOpen(false);
    if (rail || ['git','review','settings','help'].includes(next)) {
      setRightOpen(false);setLeftOpen(['editor','story'].includes(areaFor(next)));
    }
    if(next==='editor'){
      if(rail && (!buffer || area==='editor'&&view==='editor')) {setView('continue');return;}
      if(buffer?.path.startsWith('manuscript/'))setView('editor');
      else if(lastReadChapter.current && project.files.some(file=>file.path===lastReadChapter.current)) void openFile(lastReadChapter.current);
      else returnToChapter();
      return;
    }
    if(next==='planning'){
      if(buffer?.path.startsWith('planning/'))setView('planning');
      else void openStoryPlan();
      return;
    }
    if(next==='agents'||next==='comments'){
      // The sidebar belongs to the open buffer. Never imply that it follows
      // the homepage's chapter selector before the author opens that chapter.
      if(view==='continue' && buffer)setView(buffer.path.startsWith('manuscript/')?'editor':'planning');
      setRightOpen(true);setRightTab(next);return;
    }
    setView(next);
  };
  const prepareTask=async(task:CreativeTask)=>{
    const plan=prepareTaskAction(project,task);
    if(plan.action==='relink'){
      selectNavigation('tasks');
      setNotice({kind:'info',text:'原稿已移走。请在任务中重新关联文件，或从作品库的回收站恢复。'});
      return;
    }
    const prior=!revisedPlan(task)&&task.latestRunId?project.agentTasks.find(row=>row.id===task.latestRunId):undefined;
    if(prior && prior.role==='writer' && !prior.retiredScope && prior.state!=='completed' && (prior.passage || prior.keepPassages?.length || prior.authorReviewId || prior.readingRef)) {
      await continueRun(prior,true);return;
    }
    if(plan.action==='submission'){setSubmissionOpen(true);return;}
    if(plan.action==='plan'){await openStoryPlan();return;}
    if(plan.path && !await openFile(plan.path))return;
    if(plan.action==='review'){selectNavigation('review');return;}
    if(plan.notice)setNotice({kind:'info',text:plan.notice});
    openAgent(plan.preset.role,plan.preset.objective,undefined,plan.preset);
  };
  const analyzeManuscript=async(role:'canon-keeper'|'style-coach'='canon-keeper',item?:StoryFact,requested?:string)=>{
    const chapters=project.files.filter(file=>file.category==='manuscript'&&file.bodyCharacters);
    const target=requested?chapters.find(file=>file.path===requested):
      chapters.find(file=>file.path===lastReadChapter.current)??chapters.at(-1);
    if(!target){setNotice({kind:'info',text:'先写下一段正文，再回来查看写作建议。'});return;}
    if(!await openFile(target.path))return;
    if(role==='style-coach'){openAgent(role,'');return;}
    if(item){
      const {readPaths,objective}=prepareFactCheck(item,target.path,project.files);
      openAgent('canon-keeper',objective,undefined,{readPaths});return;
    }
    openAgent('canon-keeper','从已写正文找出对下一章有用的人物状态、知情范围、时间线和未兑现的承诺。标明疑点，保留有意留白。');
  };
  const traceEvidence=async(target:EvidenceTarget,sidebar?:FeedbackPosition)=>{
    const epoch=projectSession.epoch;
    const editorPath=documents.current?.path;
    if(!await openFile(target.filePath)||epoch!==projectSession.epoch)return;
    const current=documents.current;
    if(!current || current.path!==target.filePath)return;
    setPreview(false);
    setRightOpen(false);
    setStoryReturn(undefined);
    setEvidenceReturn({...evidenceBack(target),editorPath,sidebar});
    try {
      setLocate(locateEvidence(target,current));
    } catch (error) {
      setNotice({kind:'info',text:errorMessage(error)});
    }
  };
  const returnFromEvidence=async(mark:EvidenceReturn)=>{
    const current=documents.current;
    if(!current || current.path!==mark.filePath || projectSession.switching)return;
    if(current.composing){setNotice({kind:'info',text:'请先完成选字，再返回审阅处。'});return;}
    // The evidence, the chapter in the review selector and the author's
    // last editor can be three different files. Restore each independently.
    const previous=mark.editorPath;
    if(previous && previous!==current.path){
      const owner=projectSession.epoch;
      if(project.files.some(row=>row.path===previous&&!row.unreadable)){
        if(!await openFile(previous) || projectSession.epoch!==owner || documents.current?.path!==previous)return;
      } else setNotice({kind:'info',text:'原来打开的稿件已移动或不可读，已返回审阅记录。'});
    }
    if(mark.sidebar && documents.current?.path===previous){
      setEvidenceReturn(undefined);
      setRightOpen(true);
      setRightTab('comments');
      setCommentTarget({id:mark.sidebar.id,nonce:Date.now(),resume:mark.sidebar});
      return;
    }
    setResumeEvidence(mark);
    selectNavigation('review');
  };
  const followReading:FollowReading=async(source,prepare,run)=>{
    const file=await openFile(source.filePath);
    if(!file)return;
    const current=documents.current;
    if(!current||current.path!==source.filePath||current.diskHash!==source.hash||current.content!==current.savedContent||
      current.content.slice(source.start,source.end)!==source.quote){
      setNotice({kind:'info',text:'稿件有变化，请重新核对原句。'});return;
    }
    if(!prepare){
      setLocate({path:source.filePath,quote:source.quote,start:source.start,end:source.end});
      return;
    }
    if(!run||!project)return;
    const choice={draft:current,finding:prepare,run};
    if(!currentChoice(choice,current,project.files)){
      setNotice({kind:'info',text:'稿件或参考已有变化，请在当前版本重新核对。'});return;
    }
    if(prepare.category==='structure'){setReadingChoice(choice);return;}
    const {objective,preset}=prepareReadingChange(choice,false);
    setLocate({path:source.filePath,quote:source.quote,start:source.start,end:source.end,keepFocus:true});
    openAgent('writer',objective,undefined,preset);
  };
  const chooseReadingChange=(action:'omit'|'quote'|'chapter')=>{
    if(!readingChoice||!project||projectSession.switching||writerOwnsCurrentBuffer||view!=='editor'||
      !currentChoice(readingChoice,documents.current,project.files))return false;
    if(action==='omit'){
      if(!adoptOmission(editorRef.current,readingChoice,documents.current,project.files))return false;
      setNotice({kind:'info',text:'已在正文删去引句，可撤销。请顺读接缝，旧审阅只供参考。'});
      const {filePath,start}=readingChoice.finding.sources[0];
      setLocate({path:filePath,quote:'',start,end:start,caretOnly:true});
    }else{
      const {objective,preset}=prepareReadingChange(readingChoice,action==='chapter');
      const source=readingChoice.finding.sources[0];
      setLocate({path:source.filePath,quote:source.quote,start:source.start,end:source.end,keepFocus:true});
      openAgent('writer',objective,undefined,preset);
    }
    setReadingChoice(undefined);
    return true;
  };
  const selectedText=(purpose:'read'|'writer'|'note'|'practice'='writer')=>
    selectedPassage(documents,editorRef,purpose,text=>setNotice({kind:'info',text}));
  const practiceWriting=async()=>{
    const source=documents.current;
    if(!source || !project || !sameDocumentScope(source,viewScope(project)) ||
       !project.files.some(f=>f.category==='manuscript' && f.path===source.path))return;
    const selected=await selectedText('practice');
    if(!selected || projectSession.switching || !projectSession.owns(project) ||
       !sameDraft(documents.current,source))return;
    talk({owner:bookKey,chapter:source.path,practice:{source,quote:selected.quote}});
  };
  const goToMatch=async(hit:SearchResult|Mention)=>{
    const epoch=projectSession.epoch;
    const before=editorRef.current;
    if(documents.current?.composing||before?.composing||before?.compositionStarted){
      setNotice({kind:'info',text:'请先完成输入法选字，再定位原句。'});return;
    }
    const previous=!returnPoint&&buffer&&before?.dom.isConnected?{where:readingPosition(before),path:buffer.path}:undefined;
    const file=await openFile(hit.path);
    if(!file)return;
    if(previous)setReturnPoint(previous);
    if('hash' in hit){
      const current=documents.current;
      if(!current||current.path!==hit.path||current.content!==file.content||epoch!==projectSession.epoch)return;
      const hash=current.content===current.savedContent&&hit.hash===current.diskHash?current.diskHash:await sha256(current.content);
      if(!documents.current||documents.current.editorId!==current.editorId||epoch!==projectSession.epoch||
          !sameDocumentScope(documents.current,current)||documents.current.path!==hit.path||documents.current.content!==current.content)return;
      if(hash!==hit.hash||current.content.slice(hit.start,hit.end)!==hit.quote){
        setNotice({kind:'info',text:'查找以后这章有修改，请按当前稿重新核对。'});return;
      }
    }
    if(hit.quote&&hit.start!=null&&hit.end!=null)setLocate({path:hit.path,quote:hit.quote,start:hit.start,end:hit.end});
  };
  const selectForWriter=async(mode:WritingMode)=>{
    const passage=await selectedText();
    if(passage)openAgent('writer','',undefined,{mode,writePaths:[passage.filePath],passage});
  };
  const selfEdited = !observerRunning && !switching && !writerOwnsCurrentBuffer &&
    changedNote(commentTarget?.manual,buffer,comments);
  const originalReading = selfEdited ? originalComparison(selfEdited, project) : undefined;
  const commentActions: CommentActions = {
    explaining,explanationFailure, onCancelExplanation:cancelObserver,
    onSelect: async (comment, origin, manual) => {
      const epoch = projectSession.epoch;
      const editorPath=documents.current?.path;
      const target = comment.anchor;
      if (!await openFile(target.filePath) || epoch !== projectSession.epoch) return;
      const current=documents.current;
      if(!current||current.path!==target.filePath)return;
      setPreview(false);setFocusMode(false);
      if (origin) {
        setStoryReturn(undefined);
        setEvidenceReturn({ ...origin, filePath: target.filePath,editorPath });
      }
      setRightOpen(true); setRightTab('comments');
      setCommentTarget({id:comment.id,nonce:Date.now(),manual:beginChange(comment,current,origin,manual)});
      setLocate(commentLocation(target,current,comment.pastRecheck?.quote).location);
    },
    recheckTime,
    onRecheck: async chosen=>{
      const primary=chosen[0]?.anchor.filePath;
      if(!primary||chosen.some(note=>note.anchor.filePath!==primary))throw new Error('请选择同一章的意见。');
      if(primary!==documents.current?.path&&!await openFile(primary))throw new Error('请先保存当前稿，再复查所选章节。');
      await analyze('review',chosen.map(pinRecheck));
    },
    onFeedback: async (comment,action,reason) => {
      if (action === 'explain') {
        await explain(comment);
        return;
      }
      if (action === 'review') {
        if (comment.anchor.filePath !== documents.current?.path && !await openFile(comment.anchor.filePath)) return;
        await analyze(action,[pinRecheck(comment)]);
        return;
      }
      const receipt=await api.commentFeedback({commentId:comment.id,action,reason,expectedVersion:commentVersion(comment),expectedHash:comment.anchor.snapshotHash}, viewScope(project));
      await refresh();
      return receipt;
    },
    onRevise: async chosen => {
      const epoch = projectSession.epoch;
      const plan = revisionPlan(chosen, project.reviews ?? [], project.agentTasks);
      if (!await openFile(plan.writePaths[0])) return;
      if (epoch !== projectSession.epoch || projectSession.switching || documents.current?.path !== plan.writePaths[0]) return;
      const source = project.agentTasks.find(run=>run.id===plan.parentRunId && run.role==='writer');
      const linked = project.tasks.find(task=>task.id===source?.creativeTaskId && task.latestRunId===source?.id && !['completed','cancelled'].includes(task.status));
      openAgent('writer','',undefined,{...plan,revisionBasis:plan.objective,mode:'revise',creativeTaskId:linked?.id});
    }
  };
  const rightCommentCount = activeComments.length+localHints.length;
  const closeAssistant=()=>{
    setRightOpen(false);
    const editor=editorRef.current;
    if(editor?.dom.isConnected && ['editor','planning'].includes(view))editor.focus();
    else document.querySelector<HTMLElement>('[data-assistant-toggle]')?.focus();
  };
  const moveProjectFile = async (file: ProjectFile) => {
    if (buffer?.path === file.path && buffer.state !== 'saved') { setNotice({ kind: 'info', text: '当前文件还有未保存内容，请先保存再移动。' }); return; }
    const owner=projectSession.epoch;
    try {
      const hash=file.hash||(await api.readFile(file.path,viewScope(project))).hash;
      if (owner===projectSession.epoch && !projectSession.switching)
        setFileMove({...file,hash});
    } catch(error) { setNotice({kind:'error',text:errorMessage(error)}); }
  };

  const submitMoveFile = async (target: string) => {
    if (!fileMove) return;
    const from=fileMove.path;
    const scope=viewScope(project);
    const current=documents.current;
    if (current?.path===from && (current.state!=='saved'||current.diskHash!==fileMove.hash))throw new Error('稿件又有变化，请保存或刷新后重新选择文件。');
    const state=await api.moveFile({...scope,from,to:target,expectedHash:fileMove.hash});
    unsent.followMove(from,target);
    setProject(state);
    setFileMove(null);
    movePosition(positionKey(scope.projectRoot,scope.workId,from),positionKey(scope.projectRoot,scope.workId,target));
    if(lastReadChapter.current===from)lastReadChapter.current=target;
    setStoryReturn(mark=>mark?{...mark,filePath:mark.filePath===from?target:mark.filePath,through:mark.through===from?target:mark.through}:undefined);
    setEvidenceReturn(mark=>moveEvidenceReturn(mark,from,target));
    setReturnPoint(point=>point?.path===from?{...point,path:target}:point);
    setRestorePoint(point=>point?.path===from?{...point,path:target}:point);
    setAgentPreset(null);setLocate(undefined);setContextPack(null);setInspectRun(undefined);
    if(documents.followMove(scope,from,target,fileMove.hash)){
      void documents.refresh(target);
      requestAnimationFrame(()=>{
        const editor=editorRef.current;
        if(editor?.dom.isConnected && documents.current?.path===target && !document.querySelector('[aria-modal=true]'))editor.focus();
      });
    }
    setNotice({kind:'info',text:'已移到 '+target.split('/').slice(1).join(' / ')+'。正文和历史记录已保留。'});
  };

  return (
    <FileNames.Provider value={fileNames}>
    <WorkbenchFrame key={bookKey} appearance={settings.appearance} {...{showLeft,showRight,focusMode,browserPreview,switching}}>
      <WorkspaceNavigation {...{project,view,buffer,focusMode,showLeft,toggleLeft}} navigate={selectNavigation}
        openProjectHub={()=>void openProjectHub()}
        activateWork={id=>void changeProject(() => api.activateWork(id, viewScope(project)), true)}
        newWork={()=>setNewWork({ title: '', error: '', submitting: false })}
        search={{query,onChange:setQuery,focus:searchFocus,onChoose:goToMatch,onReplace:browserPreview?undefined:setReplacement}}
        tree={{onOpen:openFile,onCreate:createFile,onMove:moveProjectFile,onTrash:requestTrash}} />

      <main className="workspace">
        {view === 'continue' && <WritingHome pending={<UnsentHome store={unsent} onOpen={async row=>{
          const epoch=projectSession.epoch;
          if(row.path && row.path!==documents.current?.path && !await openFile(row.path))return;
          if(projectSession.switching||epoch!==projectSession.epoch||!unsent.snapshot().includes(row)||(row.path&&row.path!==documents.current?.path))return;
          openAgent(row.role,'',undefined,{recoverToken:row.token});
        }} activeFile={buffer?.path}/>} onHistory={openHistory} onOpen={openFile} openDraft={buffer} onRoutes={()=>selectNavigation('journey',true)} onPrepare={prepareTask}  refresh={refresh} onSubmission={()=>setSubmissionOpen(true)} project={project} onContinue={returnToChapter} onWriter={(note,target)=>void startWriting(note,target)}
          onTalk={window.ideas ? (chapter,revisit)=>talk({owner:bookKey,chapter,revisit}) : undefined}
          talking={discussion?.owner===bookKey}
          onStuck={target=>void exploreFromHome(target)}
          onNext={(from,note)=>{if(homeDestination(from)?.end===from)createFile('manuscript',{from,note});}}
          onObserver={toggleObserver} observerActive={observer.active} inline={settings.observer.mode==='manual'?'manual':settings.observer.inline} observerName={agents.find(item=>item.id===observerAdapter)?.name||observerAdapter}
          onOpinion={row=>{
            setResumeEvidence({desk:{id:row.id,control:'title',filter:row.version==='needs-review'?'verify':'current',query:'',limits:{},choices:new Map()}});
            selectNavigation('review');
          }}
          onReview={()=>selectNavigation('review')} onTasks={()=>selectNavigation('tasks')} onAssist={()=>selectNavigation('agents')} onCompare={setComparison}
          onRetry={record=>void continueRun(record,true)}/>}
        {view==='journey' && <DirectionPanel project={project} onInspect={()=>selectNavigation('agents')} onPlan={planWithAgent} onOpenPlan={openStoryPlan}
          onTalk={window.ideas ? direction=>talk({owner:bookKey,direction}) : undefined}
          onRefresh={refresh} onPrepare={prepareTask} onNext={()=>openAgent('navigator','考虑停笔处和未完成的事，给我下一个可以立刻动笔的选择。')}
          onStuck={()=>openAgent('architect','找出现在最难往下写的原因，比较几个能推进剧情的选择，说明各自的代价。')}
          onFollow={async(route,chapter)=>{
            if(!chapter||!project.files.some(item=>item.path===chapter&&item.category==='manuscript')){
              setNotice({kind:'info',text:'章节已移动，请重新选择这次要写的章节。'});return;
            }
            if(await openFile(chapter))openAgent('writer',nextScene(project,route),undefined,{mode:'continue',writePaths:[chapter]});
          }}/>}
        {(view === 'editor' || view === 'planning') && <EditorWorkspace key={buffer?.editorId} buffer={buffer}
          unreadable={inaccessible} onCopy={async()=>{
            if(!buffer)return;
            try{await api.copyText(buffer.content);setNotice({kind:'info',text:'已复制编辑器里的内容。请粘贴到安全位置保留。'});}
            catch{setNotice({kind:'error',text:'复制失败，请手动选择并复制。'});}
          }}
          onPractice={window.ideas ? practiceWriting : undefined}
          onAskSelection={()=>void askSelection()} prior={{select:()=>selectedText('read'),go:goToMatch,
            compare:window.ideas ? excerpts=>talk({owner:bookKey,chapter:buffer?.path,excerpts}) : undefined}}
          notes={{project,select:()=>selectedText('note'),saved:async(paid)=>{
            setNotice({kind:'info',text:paid?'已标为兑现，可从故事资料回看原文。':'已记入故事资料，可以继续写作。'});await refresh();
          }}}
          onCompare={lastChange?()=>setComparison(lastChange):undefined} onSelection={selectForWriter} onAssist={()=>selectNavigation('agents')}
          onBackToStory={storyReturn&&storyReturn.filePath===buffer?.path?()=>selectNavigation('story',true):undefined}
          onBackToReview={evidenceReturn&&evidenceReturn.filePath===buffer?.path?()=>void returnFromEvidence(evidenceReturn):undefined}
          manualRecheck={selfEdited ? { summary:selfEdited.summary,
            reference:originalReading && originalReading.earlierReference, run:()=>{
            if(!buffer || documents.current?.diskHash!==buffer.diskHash || !projectSession.owns(project) ||
              projectSession.switching || changedNote(commentTarget?.manual,documents.current,comments)!==selfEdited)return;
            void analyze('review',[pinRecheck(selfEdited)],undefined,undefined,originalReading ?? undefined);
          }}:undefined}
          onNew={()=>createFile('manuscript')} onComments={()=>selectNavigation('comments')} onReturn={goBack} comments={buffer && !buffer.conflict && buffer.content===buffer.savedContent ? activeComments.filter(comment => comment.anchor.snapshotHash===buffer.diskHash) : []} files={project.files} preview={preview} focusMode={focusMode} readOnly={switching || writerOwnsCurrentBuffer} onOpen={openFile} onChange={updateContent}
          onComposition={active=>{
            if(!buffer)return;
            documents.composition(buffer,active);
            if(!active&&!document.hasFocus()&&documents.current?.path===buffer.path&&sameDocumentScope(documents.current,buffer))
              protectOnBlur();
          }} onSave={save} onAnalyze={analyze} onRecovery={() => setRecoveryOpen(true)} onTogglePreview={() => setPreview((value) => !value)} onToggleFocus={() => setFocusMode((value) => !value)} onCreateEditor={(editor) => { editorRef.current = editor; }} />}
        {view === 'review' && <ReviewPanel key={bookKey} onNewChapter={()=>createFile('manuscript')} onTrace={traceEvidence} resumeEvidence={resumeEvidence} onResumed={()=>setResumeEvidence(undefined)}
          onReadPassage={async(run)=>{
          const path=run.scope[0];
          if (!await openFile(path)) return;
          const excerpt=run.readingExcerpt;
          const opened=documents.current;
          if (!opened || opened.path!==path || !excerpt) return;
          if (opened.diskHash!==run.snapshotHash || opened.content.slice(excerpt.start,excerpt.end)!==excerpt.quote) {
            setNotice({kind:'info',text:'原句已经变化，请按新稿重新选择。'});return;
          }
          setLocate({path,...excerpt});
        }} focusRun={reviewFocus?.id} onSubmission={()=>setSubmissionOpen(true)} project={project} currentFile={reviewFocus?.path||buffer?.path} settings={settings} agents={agents} adapter={observerAdapter} onAdapter={changeObserverAdapter} actions={commentActions} onCompare={setComparison} onRewrite={async(task,writer)=>{
          const primary=task.writePaths[0];
          if (!primary || !await openFile(primary)) throw new Error('还无法打开这份稿件。请检查保存状态和章节版本，写下的要求仍在这里。');
          const linked = writer&&!writer.retiredScope&&task.writePaths.every(path=>writer.writePaths?.includes(path))?
            project.tasks.find(t=>t.latestRunId===writer.id && t.id===writer.creativeTaskId && !['completed','cancelled'].includes(t.status)):undefined;
          const pending=unsent.edit(undefined,{path:primary,kind:'intent',role:'writer',mode:task.mode,text:task.description});
          openAgent('writer',task.description,undefined,{creativeTaskId:linked?.id,parentRunId:linked?writer?.id:undefined,
            pendingTextToken:pending?.token,mode:task.mode,writePaths:task.writePaths,authorReviewId:task.authorReviewId});
        }} onRun={panelReader(project,api,agents.find(item=>item.id===observerAdapter && item.available)?.id,
          ()=>documents.current,()=>projectSession.owns(project)?projectSession.epoch:undefined,
          ()=>setNotice({kind:'info',text:'当前版本与材料已有精读记录，沿用已有结论，未重复调用模型。'}))} onCancel={async (id) => { await api.cancelAgent(id); await refresh(); }} onOpen={openFile} onSettings={updateSettings} onConnection={()=>setModelDialog('connection')} onRefresh={refresh} />}
        {view === 'tasks' && <TasksPanel key={JSON.stringify(viewScope(project))} project={project} currentFile={buffer?.path} onRefresh={refresh} onOpen={openFile} onPrepare={prepareTask}
          onRetry={record=>void continueRun(record,true)} onReview={run=>{selectNavigation('review');setReviewFocus({id:run.id,path:run.changedFiles[0]});}} onRoutes={()=>selectNavigation('journey')}
          onInspect={record=>{setInspectRun({id:record.id,nonce:Date.now()});selectNavigation('agents');}}/>}
        {view === 'story' && <StoryPanel key={storyEntry?.nonce} initialRun={storyEntry?.runId} threadsThrough={storyEntry?.threadsThrough} currentChapter={lastReadChapter.current} unsavedChapter={buffer&&(buffer.composing||buffer.state!=='saved')?buffer.path:undefined} resume={storyReturn} onResumed={()=>setStoryReturn(undefined)}
          onAnalyze={(item,target)=>void analyzeManuscript('canon-keeper',item,target)} project={project} onRefresh={refresh}
          onLocate={async(path,quote,hash,offset,mark)=>{
            if(!hash)throw new Error('原句缺少版本信息，请重新指定原文。');
            const source=documents.current?.path===path?documents.current:undefined;
            const disk=source?undefined:await api.readFile(path,viewScope(project));
            const target={filePath:path,quote,hash,start:offset};
            // Keep the ledger in view if this citation no longer resolves.
            locateEvidence(target,source??{path,content:disk!.content,savedContent:disk!.content,diskHash:disk!.hash});
            if(!await openFile(path)||!documents.current)return;
            setEvidenceReturn(undefined);setStoryReturn(mark&&{...mark,filePath:path});
            setRightOpen(false);setPreview(false);
            try{setLocate(locateEvidence(target,documents.current));}
            catch(e){setNotice({kind:'info',text:errorMessage(e)});}
          }}/>}
        {view === 'git' && <GitPanel key={bookKey} onHistory={openHistory} project={project} onRefresh={refresh} />}
        {view === 'style' && <StylePanel key={bookKey} project={project} onCoach={()=>void analyzeManuscript('style-coach')}  onAgent={() => openAgent('memory-curator', '从我在这部作品中反复说明的取舍里，总结值得保留的写作偏好。')} />}
        {view === 'settings' && <SettingsPanel initialSection={settingsSection} project={project} settings={settings} onDetect={detectAgents} onChange={updateSettings} onGitPolicy={async (policy) => setProject(await api.updateGitPolicy(policy, viewScope(project)))} agents={agents} onProjectHub={() => void openProjectHub()} />}
        {view === 'help' && <HelpPanel onStory={()=>selectNavigation('story',true)} onImport={()=>void openProjectHub('import')} onStart={()=>selectNavigation('continue',true)}
          onSettings={()=>{selectNavigation('settings');setSettingsSection('写作与审阅');}} onReview={()=>selectNavigation('review')} location={project.root} onNewProject={() => void openProjectHub('create')} onOpenProject={() => void chooseAndOpen()} onOpenGit={() => selectNavigation('git')} onOpenStyle={() => selectNavigation('style',true)} />}
      </main>

      <AssistantPanel visible={showRight} active={rightTab} count={rightCommentCount} onChange={setRightTab} onClose={closeAssistant}
        pages={{
          comments: (<CommentsPanel key={buffer?.path} spot={selectedSpot??recentSpot} onAskSelection={id=>void askSelection(id)}
            emptyReading={currentReading && buffer && (buffer.state!=='saved'||buffer.conflict||buffer.composing||buffer.content!==buffer.savedContent)
              ? '这章有未保存的改动。已有精读记录只针对保存过的版本。' : currentReading}
            references={sideReferences} resume={selectedComment?.resume} onReference={traceEvidence} inline={settings.observer.mode==='manual'?'manual':settings.observer.inline}
            hints={localHints} onLocate={hint=>{if(buffer){setView('editor');setLocate({path:buffer.path,...hint,caretOnly:hint.quote.length>160});}}} comments={comments} target={selectedComment} {...commentActions}
            running={observerRunning} readingTask={readingTask} readingReport={readingReport} activeBatch={activeBatch}
            hasChapter={Boolean(buffer?.path.startsWith('manuscript/'))} canCancel={Boolean(observerTaskId||activeBatch)} canAnalyze={Boolean(buffer?.path.startsWith('manuscript/') && !buffer.composing && characters(buffer.content))}
            error={observerError} active={observer.active} count={observer.count} budget={observer.budget} agents={agents} adapter={observerAdapter}
            onConnection={()=>setModelDialog('connection')} onAdapter={changeObserverAdapter} onToggle={toggleObserver} onAnalyze={() => void analyze('manual')}
            onTryReading={lens=>void analyze('selection',undefined,undefined,lens)}
            onCancel={()=>void cancelObserver()} onBoundary={()=>void toggleBoundary()} onReview={()=>selectNavigation('review')}/>),
          agents: (<AssistPanel onOpenThreads={through => selectNavigation('story',true,undefined,through)} onCompareHistory={buffer && view==='editor' ? ()=>setRecoveryOpen(true) : undefined}
            onViewOpening={view==='continue' ? openHistory : undefined}
            onCompareTrial={buffer && view==='editor' && !buffer.conflict ? ref => {
              if (documents.current === buffer && buffer.path === ref.path) setRecoveryOpen(ref);
            } : undefined}
            changedSource={changedSource} unsent={unsent} onKeepLine={view==='editor'?()=>selectedText():undefined} onSubmission={()=>setSubmissionOpen(true)} onRead={followReading} inspect={inspectRun} key={buffer?.path} settings={settings}
          onSettings={() => setModelDialog('models')} onSave={save} onContinue={(record, retry) => void continueRun(record,retry)}
          onReview={() => selectNavigation('review')} onRoutes={() => selectNavigation('journey',true)} onStyle={()=>selectNavigation('style',true)} onStory={id=>selectNavigation('story',true,id)}
          onCompare={setComparison} onOpen={openFile} project={project} agents={agents} events={agentEvents} buffer={buffer} contextPack={contextPack} preset={agentPreset} onContext={setContextPack} preparingMaterials={!!contextPack&&contextPack.id===buildingPack}
          onSending={setSendingPack} onSent={id=>setContextPack(current=>current?.id===id?null:current)} onShowContext={() => setRightTab('context')} onRefresh={refresh} onReloadAgents={detectAgents} />),
          context: (<ContextPanel changedSource={changedSource} settings={settings} unsent={unsent} draftPath={buffer?.path} key={buffer?.path} pack={contextPack} facts={project.facts}
          sending={!!contextPack&&sendingPack===contextPack.id} onBuild={rebuildPack} onBack={()=>setRightTab('agents')}/>)
        }}
      />
      <WritingStatus {...{project,buffer,activeBufferFile,settings,observer,focusMode,view}} explaining={!!explaining} navigate={selectNavigation}
        discussion={discussion?.owner===bookKey && discussion.parked &&
          <button aria-live="polite" onClick={()=>talk({owner:bookKey})}>
            {{waiting:'回到讨论',reply:'查看讨论回复',check:'核对讨论结果'}[discussion.parked.state]}
          </button>}
        assistantBusy={assistantBusy} reviewBusy={observerRunning} hintCount={localHints.length}/>

      {replacement!==undefined && <Modal title="跨章替换" locked={replacementLocked} onClose={()=>setReplacement(undefined)}>
        <ReplacementForm project={project} initial={replacement} dirty={!!buffer&&buffer.state!=='saved'}
          onSave={async()=>projectSession.owns(project)&&await save()&&projectSession.owns(project)}
          onClose={()=>setReplacement(undefined)} onLock={lockReplacement}
          onChanged={async()=>{
            if(!projectSession.owns(project))return;
            if(documents.current)await documents.refresh(documents.current.path);
            await refresh();
          }}/>
      </Modal>}
      {inquiry && <PassageInquiry inquiry={inquiry} buffer={buffer} busy={observerRunning}
        adapter={agents.find(item=>item.id===observerAdapter&&item.available)?.name}
        error={askError} onSend={sendInquiry} onClose={cancelInquiry}/>}
      {modelDialog && <ModelDialog target={modelDialog} settings={settings} agents={agents}
        onDetect={detectAgents} onChange={updateSettings} onClose={()=>setModelDialog(undefined)}
        onSaved={()=>{setModelDialog(undefined);setNotice({kind:'info',text:'模型设置已保存。请在原任务核对后发起，未自动重试。'});}}/>}
      {fileCreate && <CreateFileDialog request={fileCreate} update={setFileCreate}
        submit={name=>void submitCreateFile(name)} close={()=>setFileCreate(null)}/>}
      {fileMove && <MoveDialog file={fileMove} project={project} onClose={()=>setFileMove(null)} onMove={submitMoveFile}/>}
      {newWork && <Modal title="添加系列作品" onClose={() => setNewWork(null)}><form onSubmit={async (event) => { event.preventDefault(); const title = String(new FormData(event.currentTarget).get('title') || '').trim(); if (!title || newWork.submitting) { if (!title) setNewWork({ ...newWork, error: '请输入作品名。' }); return; } setNewWork({ ...newWork, title, error: '', submitting: true }); try { if (await changeProject(() => api.addWork(title, viewScope(project)), true)) setNewWork(null); else setNewWork({ ...newWork, error: '请先处理当前稿件的未保存修改。', submitting: false }); } catch (error) { setNewWork((current) => current ? { ...current, error: errorMessage(error), submitting: false } : current); } }}><p className="modal-lead">各部的正文、任务、审阅和个人偏好分开保存。系列公共资料仍然共用，包括人物与世界、风格文件和研究资料。</p><label>作品名<input name="title" autoFocus value={newWork.title} onChange={(event) => setNewWork({ ...newWork, title: event.target.value, error: '' })} placeholder="例如：第二部 · 雨城回声" /></label>{newWork.error && <p className="form-error">{newWork.error}</p>}<div className="modal-actions"><button type="button" onClick={() => setNewWork(null)}>取消</button><button type="submit" className="primary" disabled={newWork.submitting}>{newWork.submitting ? '正在添加…' : '添加并切换'}</button></div></form></Modal>}
      {importDraft}
      {window.ideas && discussion?.owner===bookKey && <IdeaRoom key={bookKey} scope={viewScope(project)}
        api={window.ideas} name={project.manifest.title}
        parked={discussion.parked}
        location={discussionLocation(project,buffer,discussion.chapter)}
        onRetarget={discussion.practice || discussion.excerpts || discussion.revisit || discussion.direction ? undefined : next=>{
          if (!projectSession.owns(project)) return;
          const place=discussionLocation(project,documents.current,discussion.chapter);
          if (place.kind==='moved' && place.next===next)
            updateDiscussion(prev=>prev===discussion ? {...prev,chapter:next} : prev);
        }}
        onPark={parked=>updateDiscussion(prev=>prev?.owner===bookKey &&
          (parked.state==='waiting' || prev.parked?.id===parked.id) ? {...prev,parked} : prev)}
        direction={discussion.direction}
        excerpts={discussion.excerpts}
        practice={discussion.practice ? (sameDraft(buffer,discussion.practice.source) && !buffer?.composing
          ? discussion.practice.quote : null) : undefined}
        revisit={discussion.revisit}
        seed={discussion.seed || project.continueCard.goal?.description?.replace(/^让 Navigator 根据现有正文和计划提出建议。$/,'')}
        model={settings.agents.codexWriterModel}
        effort={['high','xhigh'].includes(settings.agents.writerReasoning)?'high':'medium'}
        shelf={{
          current:buffer && sameDocumentScope(buffer,viewScope(project)) ? buffer.path : undefined,
          chapters:project.files.filter(f=>f.category==='manuscript' && !f.unreadable && f.bodyCharacters!==0 &&
            editableFile(project.manifest,f.path)).map(f=>f.path),
          unsaved:buffer && (buffer.state!=='saved'||buffer.conflict||buffer.composing) ? buffer.path : undefined,
          version:path=>project.files.find(file=>file.path===path)?.hash,
          lengths:new Map(project.files.filter(f=>f.readingLength!==undefined).map(f=>[f.path,f.readingLength!])),
          find:async query=>{
            if(!projectSession.owns(project))throw Error('作品已切换，请重新查找。');
            const result=await api.findDiscussionPages(query,viewScope(project));
            if(!projectSession.owns(project))throw Error('作品已切换，请重新查找。');
            return result;
          },
          read:async path=>{
            if(!projectSession.owns(project))throw Error('作品已切换，请重新选择。');
            const file=await api.readFile(path,viewScope(project));
            if(!projectSession.owns(project))throw Error('作品已切换，请重新选择。');
            return file;
          },
        }}
        passage={!discussion.practice && buffer && !buffer.conflict && !buffer.composing && sameDocumentScope(buffer,viewScope(project)) &&
          project.files.some(f=>f.path===buffer.path && f.category==='manuscript') &&
          (!discussion.chapter || discussion.chapter===buffer.path) ? manuscriptBody(buffer.content).slice(-2800) : undefined}
        onClose={()=>talk(undefined)} onOwn={()=>returnToChapter(discussion.chapter)}
        onReread={async pair => {
          if (!projectSession.owns(project) || !project.files.some(f => f.category === 'manuscript' &&
              f.path === pair.path && !f.unreadable && editableFile(project.manifest, f.path)))
            throw Error('请选择本部作品里可以修改的章节。');
          const active = documents.current;
          if (active && (active.state !== 'saved' || active.composing || active.conflict ||
              active.content !== active.savedContent)) throw Error('编辑器里还有改动，请先核对并保存。');
          const current = await openHomeChapter(pair.path);
          if (!current || current.state !== 'saved' || current.diskHash !== pair.hash ||
              current.content !== current.savedContent) throw Error('原章已变化，请重新核对后再准备。');
          placePractice(pair, {path: current.path, hash: current.diskHash, content: current.content});
          const request = unsent.fromDiscussion(pair.path, practiceRequest(pair), 'reread');
          openAgent('writer', request.text, undefined, {
            writePaths: [pair.path], mode: 'reread', pendingTextToken: request.token,
          });
          talk(undefined);
        }}
        onPlan={async text=>{
          if(!projectSession.owns(project))return false;
          openAgent('architect',text,'work');
          return true;
        }}
        onPrepare={async(intent,packet,_mode,readings)=>{
          if(!projectSession.owns(project)) throw Error('作品已切换，请重新核对写作位置。');
          const place=discussionLocation(project,documents.current,discussion.chapter);
          if(place.kind==='moved') throw Error('写作位置已变，请核对要带到的章节。');
          if(place.kind==='empty') throw Error('先选“我先自己写”建立一章，再回来准备材料。');
          return !!await startWriting(intent,place.chapter,packet.text,readings);
        }}/>}
      {projectHub && <ProjectHubModal mode={projectHub} project={project} onMode={setProjectHub} onCreate={createBook} onOpen={async root => { setProjectHub(null); await chooseAndOpen(root); }} onReveal={() => void api.revealProjectFolder(viewScope(project)).catch(error=>setNotice({kind:'error',text:errorMessage(error)}))} onRestore={async (entry:TrashSummary) => {
        const next=await changeProject(()=>api.restoreTrash(entry.id,viewScope(project)),false,{});
        if(!next)throw new Error('先保存当前稿，或处理未解决的修改，再恢复。');
        setNotice({kind:'info',text:'已将“'+entry.title+'”恢复到原位置。'});
      }} onTrashRepository={() => setRepositoryTrashOpen(true)} onClose={() => setProjectHub(null)} />}
      {trashTarget && <TrashDialog project={project} target={trashTarget} unsentCount={unsent.snapshot().filter(row=>row.path&&within(trashTarget.path,row.path)).length} onClose={()=>setTrashTarget(null)}
        onTrash={async(confirmation,token)=>{
          const next=await changeProject(async()=>(await api.trashProjectItem({...trashTarget,confirmation,token},viewScope(project))).state,false,{moved:trashTarget.path,work:trashTarget.kind==='work'});
          if(!next)throw new Error('请先保存当前稿，或处理尚未解决的修改。');
          setNotice({kind:'info',text:'已移走“'+confirmation+'”。可在作品库的回收站中恢复。'});
        }}/>}
      {repositoryTrashOpen && <RepositoryTrashDialog title={project.manifest.title} root={project.root} onClose={() => setRepositoryTrashOpen(false)} onConfirm={async (confirmation) => { if(unsent.retention&&!await unsent.retention.beforeSwitch())throw new Error('已保留作品，请先处理未发送的文字。');await api.trashCurrentProject({ confirmation }, viewScope(project)); setRepositoryTrashOpen(false); setProjectHub(null); setProject(null); documents.reset(); setView('continue'); }} />}
      {readingChoice && <ReadingChoiceDialog choice={readingChoice}
        ready={view==='editor'&&!writerOwnsCurrentBuffer&&currentChoice(readingChoice,buffer,project.files)}
        choose={chooseReadingChange} close={()=>setReadingChoice(undefined)}/>}
      {comparison && <RoundComparison view={viewScope(project)} record={comparison} onClose={() => setComparison(null)} onRestore={async (file, hash, content) => {
        if (documents.current?.path !== file && !await openFile(file)) throw new Error('请先保存当前稿。');
        const current = documents.current;
        if (!current || current.path !== file || current.state !== 'saved' || current.diskHash !== hash || (await api.readFile(file,viewScope(project))).hash !== hash)
          throw new Error('当前稿件已经变化，未覆盖新的内容。');
        if (editingTask(project.agentTasks,file))
          throw new Error('助手正在写这一章，请等到交稿再恢复。');
        await documents.restore(current, content, 'round');
        setView('editor');
      }} />}
      {buffer?.conflict && <ConflictDialog buffer={buffer} onDraft={(content,composing)=>documents.mergeInput(buffer,content,composing)} onResolve={(content) => documents.resolve(buffer, content)} />}
      {submissionOpen && <SubmissionDialog project={project} refresh={refresh}
        onOpen={file=>void openFile(file)} onClose={()=>setSubmissionOpen(false)}
        onReview={()=>selectNavigation('review')} onStory={()=>selectNavigation('story',true)}/>}
      {buffer && !buffer.conflict && recoveryOpen && <RecoveryDialog key={bookKey + buffer.path} records={project.agentTasks}
        preselect={typeof recoveryOpen==='object'?recoveryOpen:undefined}
        buffer={buffer} locked={writerOwnsCurrentBuffer} onClose={() => setRecoveryOpen(false)}
        onRestore={async (baseline, content) => {
          await documents.restore(baseline, content, 'history');
          setNotice({kind:'info', text:'已恢复并保存。恢复前的稿件可以在本地历史里找回。'});
        }} />}
      {!notice && syncError && <div className="toast error">
        <span role="alert">暂时无法刷新这本书。{syncError}</span>
        <button onClick={()=>{setSyncError('');void refresh();}}>重试刷新</button>
        <button aria-label="关闭提示" onClick={()=>setSyncError('')}><X size={15}/></button>
      </div>}
      {notice && <div className={`toast ${notice.kind}`}><span role={notice.kind==='error'?'alert':'status'}>{notice.text}</span><button aria-label="关闭提示" onClick={() => setNotice(null)}><X size={15} /></button></div>}
    </WorkbenchFrame>
    </FileNames.Provider>
  );
}
