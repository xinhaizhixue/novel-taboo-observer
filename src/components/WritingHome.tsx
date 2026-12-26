import { useNavigationNames } from '../lib/file-names';
import { useState } from 'react';
import {
  ArrowRight,
  Plus,
  Check,
  ChevronRight,
  CircleAlert,
  Compass,
  Eye,
  LoaderCircle,
  PencilLine,
  Sparkles,
} from 'lucide-react';
import { taskProgress } from '../shared/task-progress';
import { adviceLabel, revisedPlan } from '../shared/attempts';
import { pendingChange } from '../shared/change-review';
import { DraftReminder, type OpenHistory } from './BackupLibrary';
import { StoppingPlace } from './StoppingPlace';
import { IdeaOnReturn, type RevisitIdea } from './IdeaOnReturn';
import type { BufferState } from '../lib/document-session';
import { HomeNote, WritingPlan } from './WritingPlan';
import { activeWork, viewScope } from '../shared/work-scope';
import { writingResume } from '../lib/writing-resume';
import { ASSISTANTS } from '../shared/creative-actions';
import { deliveryIndex, deliveryState } from '../shared/delivery-state';
import { readingProgress, readingTitle, sortAgentTasksForDisplay } from '../lib/agent-progress';
import { commentNeedsAction } from '../shared/comments';
import { relativeTime } from '../lib/format';
import type { AgentTaskRecord, ProjectState } from '../shared/types';

interface Props {
  pending?: React.ReactNode;
  project: ProjectState;
  observerActive: boolean;
  inline?: 'manual' | 'local' | 'model';
  observerName: string;
  onPrepare(task: ProjectState['tasks'][number]): void;
  onRoutes(): void;
  onTalk?(target?:string, revisit?:RevisitIdea):void;
  talking?:boolean;
  refresh(): Promise<void>;
  onSubmission(): void;
  onObserver(): void;
  onWriter(note?: string, target?: string): void;
  onStuck(target?: string): void;
  onContinue(target?: string): void;
  onNext?(end: string, note?: string): void;
  onOpen(path: string): void;
  openDraft?: BufferState | null;
  onHistory?: OpenHistory;
  onReview(): void;
  onOpinion?(row: ProjectState['comments'][number]): void;
  onAssist(): void;
  onTasks(): void;
  onCompare(record: AgentTaskRecord): void;
  onRetry(record: AgentTaskRecord): void;
}

