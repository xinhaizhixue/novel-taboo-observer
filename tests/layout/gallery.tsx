import { FileNames,bookFileNames } from '../../src/lib/file-names';
import { chapterSubtitle } from '../../src/shared/chapter-subtitle';
// Render real components from in-memory examples. Only local display toggles. No author actions,
// input simulation, native bridge, access to the installed app or project files.
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import { createBrowserWorkbench } from '../../src/browser-workbench';
import { feedbackExample } from '../../src/shared/author-decisions';
import { viewScope } from '../../src/shared/work-scope';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import type { BufferState } from '../../src/lib/document-session';
import { cssColour, scanReading } from '../../src/lib/readability';
import { readingFixture } from '../reading-fixture';
import {
  WorkbenchFrame,
  WorkspaceNavigation,
  WritingStatus,
  areaFor,
  singleSidebar,
  type View,
} from '../../src/components/WorkbenchFrame';
import { CreateFileDialog } from '../../src/components/CreateFileDialog';
import { prepareInquiry } from '../../src/lib/passage-inquiry';
import { PassageInquiry } from '../../src/components/PassageInquiry';
import { AssistantPanel, type RightTab } from '../../src/components/AssistantPanel';
import { StartBook, Welcome } from '../../src/components/Welcome';
import { EditorWorkspace } from '../../src/components/EditorWorkspace';
import { UnsentText } from '../../src/lib/unsent-text';
import { UnsentHome } from '../../src/components/UnsentDrawer';
import { WritingHome } from '../../src/components/WritingHome';
import { DirectionPanel } from '../../src/components/DirectionPanel';
import { StoryPanel } from '../../src/components/StoryPanel';
import { ReviewPanel } from '../../src/components/ReviewPanel';
import { IdeaRoom } from '../../src/components/IdeaRoom';
import type { IdeaState } from '../../src/shared/ideas';
import { TasksPanel } from '../../src/components/TasksPanel';
import { ModelDialog } from '../../src/components/AgentModelSettings';
import { RoundComparison } from '../../src/components/RoundComparison';
import { SettingsPanel, type SettingsSection } from '../../src/components/SettingsPanel';
import { HelpPanel } from '../../src/components/HelpPanel';
import { BackupLibrary } from '../../src/components/BackupLibrary';
import { GitPanel } from '../../src/components/GitPanel';
import { StylePanel } from '../../src/components/StylePanel';
import { ProjectHubModal, RepositoryTrashDialog, TrashDialog } from '../../src/components/LibraryDialogs';
import { AssistPanel } from '../../src/components/AssistPanel';
import { CommentsPanel } from '../../src/components/CommentsPanel';
import { ContextPanel } from '../../src/components/ContextPanel';
import { RecoveryDialog } from '../../src/components/RecoveryDialog';
import { ConflictDialog } from '../../src/components/ConflictDialog';
import { ReadingChoiceDialog } from '../../src/components/ReadingChoiceDialog';
import { AuthorRevisionDialog } from '../../src/components/AuthorRevisionDialog';
import { ReplacementReview } from '../../src/components/ReplacementReview';
import { ReplacementForm } from '../../src/components/ReplacementForm';
import { Modal } from '../../src/components/Modal';
import { MoveDialog } from '../../src/components/MoveDialog';
import { SubmissionDialog } from '../../src/components/SubmissionDialog';
import { scenes, signal, type Scene } from './scenes';
import '../../src/styles.css';
import '../../src/workspace.css';

const fail = (error: unknown) => console.info(signal + JSON.stringify({ error: String(error) }));
const idle = () => {};
const forbidden = (): never => {
  throw new Error('A layout example must not perform an author action.');
};
const query = new URLSearchParams(location.search);
const scene = query.get('scene') as Scene;
const night = query.get('night') === '1';
const later = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function render() {
  if (!scenes.includes(scene) || window.workbench) throw new Error('Unexpected environment');
  const fixture = createBrowserWorkbench();
  window.workbench = {
    ...fixture,
    platform: 'darwin',
    writeFile: forbidden,
    runAgent: forbidden,
    runObserver: forbidden,
    createProject: forbidden,
    gitCommit: forbidden,
    applyReplacement:forbidden,
    previewReplacement:forbidden,
    lastReplacement:async()=>scene==='replace-start'?{
      id:'local',find:'小春',replacement:'春霞',createdAt:'2026-01-02T00:00:00Z',
      paths:['manuscript/第一章.md'],count:8
    }:null,
    trashCurrentProject: forbidden,
    trashProjectItem: forbidden,
    restoreTrash: forbidden,
    updateSettings: forbidden,
    updateGitPolicy: forbidden,
    runVersions: async (_id, path, scope) => ({
      ...(await fixture.gitFileVersions(path, scope)),
      current: true,
      token: 'sample',
    }),
    listRecovery:
      scene === 'recovery'
        ? async (path) =>
            Array.from({ length: 19 }, (_, index) => ({
              id: 'sample' + index,
              path: typeof path === 'string' ? path : 'manuscript/第一章.md',
              contentHash: 'hash' + index,
              createdAt: '2026-10-01T05:30:00Z',
              reason: index % 2 ? 'save-failed' : 'after-writer',
              size: 1600,
            }))
        : fixture.listRecovery,
  };
  const seed = await fixture.openProject('in-memory');
  const project = await fixture.refreshProject(viewScope(seed));
  const settings = structuredClone(DEFAULT_SETTINGS),
    agents = await fixture.listAgents();
  const unavailable = scene === 'review-offline' || scene === 'connection-dialog';
  Object.assign(agents[0], {
    name: 'Codex',
    available: !unavailable,
    authenticated: !unavailable,
    reason: unavailable ? '尚未登录。请登录后点「重新检测」。' : undefined,
  });
  agents[1].reason = '请安装并登录 Claude Code，再重新检测。';
  const observer = { active: true, count: 12, budget: 40 };
  const file = project.files.find((item) => item.category === 'manuscript')!;
  if (scene === 'style-proposal' || scene === 'style-edit') {
    const source = await fixture.getAuthorProfile(viewScope(project));
    const at = '2026-11-12T04:13:01Z';
    const refs = [
      ['她把湿的那半边朝外。', '作者有意保留：读者可以自己看出她的用心。'],
      ['他在台阶上站了一会儿。', '接受建议：想留住这处停顿，删去交代他此刻心情的旁白。'],
    ];
    const template = project.comments[0];
    project.comments = refs.map(([quote, body], index) => ({
      ...template,
      id: 'choice' + index,
      status: index ? 'accepted' : 'intentional',
      anchor: { ...template.anchor, quote, filePath: file.path },
      messages: [
        { id: 'source' + index, body, source: 'author', intent: 'decision', hasReason: true, createdAt: at },
      ],
    }));
    window.workbench.getAuthorProfile = async () => ({
      ...source,
      rules: [
        {
          id: 'suggestion-example',
          proposedBy: 'read-only',
          category: 'voice',
          status: 'candidate',
          chapterKey: file.path,
          text: '在借伞一场中，保留两人开口前的犹豫，让动作先于解释。F1 与 F2 的取舍相同。',
          evidence: refs.map(([quote, body]) => file.path + ' · ' + quote + ' · ' + body),
          createdAt: at,
          updatedAt: at,
        },
      ],
    });
  }
  const draft = await fixture.readFile(file.path, viewScope(project));
  const buffer: BufferState = {
    ...viewScope(project),
    path: file.path,
    content: draft.content,
    savedContent: draft.content,
    diskHash: draft.hash,
    version: 1,
    state: 'saved',
  };
  file.hash = draft.hash;
  const catalogueExample = scene === 'assistant-scope' || scene === 'assistant-missing';
  const selectedRefs:string[] = [];
  if (catalogueExample) {
    // Directory metadata only. No project, manuscript or agent operation.
    for (let i=2;i<=1000;i++) {
      const name = '第'+i+'章.md';
      const reference = 'manuscript/'+name;
      const chosen = [7, 201, 853].includes(i);
      const empty = scene === 'assistant-missing' && i===201;
      if (chosen) selectedRefs.push(reference);
      project.files.push({...file, path:reference, name, hash:'layout-'+i,bodyCharacters:empty?0:1850,
          chapterSubtitle: empty ? undefined : i===7?'渡口':i===201?'回信':i===853?'没有盖章的信封':undefined});
      project.manuscriptStats.totalCharacters+=empty?0:1850;
      project.manuscriptStats.chapterCount++;
      if(!empty)project.manuscriptStats.draftedChapterCount++;
    }
  }
  if (scene === 'home-draft' || scene === 'backup-library') {
    file.modifiedAt = '2026-04-01T04:00:00Z';
    window.workbench.listRecovery = async () =>
      Array.from({ length: 60 }, (_, i) => ({
        id: 'example-' + i,
        path: i === 1 ? 'manuscript/第二卷/第098章 没有找到寄信人，也没有找到那天留下的纸条.md' : file.path,
        createdAt: '2026-11-02T10:00:00Z',
        reason: ['session-end', 'save-failed', 'before-writer', 'after-writer'][i % 4],
        contentHash: i === 2 ? draft.hash : 'lost-' + i,
        size: 1745,
      }));
  }
  const unsent = new UnsentText(
    {
      ...fixture,
      readUnsent: async () => ({
        revision: 'local',
        rows: [
          {
            role: 'writer',
            kind: 'intent',
            target: file.path,
            mode: 'rewrite',
            text: '这次只重写姑娘回答之前那两句。不要解释她为何不接那封信，雨伞和门口的台阶还要留着。',
          },
        ],
      }),
    },
    viewScope(project)
  );
  if (scene === 'assistant-unsent' || scene === 'home-unsent') {
    unsent.retain(project.files);
    await unsent.retention?.start();
  }
  const report = readingFixture([file.path], draft.hash, project.comments[0].anchor.quote);
  report.commentIds = project.comments.map((c) => c.id);
  report.status = 'findings';
  report.summary = '来信勾起对母亲的记忆，封口的印记让他迟疑。女孩第一句话的位置还可以想一想。';
  project.reviews = [report];
  if (scene === 'review-questions') {
    const reading = report.coldReading!.readings[0];
    const quote = '顾临川送完最后一单';
    reading.frictions.push({ quote, difficulty: '他把信送给谁了？', suggestion: '说明最后一单送的是别的东西。' });
    report.coldResolutions = [{
      filePath: file.path, quote, decision: 'dismiss', reason: '信是他送完货才看见的。',
      evidence: [{ filePath: file.path, quote: reading.quote }],
    }];
  }
  if (scene === 'review-impression') {
    const reading = report.coldReading!.readings[0];
    reading.understanding = '临收工才发现的信，收件人是自己。我想知道他为什么迟迟不拆。';
    Object.assign(reading.sceneTrace![0], {
      quote: '顾临川送完最后一单',
      placeAndPeople: '顾临川在车筐里发现了信，手里拿着信封。',
      readerInference: '我以为他正站在车旁避雨。光凭这些动作，还看不出他有没有下车。',
      immediateGoal: '弄清是谁寄来的。',
      actionAndResult: '他把信翻到背面，认出母亲的印记。',
      bridge: '从字迹想到母亲，动作慢了下来。',
    });
  }
  if (scene === 'review-old-proof') {
    Object.assign(project.comments[0], {
      status: 'accepted',
      version: 'historical',
      summary: '信封背面的印章是谁的？',
      anchor: { ...project.comments[0].anchor, quote: '封口处有个印记。' },
      messages: [{ id: 'sample', body: '接受建议', source: 'author', createdAt: '1' }],
      pastRecheck: {
        reportId: 'earlier',
        result: 'resolved',
        quote: '母亲生前刻坏的印章',
        reason: '印章的来历已经交代清楚，写信人仍可以留到后面。',
      },
    });
  }
  const writer = project.agentTasks[0];
  const reply=scene==='assistant-reply'||scene==='assistant-stale-reply';
  if(reply){
    Object.assign(writer,{role:'editor',state:'completed',objective:'还没拆开信，读者会想往下读吗？',
      onlyChapter:true,primaryFile:file.path,scope:[file.path],writePaths:[],readPaths:[],mode:undefined,
      changedFiles:[],finalMessage:'保留印章和他的犹豫。这里不必补出寄信人的姓名。',
      materialSummary:[{source:file.path,title:'当前稿',characters:draft.content.length,hash:scene==='assistant-reply'?draft.hash:'previous'}]});
  }
  const observing = scene === 'review-running' || scene === 'observer-sidebar' || scene === 'review-batch';
  if (observing) {
    report.status = 'running';
    if (scene === 'review-batch') {
      const current = [file.path, 'manuscript/第一卷/第二章 他迟迟没有拆开那封信.md'];
      report.batchId = 'sample';
      report.sources.push({ filePath: current[1], hash: 'sample' });
      report.scope = 'sequence';
      project.reviewProgress = { id: 'sample', status: 'running', total: 14, done: 3, gaps: 1, pauseAtBoundary:true, adapter:'codex', window:2, current };
      report.coldReading = undefined;
    }
    project.comments = [];
    project.agentTasks = [
      {
        ...writer,
        id: report.taskId,
        role: 'observer',
        observation: 'manual',
        state: 'running',
        startedAt: new Date(Date.now() - 75000).toISOString(),
        endedAt: undefined,
        changedFiles: [],
        objective: '精读正文',
        finalMessage: undefined,
      },
    ];
  }
  if (scene === 'home-retry') {
    const task = {
      ...project.tasks[0],
      id: 'consult',
      latestRunId: 'check-facts',
      status: 'blocked' as const,
      assignee: 'canon-keeper' as const,
      title: '顾临川看见信上的名字时，能知道是谁写的吗？',
    };
    project.tasks.push(task);
    project.agentTasks.push({
      ...writer,
      id: task.latestRunId,
      creativeTaskId: task.id,
      role: 'canon-keeper',
      state: 'failed',
      objective: task.title,
      changedFiles: [],
      writePaths: [],
      error: '等待回复超时。',
    });
  }
  if (scene === 'tasks-history') {
    project.tasks = [
      '回头检查一遍信封上的名字',
      '试读第一章，看看夜里送信这场戏',
      '校对前两章地名',
      '把这条街的来历记下来',
    ].map((title, index) => ({
      ...project.tasks[0],
      id: 'history-' + index,
      status: 'completed' as const,
      starter: undefined,
      assignee: 'author' as const,
      title,
      description: '',
      latestRunId: undefined,
    }));
  }
  if (scene === 'reading-notes' || scene === 'canon-notes') {
    const citation = (quote: string) => {
      const start = draft.content.indexOf(quote);
      if (start < 0) throw new Error('No such quote');
      return { filePath: file.path, hash: draft.hash, start, end: start + quote.length, quote };
    };
    Object.assign(writer, {
      role: 'style-coach',
      objective: '开头的口气合适吗？',
      writePaths: [],
      changedFiles: [],
      finalMessage: '送完最后一单，才发现筐里有信。这个“才”可以留下。',
    });
    writer.findings = [
      {
        basis: 'reading',
        category: 'voice',
        subject: '他到这时才有空看一眼车筐',
        observation: '雨一直在下，“才”把夜里送单的忙乱带到了车筐前。换成“突然”，会变成吓了一跳。',
        preserve: '把“才发现”留给收工的人。',
        sources: [citation('顾临川送完最后一单，才发现车筐里多了一封没有邮票的信。')],
      },
      {
        basis: 'reading',
        category: 'voice',
        subject: '墨迹和背后的人，哪一笔最让人起疑',
        observation: '雨天，信封已经软了，墨却像刚写。',
        sources: [citation('墨迹很新，像有人刚在他背后写完。')],
      },
    ];
    if (scene === 'canon-notes') {
      Object.assign(writer, {
        role: 'canon-keeper',
        objective: '他什么时候开始怀疑身后有人？',
        finalMessage: '起初他只看见信。看到墨迹时才起疑，仍不能断定有人跟在身后。',
      });
      writer.findings = [
        {
          basis: 'explicit',
          category: 'knowledge',
          when: '送完最后一单',
          subject: '顾临川',
          observation: '他这时才知道筐里有信。',
          sources: [citation('才发现车筐里多了一封没有邮票的信。')],
        },
        {
          basis: 'explicit',
          category: 'knowledge',
          when: '拿起信，看到墨迹时',
          subject: '顾临川',
          observation: '他能看见新写的字迹。',
          sources: [citation('墨迹很新')],
        },
        {
          basis: 'unknown',
          category: 'knowledge',
          when: '风吹过，街上仍然没有别的动静',
          subject: '写信的人',
          observation: '还不知道人是否仍在附近。',
          sources: [citation('像有人刚在他背后写完。')],
        },
      ];
    }
  }
  if (scene === 'writer-error' || scene === 'writer-running') {
    writer.state = scene === 'writer-error' ? 'failed' : 'running';
    writer.writePaths = [file.path];
    writer.changedFiles = [];
    writer.error =
      scene === 'writer-error' ? '当前账号无法使用选定的模型。请换一个可用模型后再重试。' : undefined;
    writer.startedAt = new Date(Date.now() - 15000).toISOString();
    writer.endedAt = scene === 'writer-error' ? new Date().toISOString() : undefined;
    writer.finalMessage = undefined;
  }
  if (scene === 'long-title') {
    const title = '留给雨夜的信'.repeat(8);
    project.manifest.title = title;
    file.path = buffer.path = 'manuscript/上卷/第十三章-' + title + '查无此人'.repeat(6) + '.md';
    file.name = file.path.split('/').at(-1)!;
    project.comments = [];
  }
  if(scene==='review-empty'){
    buffer.content=buffer.savedContent='# 第一章';
    file.bodyCharacters=0;
    project.manuscriptStats.draftedChapterCount=0;
    project.manuscriptStats.totalCharacters=0;
    project.comments=[];
    project.reviews=[];
    project.agentTasks=[];
    project.tasks=[];
  }
  if(scene==='review-history'){
    project.reviews=[report,...Array.from({length:12},(_,i)=>({...report,id:'previous-'+i,createdAt:'2000-01-0'+(9-i%9),completedAt:'2000-01-0'+(9-i%9)+'T12:30:00Z',stale:true,status:'clear' as const,commentIds:[],summary:'信封的雨痕和字迹之间留下的疑问可以继续，不急着明说寄信人。'}))];
    project.agentTasks=[0,1].map(i=>({...writer,id:'prior-'+i,role:'observer' as const,observation:'selection' as const,
      state:'completed' as const,scope:[file.path],snapshotHash:'older',changedFiles:[],readingQuestion:i?'信的主人能确定吗？':'从这句能看出他已经拆过信吗？',
      readingExcerpt:{start:1,end:10,quote:i?'他没带伞，身上却是干的。':'信封被雨淋得发软，'},finalMessage:i?'只能确定来人没带伞。还看不出信封上写的是谁的名字。':'他留意到信封的雨痕。纸张发软并不能证明封口已经打开。'}));
  }
  if(scene==='home-ending'){
    project.files=[file,{...file,path:'manuscript/第二章 一封发错的信.md',name:'第二章 一封发错的信.md',bodyCharacters:3840,hash:'chapter-2'}];
    file.bodyCharacters=180;
    project.continueCard.lastWritten=file.path;
    project.manuscriptStats.draftedChapterCount=2;
    project.manuscriptStats.totalCharacters=4020;
    project.manifest.works[0].nextNote='先写来取信的人。他没有带伞，身上却是干的。';
  }
  if (scene==='delivery-brief') {
    const intent='跟着顾临川收到这封信的动作走。别急着说信是谁寄来的，让读者留意到信封被雨淋透了，字迹却像刚写上去的。别人问他怎么了，他嘴上只说赶时间。留住他的口气，不替他解释。站台上催他上车的人没有看见信封，隔着车窗也听不清他的话。让两个人的误会只留在他们的动作里。\n最后一句留给他自己，别替读者总结。';
    Object.assign(writer,{creativeTaskId:'brief',objective:intent,changedFiles:[file.path],deliveryHashes:{[file.path]:draft.hash}});
    project.tasks=[{...project.tasks[0],id:'brief',status:'now',latestRunId:writer.id,links:[file.path]}];
    project.comments=[];
    report.status='clear';
    report.commentIds=[];
  }
  if (scene === 'spot-decision') {
    project.reviews = [];
    const source = project.comments[0];
    const anchor = { ...source.anchor, filePath: file.path, snapshotHash: draft.hash };
    project.comments = [{ ...source, taskId: 'spot', anchor, status: 'open', version: 'current' }];
    project.agentTasks = [
      {
        ...writer,
        id: 'spot',
        state: 'completed',
        role: 'observer',
        observation: 'selection',
        scope: [file.path],
        snapshotHash: draft.hash,
        checkedWriterId: writer.id,
        finalMessage: source.summary,
        readingExcerpt: anchor,
      },
    ];
  }
  if (scene === 'first') {
    project.comments = [];
    project.facts = [];
    project.reviews = [];
    project.tasks = [];
    project.agentTasks = [];
    project.proposals = [];
    project.manuscriptStats.draftedChapterCount = project.manuscriptStats.totalCharacters = 0;
    project.continueCard.importantComments = [];
    project.continueCard.focus = '';
    project.continueCard.next = [];
    file.bodyCharacters = 0;
    buffer.content = buffer.savedContent = '# 第一章';
    project.manifest.targetCharacters = 0;
  }
  if (scene === 'reader' || scene === 'selection-dark')
    settings.appearance = { ...settings.appearance, size: 28, theme: 'night' };
  if (night) settings.appearance.theme = 'night';
  const common = {
    project,
    onRefresh: forbidden,
    onOpen: forbidden,
    onAssist: forbidden,
    onPrepare: forbidden,
    onReview: forbidden,
    onCompare: forbidden,
    onRetry: forbidden,
    onRoutes: forbidden,
    onInspect: forbidden,
    onStuck: forbidden,
    onSubmission: forbidden,
    onStory: forbidden,
    onSettings: forbidden,
    onConnection: forbidden,
  };
  const actions = { onSelect: forbidden, onFeedback: forbidden, onRevise: forbidden };
  const review = (
    <ReviewPanel
      {...common}
      {...{ settings, agents, actions }}
      currentFile={file.path}
      adapter="codex"
      onAdapter={forbidden}
      onCancel={forbidden}
      onRewrite={forbidden}
      onReadPassage={forbidden}
      onRun={forbidden}
      onTrace={forbidden}
      resumeEvidence={
        scene === 'review-citation'
          ? { reportId: report.id, point: 'assessment-continuity-0' }
          : scene === 'feedback' || scene === 'review-old-proof'
          ? {
              desk: {
                id: project.comments[0].id,
                control: 'title',
                choices: new Map(),
                limits: {},
                query: '',
                filter: scene === 'review-old-proof' ? 'past' : 'current',
              },
            }
          : undefined
      }
    />
  );
  const welcome = <Welcome onOpen={forbidden} onCreate={forbidden} notice={null} />;
  const focusMode = scene === 'focus';
  const editor = (
    <EditorWorkspace
      {...common}
      {...{ buffer, focusMode }}
      comments={project.comments}
      files={project.files}
      preview={scene === 'reader'}
      readOnly={scene === 'writer-running'}
      unreadable={scene === 'unreadable'}
      onCopy={forbidden}
      onChange={idle}
      onSave={forbidden}
      onAnalyze={forbidden}
      onAskSelection={idle}
      onRecovery={forbidden}
      onTogglePreview={forbidden}
      onToggleFocus={forbidden}
      onCreateEditor={(view) => {
        // Initial selection in this in-memory layout fixture only.
        if (scene === 'selection-light' || scene === 'selection-dark') {
          const from = draft.content.indexOf('顾临川送完最后一单');
          if (from < 0) throw new Error('Selection sample has changed.');
          requestAnimationFrame(() => view.dispatch({ selection: { anchor: from, head: from + 9 } }));
        }
      }}
      prior={{ select: forbidden, go: forbidden }}
      notes={{ project, select: forbidden, saved: forbidden }}
      onComments={forbidden}
      onNew={forbidden}
      onSelection={forbidden}
    />
  );
  const selectionStart = draft.content.indexOf('顾临川送完最后一单');
  const samplePassage = (end: number) => ({
    filePath: file.path,
    hash: draft.hash,
    start: selectionStart,
    end,
    quote: draft.content.slice(selectionStart, end),
  });
  const decisions = ['接受建议：留住雨声，别解释女孩的心情。', '拒绝建议：不急着说明寄信人是谁。'].map(
    (body, i) => {
      const entry = {
        id: 'choice' + i,
        anchor: { filePath: file.path, quote: i ? '收件人却写着他的名字。' : '雨从傍晚下到午夜' },
        latestAuthorFeedback: { id: 'decision' + i, source: 'author', body },
      };
      return {
        id: 'source' + i,
        title: '作者取舍 ' + (i + 1) + ' · 第一章.md',
        kind: 'author-feedback',
        source: 'feedback://choice' + i + '/decision' + i,
        content: JSON.stringify({ recentAuthorFeedback: [entry] }),
        reason: '有理由的取舍',
        characters: feedbackExample(entry, i).text.length,
        included: i === 0,
      };
    }
  );
  const pages = {
    comments: (
      <CommentsPanel
        {...common}
        {...actions}
        comments={project.comments}
        running={observing}
        readingTask={observing ? project.agentTasks[0] : undefined}
        readingReport={observing ? report : undefined}
        agents={agents}
        inline="local"
        hasChapter
        canCancel={observing}
        canAnalyze
        error={null}
        {...observer}
        adapter="codex"
        onAdapter={forbidden}
        onToggle={forbidden}
        onAnalyze={forbidden}
        onCancel={forbidden}
      />
    ),
    agents: (
      <AssistPanel
        unsent={scene === 'assistant-unsent' ? unsent : undefined}
        {...common}
        {...{ settings, agents, buffer }}
        events={[]}
        contextPack={null}
        inspect={
          scene === 'writer-error' || scene === 'reading-notes' || scene === 'canon-notes'
            ? { id: writer.id, nonce: 1 }
            : undefined
        }
        preset={
          reply
            ? {nonce:4,role:'editor',objective:'如果把那句母亲失踪的交代挪到后面呢？',
               parentRunId:writer.id,onlyChapter:true,chapterReplyId:writer.id,readingDepth:'low'}
            : catalogueExample
            ? {nonce:7,role:'writer',mode:'rewrite',objective:'保留信封上的痕迹，换成他的视角。',writePaths:[file.path],readPaths:selectedRefs}
            : scene==='assistant-reselect'
            ? {nonce:9,role:'editor',objective:'母亲第二次回来时，是谁在替她开门？',onlyChapter:true,
               readingDepth:'low',reselectScope:true,writePaths:[],readPaths:[]}
            : scene==='assistant-chapter'
            ? {nonce:3,role:'editor',objective:'只读本章，这几句动作连得上吗？'}
            : scene==='assistant-advice'
            ? { nonce:2, role:'writer', mode:'continue', objective:'只读这一章，开头两个人的动作连得上吗？', writePaths:[file.path] }
            : scene === 'selection-dark'
            ? {
                nonce: 1,
                role: 'writer',
                mode: 'polish',
                objective: '让送信的动作顺一点。',
                passage: samplePassage(selectionStart + 9),
                writePaths: [file.path],
              }
            : null
        }
        onContext={idle}
        onShowContext={forbidden}
        onRead={forbidden}
        onSave={forbidden}
        onReloadAgents={forbidden}
        onContinue={forbidden}
      />
    ),
    context: (
      <ContextPanel
        settings={settings}
        pack={
          scene === 'decision-source'
            ? {
                id: 'choices',
                createdAt: '1',
                task: '提炼本书偏好',
                role: 'memory-curator',
                gaps: [],
                budget: 28000,
                characters: decisions[0].characters,
                previewed: true,
                items: decisions,
              }
            : scene === 'materials'
            ? {
                id: 'sample',
                createdAt: '1',
                task: '仅调整对白，保留来信后的停顿。',
                gaps: [],
                budget: 28000,
                characters: draft.content.length,
                items: [
                  {
                    id: 'sample',
                    title: '当前稿',
                    kind: 'current-buffer',
                    source: file.path,
                    content: draft.content,
                    reason: '本轮要修改的段落',
                    characters: draft.content.length,
                    included: true,
                  },
                ],
                role: 'writer',
                mode: 'dialogue',
                writePaths: [file.path],
                passage: samplePassage(draft.content.trimEnd().length),
                filePath: file.path,
                previewed: true,
                plan: {
                  intent: { adapterId: 'codex', completionCriteria: [] },
                  signature: 'example',
                  methods: [{ label: '调整对白' }],
                  version: '示例',
                  effort: 'medium',
                  criteria: ['只调整人物对白。'],
                },
                storyChoices: project.facts.map((f) => ({
                  id: f.id,
                  subject: f.subject,
                  statement: f.statement,
                })),
              }
            : null
        }
        onBuild={forbidden}
      />
    ),
  };
  const home = (
    <WritingHome
      pending={scene === 'home-unsent' ? <UnsentHome store={unsent} onOpen={forbidden} /> : undefined}
      {...common}
      observerActive
      onHistory={scene === 'home-draft' ? forbidden : undefined}
      inline="local"
      observerName="Codex"
      onContinue={forbidden}
      onWriter={forbidden}
      onNext={forbidden}
      onTasks={forbidden}
      onObserver={forbidden}
      refresh={forbidden}
    />
  );
  const screens: Partial<Record<Scene, [View, ReactNode]>> = {
    first: ['continue', home],
    home: ['continue', home],
    'home-retry': ['continue', home],
    'home-ending':['continue',home],
    'next-chapter':['continue',home],
    'home-draft': ['continue', home],
    'home-unsent': ['continue', home],
    'tasks-history': ['tasks', <TasksPanel {...common} currentFile={file.path} />],
    tasks: ['tasks', <TasksPanel {...common} currentFile={file.path} />],
    story: [
      'story',
      <StoryPanel {...common} onLocate={forbidden} currentChapter={file.path} onAnalyze={forbidden} />,
    ],
    directions: [
      'journey',
      <DirectionPanel
        {...common}
        onPlan={forbidden}
        onOpenPlan={forbidden}
        onNext={forbidden}
        onFollow={forbidden}
      />,
    ],
    style: ['style', <StylePanel {...common} onCoach={forbidden} onAgent={forbidden} />],
    review: ['review', review],
    'spot-decision': ['review', review],
    'delivery-brief': ['review', review],
    'review-history':['review',review],
    'review-empty':['review',review],
    'review-running': ['review', review],
    'review-batch': ['review', review],
    'review-citation': ['review', review],
    'review-impression': ['review', review],
    'review-questions': ['review', review],
    'review-old-proof': ['review', review],
    'author-return': ['review', review],
    versions: ['git', <GitPanel {...common} />],
    'backup-library': ['git', <GitPanel {...common} />],
    settings: [
      'settings',
      <SettingsPanel
        {...{ project, settings, agents }}
        onChange={forbidden}
        onDetect={forbidden}
        onProjectHub={forbidden}
        onGitPolicy={forbidden}
      />,
    ],
    help: [
      'help',
      <HelpPanel
        {...common}
        location={project.root}
        onStart={forbidden}
        onImport={forbidden}
        onNewProject={forbidden}
        onOpenProject={forbidden}
        onOpenGit={forbidden}
        onOpenStyle={forbidden}
      />,
    ],
  };
  screens['style-proposal'] = screens.style;
  screens['style-edit'] = screens.style;
  const preferences: Partial<Record<Scene, SettingsSection>> = {
    'settings-model': '模型与连接',
    'settings-save': '保存与版本',
    'settings-writing': '写作与审阅',
    'settings-advanced': '高级',
  };
  const startAt = preferences[scene];
  if (startAt)
    screens[scene] = [
      'settings',
      <SettingsPanel
        initialSection={startAt}
        {...{ project, settings, agents }}
        onChange={forbidden}
        onDetect={forbidden}
        onProjectHub={forbidden}
        onGitPolicy={forbidden}
      />,
    ];
  if (scene === 'feedback' || scene === 'review-offline') screens[scene] = ['review', review];
  const quote = '信封被雨淋得发软，';
  const startOfQuote = buffer.content.indexOf(quote);
  if (scene === 'reading-choice' && startOfQuote < 0) throw new Error('Missing quote in sample');
  const letter = '车筐里还有一封没送掉的信。';
  const ideas: IdeaState = {
    revision: 'sample',
    turns: [
      ['我只有最后一幕，前面怎么写？', letter + '他想带回去，又怕母亲看见。'],
      ['要是他自己写的呢？', '他看了一眼落款，去找那天收信的人。'],
      ['还是想看他回家吃饭。', letter + '我也想跟他回去看一看。'],
    ].map(([author, reply], index) => ({
      id: 'sample' + index, at: '2026-01-01T12:34:00Z', author, angle: 'talk',
      answer: { reply, clues: [{ kind: 'gap', text: '他怕母亲看见什么？' }] },
    })),
    pins: [{ id: 'p1', turn: 'sample0', source: 'reply', quote: letter, reason: '想看看他会不会拆开。',
      kind: 'love', scope: 'book', person: '', paused: false }],
  };
  const discussion = (
    <IdeaRoom scope={viewScope(project)} name="寄信人" model="model" effort="high"
      api={{ read: async () => ideas, change: forbidden, stop: forbidden }}
      onPlan={forbidden} onPrepare={forbidden} onOwn={forbidden} onClose={forbidden}
      passage="顾临川送完最后一单" shelf={{ chapters: [file.path], read: forbidden }} />
  );
  const dialog: Partial<Record<Scene, ReactNode>> = {
    'idea-discuss': discussion,
    'idea-notes': discussion,
    'idea-prepare': discussion,
    'next-chapter':scene==='next-chapter'?<CreateFileDialog request={{category:'manuscript',name:'第一卷/第十三章',submitting:false,epoch:1,error:'',continuation:{from:'manuscript/第一卷/第十二章.md',note:'从等信的人看见湿脚印开始，先别拆开信封。',carry:true}}} update={forbidden} submit={forbidden} close={forbidden}/>:null,
    'passage-inquiry': scene==='passage-inquiry'? <PassageInquiry
     inquiry={prepareInquiry(buffer,{filePath:file.path,hash:draft.hash,start:startOfQuote,end:startOfQuote+quote.length,quote},'读到这里时，会觉得这封信像是刚被人放进去的吗？')}
     buffer={buffer} busy={false} adapter="Codex CLI" onSend={forbidden} onClose={forbidden}/>:null,
    'reading-choice': (
      <ReadingChoiceDialog
        ready
        choose={forbidden}
        close={forbidden}
        choice={{
          draft: buffer,
          run: writer,
          finding: {
            basis: 'reading',
            subject: '转场',
            category: 'structure',
            observation: '信封的触感让读者稍停。',
            advice:
              '试着让上一段的信直接接到信上的名字。删掉信封受潮的触感，意外会来得快一点，也会少一分犹豫。',
            sources: [
              {
                filePath: buffer.path,
                quote,
                hash: buffer.diskHash,
                start: startOfQuote,
                end: startOfQuote + quote.length,
              },
            ],
          },
        }}
      />
    ),
    'model-dialog': (
      <ModelDialog
        target="models"
        {...{ settings, agents }}
        onDetect={forbidden}
        onChange={forbidden}
        onSaved={forbidden}
        onClose={forbidden}
      />
    ),
    'connection-dialog': (
      <ModelDialog
        target="connection"
        {...{ settings, agents }}
        onDetect={forbidden}
        onChange={forbidden}
        onSaved={forbidden}
        onClose={forbidden}
      />
    ),
    'trash-chapter': (
      <TrashDialog
        project={project}
        target={{ kind: 'chapter', path: file.path }}
        onClose={forbidden}
        onTrash={forbidden}
      />
    ),
    'trash-book': (
      <RepositoryTrashDialog
        title={project.manifest.title}
        root={project.root}
        onConfirm={forbidden}
        onClose={forbidden}
      />
    ),
    compare: (
      <RoundComparison record={writer} view={viewScope(project)} onRestore={forbidden} onClose={forbidden} />
    ),
    'backup-library': <BackupLibrary project={project} onHistory={forbidden} onClose={forbidden} />,
    recovery: <RecoveryDialog buffer={buffer} locked={false} onClose={forbidden} onRestore={forbidden} />,
    library: (
      <ProjectHubModal
        {...common}
        mode="home"
        onMode={forbidden}
        onCreate={forbidden}
        onReveal={forbidden}
        onRestore={forbidden}
        onTrashRepository={forbidden}
        onClose={forbidden}
      />
    ),
    'replace-start': <Modal title="跨章替换" onClose={forbidden}>
      <ReplacementForm initial="小春" project={project} dirty={false} onSave={forbidden} onChanged={forbidden} onLock={forbidden} onClose={forbidden}/>
    </Modal>,
    'replace-review': <Modal title="跨章替换" onClose={forbidden}>
      <div className="replace-book">
        <div className="replace-title">故乡的信 · 320 章</div>
        <ReplacementReview preview={{id:'sample',find:'小春',replacement:'春霞',scanned:320,skipped:[],chapters:[
          {path:'manuscript/第一卷/第一章 汽车站.md',hits:[
            {left:'车票背后写着一行小字：“给',right:'，到家以后拆。”',line:13},
            {left:'“',right:'，你还记得我吗？”',line:21},
          ]},
          {path:'manuscript/第二卷/第一章 一封没有寄出的信.md',hits:Array.from({length:21},(_,i)=>({left:'她只听见有人叫了一声“',right:'”，一转头，那人已经下了车。',line:21+i*13}))},
        ]}} pending={false} onApply={forbidden} onBack={forbidden}/>
      </div>
    </Modal>,
    move: <MoveDialog project={project} file={file} onClose={forbidden} onMove={forbidden} />,
    history: <RecoveryDialog buffer={buffer} locked={false} onClose={forbidden} onRestore={forbidden} />,
    'author-return': (
      <AuthorRevisionDialog project={project} reading={{ report }} prepare={forbidden} close={forbidden} />
    ),
    submission: <SubmissionDialog {...common} onClose={forbidden} />,
  };
  if (scene === 'compare-read') dialog[scene] = dialog.compare;
  if (scene.startsWith('conflict')) {
    const unreadable = scene === 'conflict-damaged';
    dialog[scene] = (
      <ConflictDialog
        buffer={{
          ...buffer,
          state: 'conflict',
          savedContent: '信靠在门框边。' + '\n\n' + '她没有动。',
          content: '信靠在门框边。' + '\n\n' + '她把信封沿着旧折痕叠了两次，塞进袖口。',
          unverifiedBase: scene === 'conflict-two',
          mergeDraft:
            scene === 'conflict-stale' || unreadable
              ? { comparedHash: 'previous', content: '风从门缝里进来，信封擦着她的鞋尖，掉在石阶下。' }
              : undefined,
          conflict: {
            actualHash: unreadable ? 'unreadable' : 'changed',
            diskContent: unreadable ? '' : '信靠在门框边。' + '\n\n' + '她看着门外，没去捡。',
          },
        }}
        onDraft={forbidden}
        onResolve={forbidden}
      />
    );
  }
  const [view, body] = screens[scene] ?? ['editor', editor];
  const side: Partial<Record<Scene, RightTab>> = {
    comments: 'comments',
    'observer-sidebar': 'comments',
    assistant: 'agents',
    'assistant-unsent': 'agents',
    'assistant-advice': 'agents',
    'assistant-scope':'agents',
    'assistant-missing':'agents',
    'assistant-reselect': 'agents',
    'assistant-chapter': 'agents',
    'assistant-reply':'agents',
    'assistant-stale-reply':'agents',
    'reading-notes': 'agents',
    'canon-notes': 'agents',
    references: 'context',
    materials: 'context',
    'decision-source': 'context',
    'writer-running': 'agents',
    'writer-error': 'agents',
    'model-dialog': 'agents',
    'selection-dark': 'agents',
  };
  const showRight = !!side[scene];
  const showLeft =
    !focusMode && !(showRight && singleSidebar(innerWidth)) && ['editor', 'story'].includes(areaFor(view));
  const frame = { focusMode, showRight, showLeft };
  if (!file.unreadable) file.chapterSubtitle=chapterSubtitle(file.path,buffer.content);
  const book = (
    <FileNames.Provider value={bookFileNames(project.files)}>
    <WorkbenchFrame {...frame} appearance={settings.appearance}>
      <WorkspaceNavigation
        {...{ project, view, buffer, focusMode, showLeft }}
        navigate={forbidden}
        openProjectHub={forbidden}
        toggleLeft={forbidden}
        newWork={forbidden}
        activateWork={forbidden}
        tree={{ onCreate: forbidden, onOpen: forbidden, onMove: forbidden, onTrash: forbidden }}
        search={{ query: '', focus: 0, onChange: forbidden, onChoose: forbidden, onReplace: forbidden }}
      />
      <main className="workspace">{body}</main>
      <AssistantPanel
        visible={showRight}
        active={side[scene] ?? 'comments'}
        count={project.comments.length}
        onClose={forbidden}
        onChange={forbidden}
        pages={pages}
      />
      <WritingStatus
        {...{ project, view, buffer, focusMode, settings, observer }}
        activeBufferFile={file}
        assistantBusy={scene === 'writer-running'}
        reviewBusy={observing}
        hintCount={0}
        navigate={forbidden}
      />
      {dialog[scene]}
    </WorkbenchFrame>
    </FileNames.Provider>
  );
  const start = scene === 'import' || scene === 'new-book' || scene === 'legacy-import';
  const legacy =
    scene === 'legacy-import'
      ? {
          id: 'preview',
          title: '寄信人',
          parts: [],
          warnings: ['信笺残件.txt · 文字无法完整读取。请保留原件，另存为 UTF-8 再试。'],
          files: [
            {
              name: '第001章 车筐里的信.txt',
              characters: 2183,
              readings: [
                { encoding: 'big5' as const, characters: 2183, sample: '第一章 車筐裡的信' },
                { encoding: 'gb18030' as const, characters: 2183, sample: '材徹' },
              ],
            },
            {
              name: '第一卷/第002章 归还的信.txt',
              characters: 3901,
              readings: [
                { encoding: 'gb18030' as const, characters: 3901, sample: '第二章 归还的信' },
                { encoding: 'big5' as const, characters: 3901, sample: '瓣毃' },
              ],
            },
            ...Array.from({ length: 100 }, (_, i) => ({
              name: '第一卷/第' + (i + 3) + '章.md',
              characters: 3500,
            })),
          ],
        }
      : undefined;
  const tree =
    scene === 'welcome' || start ? (
      <>
        {welcome}
        {start && (
          <StartBook
            initial={legacy}
            mode={scene === 'new-book' ? 'create' : 'import'}
            onClose={forbidden}
            onCreate={forbidden}
          />
        )}
      </>
    ) : (
      book
    );
  createRoot(document.getElementById('root')!, { onUncaughtError: fail }).render(tree);
  await later();
  await later();
  const expected: Partial<Record<Scene, string>> = {
    'style-proposal': '.style-evidence .disclosure-trigger',
    'style-edit': '.style-rule footer button',
    'home-retry': '.home-retry',
    'home-ending':'.home-positions [aria-pressed=true]',
    'next-chapter':'.next-note input:checked',
    'home-draft': '.draft-reminder button',
    'backup-library': '.backup-browser [data-backup]',
    'reading-notes': '.source-readings button[aria-expanded=false]',
    'canon-notes': '.source-readings button[aria-expanded=false] .reading-moment',
    'tasks-history': '.task-section button[aria-expanded=true]',
    'legacy-import': '.import-preview .import-batch',
    versions: '.diff-toolbar',
    feedback: '.feedback-desk',
    'review-impression': '.review-scene-map > .disclosure-trigger',
    'review-questions': '.review-questions > .disclosure-trigger',
    'idea-discuss': '.idea-log [data-turn="sample2"]',
    'idea-notes': '.idea-log [data-turn="sample2"]',
    'idea-prepare': '.idea-log [data-turn="sample2"]',
    'review-old-proof': '.feedback-desk .past-proof > .disclosure-trigger',
    compare: '.round-changes',
    'compare-read': '.round-read',
    'decision-source': '.context-panel .material-notice',
    recovery: '.recovery-list button',
    'trash-chapter': '[role=dialog] input',
    'model-dialog': '.agent-model-settings input',
    'reading-choice': '.trial-reading mark',
    'passage-inquiry':'.passage-inquiry .modal-actions button.primary',
    'delivery-brief':'.delivery-brief .disclosure-trigger',
    'review-history':'.review-switch button[aria-controls]',
    'review-empty':'.review-compose .text-action',
    'assistant-advice':'.intent-warning button',
    'assistant-scope':'.reference-picker>button',
    'assistant-missing':'.material-notice[role=alert]',
    'assistant-reselect':'.chapter-only-choice input:checked:disabled',
    'assistant-chapter':'.chapter-only-choice input:checked',
    'assistant-reply':'.chapter-reply .disclosure-trigger',
    'assistant-stale-reply':'.material-notice[role=status]',
    'writer-running': '.agent-lock',
    'writer-error': '.agent-pinned .form-error',
    materials: '.context-methods',
    'replace-review':'.replace-hit',
    'replace-start':'.replace-previous',
    reader: '.markdown-preview',
    'selection-light': '.selection-tools .prior-open',
    'selection-dark': '.selection-tools .prior-open',
    'review-offline': '.review-compose button.primary:disabled',
    'review-running': '.review-active-task .reading-progress small',
    'review-batch': '.review-active-task .reading-progress small',
    'review-citation': '.review-assessments .disclosure .disclosure-trigger[aria-expanded=true]',
    'observer-sidebar': '.comments-panel .reading-progress small',
    conflict: '.merge-conflict-card',
    'conflict-two': '.merge-columns',
    'conflict-stale': '.merge-previous',
    'conflict-damaged': '.merge-editor[readonly]',
  };
  if (scene.startsWith('conflict')) {
    const panel = document.querySelector('.merge-footer');
    const box = panel?.getBoundingClientRect();
    if (
      !box ||
      box.bottom > innerHeight ||
      box.top < 0 ||
      !panel?.contains(document.elementFromPoint(box.left + 8, box.top + 8))
    ) {
      throw new Error('The actions for resolving a conflict must be visible.');
    }
  }
  const selector = expected[scene];
  if (selector) {
    const end = performance.now() + 4000;
    while (!document.querySelector(selector)) {
      if (performance.now() > end)
        throw new Error(
          'Missing ' +
            selector +
            ' · editor ' +
            document.querySelectorAll('.cm-content').length +
            ' · tools ' +
            document.querySelectorAll('.selection-tools').length
        );
      await later();
    }
  }
  if (scene === 'settings-model' || scene === 'model-dialog') {
    const panel = document.querySelector<HTMLElement>('.agent-model-settings')!;
    const triggers = panel.querySelectorAll<HTMLButtonElement>('.model-row .choice-trigger');
    if (triggers.length !== 2) throw new Error('模型推理强度选择缺失');
    for (const trigger of triggers) {
      trigger.click();
      await later();
      const menu = panel.querySelector<HTMLElement>('.choice-options')!;
      const row = trigger.closest('.model-row')!;
      const next = row.nextElementSibling!;
      if (menu.getBoundingClientRect().bottom > next.getBoundingClientRect().top + 1)
        throw new Error('推理选项和下一行互相遮挡 ' + scene + ' ' + trigger.getAttribute('aria-label'));
      for (const option of menu.querySelectorAll<HTMLButtonElement>('[role=option]')) {
        option.scrollIntoView({block:'nearest'});
        await later();
        const {left,top,width,height} = option.getBoundingClientRect();
        if (!option.contains(document.elementFromPoint(left + width / 2, top + height / 2)))
          throw new Error('推理选项被遮挡 ' + scene + ' ' + option.textContent);
      }
      trigger.click();
      await later();
    }
  }
  if(scene==='assistant-scope'){
    document.querySelector<HTMLButtonElement>('.reference-picker>button')!.click();
    await later();
    const toggle = document.querySelector<HTMLButtonElement>('.reference-picker .chapter-filter-state button')!;
    toggle.click();
    await later();
    const rows=Array.from(document.querySelectorAll<HTMLLabelElement>('.reference-picker label'));
    if(rows.length!==3 || rows.some((row,i)=>row.title!==selectedRefs[i] || !row.querySelector<HTMLInputElement>('input')?.checked))
      throw new Error('The selected chapters must remain visible in their original order.');
    if(!rows[2].textContent?.includes('没有盖章的信封'))throw new Error('No subtitle in reference list');
    toggle.scrollIntoView({block:'center'});
    await later();
  }
  if (scene==='assistant-missing' && !document.querySelector('.run-agent[disabled]'))
    throw new Error('Missing selected chapter must prevent a send');
  if (scene.startsWith('idea-')) {
    await later();
    const panel = document.querySelector<HTMLElement>('.idea-room')!;
    const nav = panel.querySelector<HTMLElement>('nav')!.getBoundingClientRect();
    const search = panel.querySelector<HTMLElement>('input[type=search]')!.getBoundingClientRect();
    const header = panel.closest('.modal')!.querySelector('header')!.getBoundingClientRect();
    const latest = panel.querySelector<HTMLElement>('[data-turn="sample2"]')!.getBoundingClientRect();
    const visible = panel.querySelector<HTMLElement>('.idea-log')!.getBoundingClientRect();
    const send = panel.querySelector<HTMLButtonElement>('.idea-compose .primary')!.getBoundingClientRect();
    const compose = panel.querySelector<HTMLElement>('.idea-compose')!.getBoundingClientRect();
    if (nav.top < header.bottom - 1 || search.top < nav.bottom || send.bottom > Math.min(compose.bottom, innerHeight)
      || latest.top >= visible.bottom || latest.bottom <= visible.top)
      throw new Error('Discussion must keep the tabs, search, latest turn and send in view · ' + JSON.stringify({
        header: header.bottom, nav: [nav.top, nav.bottom], search: search.top, send: send.bottom,
        compose: compose.bottom, latest: [latest.top, latest.bottom], visible: [visible.top, visible.bottom],
      }));
  }
  if (scene === 'idea-notes' || scene === 'idea-prepare') {
    const notes = scene === 'idea-notes';
    const tabs = document.querySelectorAll<HTMLButtonElement>('.idea-room nav button');
    tabs[notes ? 1 : 2].click();
    await later();
    const content = document.querySelector<HTMLElement>(notes ? '.idea-again' : '.idea-write .idea-preview');
    if (!content?.offsetWidth) throw new Error('Missing ' + scene);
    if (!notes) {
      const panel = document.querySelector<HTMLElement>('.idea-write')!;
      const buttons = document.querySelector<HTMLElement>('.idea-actions')!;
      const actions = buttons.getBoundingClientRect();
      if (buttons.querySelectorAll('button').length !== 3 || actions.bottom > innerHeight
        || actions.top < panel.getBoundingClientRect().bottom - 1 || actions.height < 20)
        throw new Error('The writing options must stay visible below the preview');
      panel.scrollTop = panel.scrollHeight;
      await later();
      const end = panel.querySelector(':scope > fieldset > p:last-child')!.getBoundingClientRect();
      if (end.bottom > actions.top + 1 || end.height < 1)
        throw new Error('Unreachable end of preview · ' + JSON.stringify({
          height: panel.clientHeight, offset: panel.scrollTop, last: end.bottom, actions: actions.top,
        }));
      panel.scrollTop = 0;
      await later();
    }
  }
  if (scene === 'review-impression' || scene === 'review-questions' || scene === 'review-old-proof' || scene === 'assistant-reply') {
    const trigger = document.querySelector<HTMLButtonElement>(expected[scene]!)!;
    trigger.click();
    await later();
    const panel = document.getElementById(trigger.getAttribute('aria-controls')!);
    if (trigger.getAttribute('aria-expanded') !== 'true' || !panel?.offsetHeight || !panel.textContent?.trim())
      throw new Error('Could not read ' + scene + ' ' + JSON.stringify({
        connected: trigger.isConnected, expanded: trigger.getAttribute('aria-expanded'),
        hidden: trigger.closest('[hidden]')?.className ?? '', width: trigger.offsetWidth, label: trigger.textContent,
        panel: panel && [panel.hidden, panel.offsetHeight, panel.textContent?.slice(0,30)],
        filter: document.querySelector<HTMLSelectElement>('.feedback-desk select')?.value,
        group: trigger.closest('.past-feedback')?.querySelector('button')?.getAttribute('aria-expanded'),
      }));
    if (scene === 'review-questions') {
      const evidence = panel.querySelector<HTMLButtonElement>('article > .disclosure > button')!;
      evidence.click();
      await later();
      if (!panel.querySelector<HTMLElement>('[data-evidence="counter-0-0"]')?.offsetWidth)
        throw new Error('Missing supporting passage');
    }
    trigger.scrollIntoView({ block: scene === 'assistant-reply' ? 'center' : 'start' });
    await later();
  }
  if(scene==='replace-review'){
    const boxes=document.querySelectorAll<HTMLInputElement>('.replace-hit input');
    if(boxes.length!==20)throw new Error('Missing preview page');
    boxes[0].click();
    await later();
    const chosen=document.querySelector<HTMLInputElement>('.replace-list .replace-pick input')!;
    if(!chosen.indeterminate||!boxes[0].checked) throw new Error('Could not pick one excerpt');
  }
  if(scene==='materials'){
    const row=document.querySelector<HTMLButtonElement>('.context-material button.disclosure-trigger')!;
    const chosen=document.querySelector<HTMLInputElement>('.context-material input')!;
    row.focus();
    row.click();
    await later();
    const target=document.getElementById(row.getAttribute('aria-controls')!);
    const content=target?.querySelector('pre');
    if(row.getAttribute('aria-expanded')!=='true'||!target?.offsetHeight||!content?.textContent?.trim()||!chosen.checked||!chosen.disabled)
      throw new Error('First draft was not accessible '+JSON.stringify([row.isConnected, row.getAttribute('aria-expanded'),target?.offsetHeight,content?.textContent?.length,chosen.checked,chosen.disabled]));
    row.click();
    await later();
    if(row.getAttribute('aria-expanded')!=='false'||target.offsetHeight||!chosen.checked)throw new Error('Could not close original');
    document.querySelector('.context-panel')?.scrollTo({top:0});
    row.blur();
    await later();
  }
  if(scene==='review-history'){
    const trigger=document.querySelectorAll<HTMLButtonElement>('.review-switch button')[2]!;
    const container=document.getElementById(trigger.getAttribute('aria-controls')!);
    trigger.click();
    await later();
    const field=container?.querySelector<HTMLInputElement>('.report-pager input');
    if(!container?.isConnected || !field || !container.querySelector('.passage-reading')) throw new Error('History is not reachable');
    field.focus();
    field.scrollIntoView({block:'center'});
    await later();
  }
  if(scene==='delivery-brief'){
    const open=document.querySelector<HTMLButtonElement>('.delivery-brief .disclosure-trigger')!;
    open.click();
    await later();
    open.closest('.delivery-item')?.scrollIntoView({block:'center'});
    await later();
    if(!document.querySelector('.delivery-item .brief-original'))throw new Error('Missing author objective');
  }
  // Only expand local views of this in-memory rule. Do not submit a form.
  if (scene === 'spot-decision' || scene === 'assistant-unsent' || scene === 'home-unsent') {
    const selector =
      scene === 'spot-decision'
        ? '.spot-decisions .disclosure-trigger'
        : scene === 'assistant-unsent'
        ? '.unsent-choice > button'
        : '.unsent-home > button';
    const open = document.querySelector<HTMLButtonElement>(selector);
    if (!open) throw new Error('Missing disclosure ' + scene);
    open.click();
    if (scene === 'assistant-unsent') document.querySelector<HTMLDetailsElement>('.unsent-drawer')!.open = true;
    await later();
    open.scrollIntoView({ block: scene === 'home-unsent' ? 'center' : 'start' });
    await later();
    if (open.getAttribute('aria-expanded') !== 'true') throw new Error('Disclosure closed ' + scene);
  }
  if (scene === 'style-proposal') {
    document.querySelector<HTMLButtonElement>('.style-evidence .disclosure-trigger')!.click();
    await later();
    if (document.querySelectorAll('.style-evidence li').length !== 2) throw new Error('Missing sources');
  }
  if (scene === 'style-edit') {
    const edit = Array.from(document.querySelectorAll<HTMLButtonElement>('.style-rule footer button')).find(
      (item) => item.textContent === '整理建议'
    );
    if (!edit) throw new Error('Missing suggestion editor');
    edit.click();
    await later();
    if (!document.querySelector('[role="dialog"] textarea[name=text]')) throw new Error('Editor not visible');
  }
  if (scene === 'compare-read') {
    document.querySelector<HTMLButtonElement>('.round-read')!.click();
    await later();
    if (!document.querySelector('.round-changes mark')) throw new Error('Missing context highlight');
  }
  await document.fonts.ready;
  await Promise.all(Array.from(document.images, (img) => img.decode()));
  await later();
  if ((start || dialog[scene]) && !document.querySelector('[aria-modal=true]'))
    throw new Error('Dialog missing');
  if (scene === 'legacy-import') {
    document.querySelector('.import-batch')?.scrollIntoView({ block: 'center' });
    await later();
  }
  if (scene === 'assistant' && window.innerWidth === 850) {
    const header = document.querySelector<HTMLElement>('.editor-topbar')!;
    const heading = header.querySelector<HTMLElement>('h2')!;
    if (header.offsetHeight > 85 || heading.scrollWidth > heading.clientWidth + 1) {
      throw new Error(
        'The short chapter title must fit beside the writing tools at minimum width. ' +
          [header.offsetHeight, heading.scrollWidth, heading.clientWidth].join('/')
      );
    }
  }
  if (scene === 'assistant-scope' || scene === 'assistant-missing') {
    const controls = scene === 'assistant-scope'
      ? '.reference-picker .chapter-picker>button, .reference-picker input:checked'
      : '.material-notice button, .agent-run-actions button';
    const choices = document.querySelectorAll<HTMLElement>(controls);
    if(choices.length !== (scene === 'assistant-scope'?4:3)) throw new Error('Missing scope controls');
    for(const el of choices) {
      const rect = el.getBoundingClientRect();
      const x=rect.left+rect.width/2;
      for (const y of [rect.top+2,rect.bottom-2])
        if(!el.contains(document.elementFromPoint(x,y)))
          throw new Error('Scope or send control clipped at '+innerWidth+' '+el.outerHTML.slice(0,90)+' y '+y);
    }
  }
  const reportView = scanReading();
  // Dark text can pass contrast checks on a nearly white sidebar. Also
  // detect large bright surfaces beside the manuscript and in dialogs.
  const bright = new Set<string>();
  if (settings.appearance.theme === 'night') {
    if (!document.querySelector('.app[data-paper="night"]')) throw new Error('Missing night workspace');
    for (const el of document.querySelectorAll<HTMLElement>('body, body *')) {
      if (
        el.clientWidth < 100 ||
        el.clientHeight < 28 ||
        !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      )
        continue;
      const css = getComputedStyle(el);
      const rgb = cssColour(css.backgroundColor);
      if (rgb && rgb[3] > 0.85 && Math.min(...rgb.slice(0, 3)) >= 152)
        bright.add(
          el.tagName.toLowerCase() +
            '.' +
            Array.from(el.classList).slice(0, 2).join('.') +
            ' 夜读亮底 ' +
            css.backgroundColor
        );
    }
  }
  const unnamed = new Set<string>(),
    overflow = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>(
    'button,select,input,textarea,.app,.modal,.page,.panel-content'
  )) {
    if (
      el.closest('[inert],[hidden]') ||
      !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    )
      continue;
    const name = el.tagName.toLowerCase() + '.' + Array.from(el.classList).join('.');
    if (
      el.matches('input,button,select,textarea') &&
      !el.title &&
      !el.getAttribute('aria-label') &&
      !el.getAttribute('aria-labelledby') &&
      !el.closest('label') &&
      !('labels' in el && (el as HTMLInputElement).labels?.length) &&
      !el.textContent?.trim() &&
      !el.querySelector('img[alt]')
    )
      unnamed.add(name + ' 未命名');
    const css = getComputedStyle(el);
    if (
      !el.matches('input,textarea,select') &&
      el.clientWidth > 0 &&
      el.scrollWidth - el.clientWidth > 3 &&
      css.textOverflow !== 'ellipsis' &&
      css.overflowX !== 'auto'
    )
      overflow.add(name + ' 横向溢出 ' + (el.scrollWidth - el.clientWidth));
  }
  console.info(
    signal +
      JSON.stringify({
        scene,
        width: innerWidth,
        height: innerHeight,
        ...reportView,
        bright: [...bright],
        unnamed: [...unnamed],
        overflow: [...overflow],
      })
  );
}
window.addEventListener('unhandledrejection', (e) => fail(e.reason));
void render().catch(fail);