export function WritingHome(props: Props) {
  const { chapterLabel, fileTitle } = useNavigationNames();
  const { project, observerActive, observerName } = props;
  const stats = project.manuscriptStats;
  const scope = JSON.stringify([
    project.root,
    project.localCopyId,
    project.manifest.projectId,
    project.manifest.activeWorkId,
    project.continueCard.lastWritten,
  ]);
  const [position, choosePosition] = useState<{ scope: string; path: string }>();
  const selected = position?.scope === scope ? position.path : undefined;
  const {
    chapter,
    tail,
    active: liveDraft,
    fresh,
    edited,
    end,
    empty,
    modifiedAt,
  } = writingResume(project, props.openDraft, selected);
  const completed = stats.phase === 'completed';
  const note = activeWork(project.manifest).nextNote;
  const [savingNote, setSavingNote] = useState(false);
  const card = project.continueCard;
  const runs = sortAgentTasksForDisplay(project.agentTasks);
  const uncertain = runs.filter(pendingChange);
  const batch = project.reviewProgress;
  const active = runs.find((item) => ['queued', 'running'].includes(item.state));
  const currentReading =
    active?.role === 'observer' ? project.reviews?.find((r) => r.taskId === active.id) : undefined;
  const attempts = deliveryIndex(project);
  const writer = runs.find(
    (item) =>
      item.role === 'writer' &&
      attempts.current(item) &&
      (!item.creativeTaskId || attempts.tasks.get(item.creativeTaskId)?.status !== 'cancelled')
  );
  const decision = writer?.state === 'completed' ? deliveryState(project, writer, attempts) : undefined;
  // Keep an interrupted consultation separate from the last accepted chapter.
  // Never offer a new attempt when a result or a file change needs inspection.
  const retries: { run: AgentTaskRecord; label: string }[] = [];
  for (const task of project.tasks) {
    if (task.id === writer?.creativeTaskId || task.status === 'completed' || task.status === 'cancelled')
      continue;
    const item = taskProgress(project, task, attempts);
    if (item.action === 'retry' && item.run && !pendingChange(item.run))
      retries.push({ run: item.run, label: item.label });
  }
  const retry = retries.length === 1 ? retries[0] : undefined;
  const advice = writer && adviceLabel(writer.state);
  const failed = writer && ['failed', 'interrupted', 'cancelled'].includes(writer.state);
  const pending = project.comments.filter(commentNeedsAction);
  const toCheck = project.comments.filter((row) => row.version === 'needs-review');
  const proposal = [...project.proposals].reverse().find((row) => row.status === 'pending');
  const upcoming = card.next.find(
    (task) => !task.removedLinks?.length && !task.starter && (!task.latestRunId || revisedPlan(task))
  );
  const inspiration = card.goal?.description?.replace(/^让 Navigator 根据现有正文和计划提出建议。$/, '');
  return (
    <div className="writing-home">
      <div className="home-inner">
        <WritingPlan project={project} refresh={props.refresh} disabled={savingNote} />
        {props.onHistory && (
          <DraftReminder
            key={JSON.stringify([project.localCopyId, project.root, project.manifest.activeWorkId])}
            project={project}
            skip={props.openDraft?.state === 'saved' ? undefined : props.openDraft?.path}
            onHistory={props.onHistory}
          />
        )}
        {edited && end && (
          <div className="home-positions" role="group" aria-label="选择写作位置">
            {(
              [
                ['end', end, '已写到'],
                ['edited', edited, '上次修改'],
              ] as const
            ).map(([kind, path, label]) => (
              <button
                key={kind}
                data-position={kind}
                aria-pressed={chapter === path}
                title={chapterLabel(path)}
                onClick={() => choosePosition({ scope, path })}
              >
                {label} · {chapterLabel(path)}
              </button>
            ))}
          </div>
        )}
        <h2>{fresh ? '从第一场戏开始' : chapter ? chapterLabel(chapter) : '接着写'}</h2>
        {fresh ? (
          <p className="home-idea">{inspiration || '先写一个场景，或和助手推演几种开头。大纲随时可以补。'}</p>
        ) : (
          <div className="home-stats">
            <span>
              {liveDraft ? '已保存 ' : '已写 '}
              {stats.draftedChapterCount} 章 · {stats.totalCharacters.toLocaleString()} 字
            </span>
            {liveDraft ? (
              <span>
                {liveDraft.conflict
                  ? '草稿有冲突'
                  : liveDraft.state === 'saving'
                  ? '正在保存'
                  : '本章有未保存的文字'}
              </span>
            ) : empty ? (
              <span>本章未动笔</span>
            ) : (
              modifiedAt &&
              Number.isFinite(Date.parse(modifiedAt)) && <span>上次编辑 {relativeTime(modifiedAt)}</span>
            )}
            {stats.targetCharacters > 0 && <span>目标 {stats.targetCharacters.toLocaleString()} 字</span>}
          </div>
        )}
        {!fresh && chapter && (
          <StoppingPlace
            key={JSON.stringify([
              project.root,
              project.localCopyId,
              project.manifest.projectId,
              project.manifest.activeWorkId,
              chapter,
              tail,
              project.files.find((file) => file.path === tail)?.hash,
            ])}
            project={project}
            chapter={chapter}
            preview={tail}
            alternate={edited && (chapter === edited ? end : edited)}
            draft={props.openDraft}
            onOpen={props.onOpen}
          />
        )}
        {props.onTalk && !props.talking && window.ideas && (
          <IdeaOnReturn scope={viewScope(project)} api={window.ideas} hasChapters={stats.draftedChapterCount>0}
            open={revisit=>props.onTalk?.(chapter,revisit)} />
        )}
        <HomeNote
          key={JSON.stringify([
            project.root,
            project.localCopyId,
            project.manifest.projectId,
            project.manifest.activeWorkId,
          ])}
          project={project}
          refresh={props.refresh}
          busy={savingNote}
          onBusy={setSavingNote}
        />
        <div className="home-actions">
          {props.onTalk && <button className={fresh?'primary':''} disabled={savingNote} onClick={()=>props.onTalk?.(chapter)}>
            <Sparkles size={16}/>聊个想法
          </button>}
          {completed && (
            <button className="primary" onClick={props.onSubmission}>
              复盘与交稿
              <ArrowRight size={16} />
            </button>
          )}
          <button className={completed || (fresh && props.onTalk) ? '' : 'primary'} onClick={() => props.onContinue(chapter)}>
            <PencilLine size={17} />
            {fresh
              ? '自己写第一章'
              : completed
              ? '回看正文'
              : empty
              ? '开始写本章'
              : edited
              ? chapter === edited
                ? '回到修改处'
                : '打开末章'
              : '回到停笔处'}
            <ArrowRight size={16} />
          </button>
          {!completed && (
            <button disabled={savingNote} onClick={() => props.onWriter(note, chapter)}>
              <Sparkles size={16} />
              {note ? '带着便签续写' : fresh ? '试写开头' : '帮我续写'}
            </button>
          )}
          {!completed && !fresh && !empty && !liveDraft && end && chapter === end && props.onNext && (
            <button disabled={savingNote} onClick={() => props.onNext?.(end, note)}>
              <Plus size={16} />
              另起一章
            </button>
          )}
          {!completed && (
            <button onClick={() => props.onStuck(chapter)}>
              <Compass size={16} />
              {fresh ? '推演方向' : '卡住了'}
            </button>
          )}
        </div>
        {props.pending}
        {project.dataWarnings.length > 0 && (
          <details className="data-warning">
            <summary>
              <CircleAlert size={16} />有 {project.dataWarnings.length} 项资料或历史记录需要检查
            </summary>
            {project.dataWarnings.map((warning, i) => (
              <p key={i}>{warning}</p>
            ))}
          </details>
        )}
        {batch && (batch.status === 'running' || (batch.status === 'paused' && !active)) ? (
          <button className="home-row" onClick={props.onReview}>
            {batch.status === 'running' ? <LoaderCircle className="spin" size={17} /> : <Eye size={17} />}
            <b>
              分组审阅{batch.status === 'paused' ? '已暂停' : ''} · {batch.done}/{batch.total} 组
            </b>
            <span>
              {batch.pauseAtBoundary ? '本组读完后暂停 · ' : ''}
              {batch.status === 'paused'
                ? batch.error || '核对剩余范围'
                : active?.role === 'observer' && currentReading?.batchId === batch.id
                ? readingProgress(active, currentReading)
                : batch.current?.map(chapterLabel).join('、') || '正在准备'}
            </span>
            <ChevronRight size={16} />
          </button>
        ) : (
          active && (
            <button
              className="home-row"
              onClick={
                active.role === 'observer' &&
                !['automatic', 'selection', 'explain'].includes(active.observation ?? '')
                  ? props.onReview
                  : props.onAssist
              }
            >
              <LoaderCircle className="spin" size={17} />
              <b>
                {active.role === 'observer'
                  ? readingTitle(active, currentReading)
                  : ASSISTANTS[active.role]?.name + '正在进行'}
              </b>
              <span>
                {active.role === 'observer' ? readingProgress(active, currentReading) : active.objective}
              </span>
              <ChevronRight size={16} />
            </button>
          )
        )}
        {!!uncertain.length && (
          <div className="last-delivery">
            <div>
              <b>{uncertain.length} 次改动待核对</b>
              <p>{uncertain[0].error || '任务中断，先检查当前稿，避免重复写入。'}</p>
            </div>
            <button onClick={props.onReview}>
              核对改动
              <ChevronRight size={16} />
            </button>
          </div>
        )}
        {!active && batch?.status !== 'running' && (failed || advice) && writer && (
          <div className="last-delivery">
            <div>
              <b>{advice || (writer.state === 'cancelled' ? '上次已停止' : '上次写作未完成')}</b>
              <p>{advice ? '助手未改稿。' + (writer.finalMessage || '') : writer.error || writer.objective}</p>
            </div>
            <button onClick={() => props.onRetry(writer)}>
              {advice ? '补充要求' : '检查后重试'}
              <ChevronRight size={16} />
            </button>
          </div>
        )}
        {writer && decision && (
          <div className="last-delivery">
            <div>
              <b>{decision.label}</b>
              <p>
                {writer.changedFiles.map(fileTitle).join('、')} · {relativeTime(writer.endedAt)}交付
              </p>
            </div>
            <button onClick={() => props.onCompare(writer)}>对比本轮</button>
            {!decision.accepted && (
              <button onClick={props.onReview}>
                查看审改
                <ChevronRight size={15} />
              </button>
            )}
          </div>
        )}
        {!!retries.length && (
          <button
            className="home-row home-retry"
            onClick={retry ? () => props.onRetry(retry.run) : props.onTasks}
          >
            <CircleAlert size={17} />
            <b>
              {retry
                ? (ASSISTANTS[retry.run.role]?.name ?? '咨询') + ' · ' + retry.label
                : retries.length + ' 项任务待处理'}
            </b>
            <span title={retry?.run.objective}>{retry ? retry.run.objective : '查看需要决定的事'}</span>
            {retry && <small>{adviceLabel(retry.run.state) ? '补充要求' : '检查后重试'}</small>}
            <ChevronRight size={16} />
          </button>
        )}
        {(
          [
            ['待处理', pending],
            ['待核实', toCheck],
          ] as const
        ).map(([label, rows]) => {
          const first = rows[0];
          if (!first) return null;
          return (
            <button
              key={label}
              className="home-row"
              onClick={() => (props.onOpinion ? props.onOpinion(first) : props.onReview())}
            >
              <Eye size={17} />
              <b>
                {rows.length} 条{label}
              </b>
              <span>
                {chapterLabel(first.anchor.filePath)} · {first.summary}
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })}
        {proposal && (
          <button className="home-row" onClick={props.onRoutes}>
            <Compass size={17} />
            <b>{proposal.routes.length > 1 ? '比较 ' + proposal.routes.length + ' 种走法' : '查看下一步'}</b>
            <span>{proposal.title}</span>
            <ChevronRight size={16} />
          </button>
        )}
        {upcoming && (
          <button
            className="home-row"
            onClick={() =>
              ['writing', 'revision'].includes(upcoming.kind) && upcoming.assignee === 'writer'
                ? props.onPrepare(upcoming)
                : props.onTasks()
            }
          >
            <Check size={17} />
            <b>{upcoming.assignee === 'writer' ? '按计划写' : '下一步'}</b>
            <span>{upcoming.title}</span>
            <ChevronRight size={16} />
          </button>
        )}
        {!fresh && !completed && (
          <button className="home-row" onClick={props.onSubmission}>
            <Check size={17} />
            <b>阶段复盘与交稿</b>
            <span>查空章、草注和未决事项，导出纯正文</span>
            <ChevronRight size={16} />
          </button>
        )}
        <div className="home-observer">
          <Eye size={17} />
          <div>
            <b>
              随写审阅 ·{' '}
              {props.inline === 'local' ? '本机检查' : props.inline === 'manual' ? '仅手动' : observerName}
            </b>
            <p>
              {props.inline === 'local'
                ? '本机提示重复文字、孤立引号和未清理的标记。需要深读时，可到审改页。'
                : props.inline === 'manual'
                ? '已设置为仅手动。可到审改页精读。'
                : '停笔后将改动片段发给模型，可能消耗额度。'}
            </p>
          </div>
          <button
            disabled={props.inline === 'manual'}
            role="switch"
            aria-checked={observerActive}
            aria-label="随写审阅"
            onClick={props.onObserver}
          >
            {observerActive ? '已开启' : '开启'}
          </button>
        </div>
      </div>
    </div>
  );
}
