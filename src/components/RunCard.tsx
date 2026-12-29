import { useFileNames } from '../lib/file-names';
import { comparisonPath } from '../shared/review-selection';
import { ReviewBatchControls } from './ReviewBatchControls';
import { batchControl } from '../lib/review-resume';
import { savedAdvice } from '../shared/author-decisions';
import { RunInformation } from './RunInformation';
import { adviceLabel, attemptIndex, closeUnchanged } from '../shared/attempts';
import { pendingChange } from '../shared/change-review';
import { viewScope } from '../shared/work-scope';
import { ManuscriptFindings, type FollowReading } from './ManuscriptFindings';
import { useEffect, useRef, useState } from 'react';
import { Clock3, Square } from 'lucide-react';
import { readingProgress, readingTitle, readingTarget, agentEventText } from '../lib/agent-progress';
import { errorMessage } from '../lib/format';
import type { BufferState } from '../lib/document-session';
import type { DraftRef } from '../lib/recovery';
import { RunningTime } from './RunningTime';
import { ASSISTANTS, WRITING_ACTIONS } from '../shared/creative-actions';
import type { AgentEvent, AgentTaskRecord, ProjectState } from '../shared/types';

export interface RunCardOptions {
  project: ProjectState;
  events: AgentEvent[];
  buffer: BufferState | null;
  inspect?: { id: string; nonce: number };
  onRefresh(): Promise<void>;
  onSettings(): void;
  onCompare(record: AgentTaskRecord): void;
  onCompareTrial?(ref: DraftRef): void;
  onViewOpening?(ref: Extract<DraftRef, { openingHash: string }>): void;
  onReview(): void;
  onRoutes(): void;
  onStory(runId: string): void;
  onStyle?(): void;
  onRead: FollowReading;
  onOpen(path: string): void;
  onContinue(record: AgentTaskRecord, retry: boolean): void;
}
const states: Record<AgentTaskRecord['state'], string> = {
  queued: '排队中',
  running: '进行中',
  'awaiting-author': '待检查',
  kept: '建议保留原文',
  'needs-input': '等你补充要求',
  completed: '已交付',
  failed: '未完成',
  cancelled: '已停止',
  interrupted: '已中断',
};

function readableProgress(events: AgentEvent[]) {
  const text = agentEventText(events.filter((e) => e.type !== 'command'));
  if (!text || /^[\s\[{]/.test(text) || /^(?:<|\x60\x60\x60|.*(?:bash|zsh) -)/.test(text))
    return '正在处理所选材料…';
  return text.slice(0, 220);
}

export function historyIndex(project: ProjectState) {
  return {
    ...attemptIndex(project.agentTasks, project.tasks, project.files),
    reports: new Map(project.reviews?.map((report) => [report.taskId, report])),
    files: new Set(project.files.map((file) => file.path)),
  };
}
export function RunCard({
  record,
  options,
  recent,
  index,
}: {
  record: AgentTaskRecord;
  options: RunCardOptions;
  recent: boolean;
  index: ReturnType<typeof historyIndex>;
}) {
  const { fileTitle } = useFileNames();
  const { project, events, onRefresh, onContinue, onCompare, onSettings, onReview, onRoutes } = options;
  const extra = record.reviewAfter?.referenceHash && comparisonPath(record.readPaths, record.reviewAfter.referencePath);
  const changedTarget =
    record.state === 'awaiting-author' && record.changedFiles.find((file) => index.files.has(file));
  const active = ['running', 'queued'].includes(record.state);
  const latest = index.current(record);
  const archived = (!latest || !!record.removedFiles?.length) && !active;
  const [choice, setChoice] = useState<{ archived: boolean; open: boolean }>();
  const expanded = choice?.archived === archived ? choice.open : active || (recent && !archived);
  const setExpanded = (open: boolean) => setChoice({ archived, open });
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (options.inspect?.id !== record.id) return;
    setExpanded(true);
    const frame = requestAnimationFrame(() => card.current?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [options.inspect?.nonce, record.id, archived]);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const observer = record.role === 'observer';
  const writer = record.role === 'writer';
  const trial = record.revisionVerdict;
  const trialPath = record.writePaths?.length === 1 && record.writePaths[0];
  const opening = writer && record.openingSaved;
  const viewOpening = trialPath && trialPath.startsWith('manuscript/') && !record.retiredScope &&
    !record.removedFiles?.length && !options.buffer?.conflict && (
      (trialPath === options.buffer?.path && options.onCompareTrial) ||
      (!record.deliveryHashes && ['cancelled','failed','interrupted'].includes(record.state) &&
        index.files.has(trialPath) && options.onViewOpening)
    );
  const writingFirst = writer && active && record.calls?.at(-1)?.phase === '写作前段';
  const splitAppend = writer && record.promptVersion?.split('/').includes('append-parts-1');
  const split = splitAppend || (writer && record.promptVersion?.split('/').includes('opening-1'));
  const currentBuffer = options.buffer?.path === trialPath ? options.buffer : undefined;
  const restored = !active && !!opening && !record.deliveryHashes && !archived && !record.retiredScope &&
    currentBuffer?.state === 'saved' && !currentBuffer.conflict &&
    currentBuffer.content === currentBuffer.savedContent && currentBuffer.diskHash === opening.hash;
  const preference = record.role === 'memory-curator' && record.state === 'completed';
  const partial = observer && ['automatic', 'selection', 'explain'].includes(record.observation || '');
  const report = observer ? index.reports.get(record.id) : undefined;
  const batch =
    active && observer && project.reviewProgress?.status === 'running' ? project.reviewProgress : undefined;
  const control = async (boundary = false) => {
    setStopping(true);
    setError('');
    try {
      if (batch)
        await window.workbench.reviewBatch({ ...viewScope(project), ...batchControl(batch, boundary) });
      else await window.workbench.cancelAgent(record.id);
      await onRefresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStopping(false);
    }
  };
  const route = record.role === 'navigator' || record.role === 'architect';
  const progress = active
    ? record.readingQuestion || record.readingLens || record.checkedWriterId
      ? readingProgress(record, report)
      : partial
      ? record.observation === 'explain'
        ? '正在核对原意见和引文…'
        : '只检查这段文字和相邻的几句话…'
      : observer
      ? readingProgress(record, report)
      : readableProgress(events.filter((e) => e.taskId === record.id))
    : report?.summary || (route ? '路线和代价可在创作方向里比较。' : savedAdvice(record));
  const linked = record.creativeTaskId ? index.tasks.get(record.creativeTaskId) : undefined;
  const advice = adviceLabel(record.state);
  const closed = linked?.status === 'cancelled' || !!linked?.authorAcceptedAt;
  return (
    <article ref={card} className={'agent-record agent-' + (archived ? 'history' : record.state)}>
      <button className="agent-record-head" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className={'agent-state-dot ' + (archived ? 'history' : record.state)} />
        <div>
          <b>
            {observer
              ? readingTitle(record, report)
              : writer
              ? WRITING_ACTIONS[record.mode ?? 'continue']?.label
              : ASSISTANTS[record.role]?.name}
          </b>
          <small>
            {record.onlyChapter && '只读本章 · '}
            {observer ? readingTarget(record, report) : record.objective.split('\n')[0].slice(0, 85)}
          </small>
        </div>
        <span>
          {record.removedFiles?.length
            ? '原稿已移走'
            : record.inspectedAt
            ? '已核对并结束'
            : index.coveredByAcceptedDraft(record)
            ? '当时未交稿 · 同一委托已有验收稿'
            : !latest
            ? '历史尝试'
            : observer && report?.stale
            ? '旧稿'
            : record.readingLens && record.state === 'completed'
            ? '已试读本章'
            : observer && !partial && record.state === 'completed'
            ? report?.status === 'incomplete'
              ? '有检查缺口'
              : report?.status === 'findings'
              ? '有意见'
              : report?.status === 'clear'
              ? '已读完'
              : '待核对'
            : states[record.state]}
        </span>
      </button>
      {expanded && (
        <div className="agent-record-body">
          {advice && (
            <small>
              {closed ? '这次委托已结束。' : '助手未改稿，没有自动送审。'}
              {record.commentIds?.length ? '原意见仍按你的取舍保留。' : ''}
            </small>
          )}
          {writer && active && record.reviewAfter && (
            <small>
              本轮交稿后 · {({ manual: '由我自己读', reader: '读者试读本章', changes: '只看改动片段', full: '整章精读' })[record.reviewAfter.check]}
              {extra && ' · 第二遍对照' + fileTitle(extra)}
            </small>
          )}
          {active && (opening || writingFirst || split) && <small>
            {opening ? (splitAppend ? '原稿和新增的 ' : '前段 ') + opening.han + ' 汉字已另存，正在接着写。'
              : writingFirst ? '正在写前段。' : '分两次写，前段写完会先另存。'}
            整章写完才填入正文。
          </small>}
          {!active && opening && !record.deliveryHashes && !archived &&
            <small>{restored
              ? '当前保存稿和这份前段相同。可从这里接着写，先核对原要求里的篇幅和参考章节。'
              : splitAppend
              ? '原稿和新增的 ' + opening.han + ' 汉字已另存。重试只接当前稿，想接上新增文字请先核对备份。'
              : '前段 ' + opening.han + ' 汉字已另存。空章重试会重新起笔，想保留前段可先查看备份。'}</small>}
          {record.readingQuestion && <p className="inquiry-text">你问　{record.readingQuestion}</p>}
          {progress && !record.error && !/^\s*[{[]/.test(progress) && (
            <p
              className={record.findings ? 'consultation-summary' : undefined}
              role={active ? 'status' : undefined}
            >
              {active && <Clock3 size={13} />} {progress}
            </p>
          )}
          {record.findings && (
            <ManuscriptFindings
              project={project}
              record={record}
              buffer={options.buffer}
              onRead={options.onRead}
            />
          )}
          {batch && (
            <small>
              分组审阅 · 已读 {batch.done}/{batch.total} 组{batch.pauseAtBoundary && ' · 本组读完后暂停'}
            </small>
          )}
          {active && <RunningTime record={record} path={options.buffer?.path} />}
          {record.error &&
            (archived || record.inspectedAt || record.state === 'cancelled' ? (
              <small>{record.error}</small>
            ) : (
              <div className="form-error">{record.error}</div>
            ))}
          {error && <div className="form-error">{error}</div>}
          {!!record.removedFiles?.length && (
            <small>原稿在回收站 · {record.removedFiles.map(fileTitle).join('、')}</small>
          )}
          {record.changedFiles.length > 0 && (
            <small>本轮改动 · {record.changedFiles.map(fileTitle).join('、')}</small>
          )}
          {record.concurrentAuthorFiles?.length ? (
            <small>同期自行修改 · {record.concurrentAuthorFiles.map(fileTitle).join('、')}</small>
          ) : null}
          <div className="run-controls">
            {batch ? (
              <ReviewBatchControls
                progress={batch}
                disabled={
                  stopping || report?.batchId !== batch.id || report.batchPlan?.ordinal !== batch.done + 1
                }
                onBoundary={() => void control(true)}
                onStop={() => void control()}
              />
            ) : (
              active && (
                <button disabled={stopping} onClick={() => void control()}>
                  <Square size={12} />
                  {stopping ? '正在停止' : '停止任务'}
                </button>
              )
            )}
            {record.role === 'canon-keeper' && record.findings?.some((row) => row.basis === 'explicit') && (
              <button onClick={() => options.onStory(record.id)}>到故事记录核对线索</button>
            )}
            {!!record.notes?.length && (
              <button onClick={() => options.onStory(record.id)}>
                查看故事资料 · 本轮提出 {record.notes.length} 条线索
              </button>
            )}
            {record.deliveryHashes ||
            (changedTarget && record.verifiedTextFiles?.length && record.startHashes[changedTarget]) ? (
              <button onClick={() => onCompare(record)}>比较两稿</button>
            ) : null}
            {writer && record.state === 'kept' && trial?.stored && !trial.adopt && !record.retiredScope &&
              !record.removedFiles?.length && trialPath && trialPath.startsWith('manuscript/') &&
              trialPath === options.buffer?.path && options.onCompareTrial && (
                <button onClick={() => options.onCompareTrial?.({path: trialPath, runId: record.id,
                  originalHash: trial.originalHash, candidateHash: trial.candidateHash})}>
                  对照另存的试改
                </button>
              )}
            {opening && trialPath && viewOpening && (
                <button onClick={() => viewOpening({path: trialPath, openingHash: opening.hash})}>
                  查看另存的前段
                </button>
              )}
            {changedTarget && <button onClick={() => options.onOpen(changedTarget)}>查看当前稿</button>}
            {pendingChange(record) && <button onClick={onReview}>核对并结束本轮</button>}
            {observer && !partial && !pendingChange(record) && <button onClick={onReview}>查看审阅</button>}
            {partial && <button onClick={() => options.onOpen(record.scope[0])}>回到正文</button>}
            {route && record.state === 'completed' && (
              <button onClick={onRoutes}>{record.role === 'navigator' ? '查看建议' : '比较路线'}</button>
            )}
            {preference && options.onStyle && <button onClick={options.onStyle}>查看本书偏好</button>}
            {!active && latest && !observer && !preference && !closed && record.state !== 'awaiting-author' && (
              <button onClick={() => onContinue(record, record.state !== 'completed')}>
                {record.retiredScope
                  ? '重新选择范围'
                  : advice
                  ? '补充要求'
                  : restored
                  ? '核对原要求，接着写'
                  : record.state !== 'completed'
                  ? '重试这项任务'
                  : record.passage
                  ? '重新选段'
                  : writer
                  ? '继续改稿'
                  : record.allowNetwork
                  ? '另查公开问题'
                  : record.onlyChapter
                  ? '继续问本章'
                  : '接着讨论'}
              </button>
            )}
            {advice && latest && !closed && linked && (
              <button
                disabled={stopping}
                onClick={async () => {
                  setStopping(true);
                  setError('');
                  try {
                    await window.workbench.updateTask(closeUnchanged(linked), viewScope(project));
                    await onRefresh();
                  } catch (error) {
                    setError(errorMessage(error));
                  } finally {
                    setStopping(false);
                  }
                }}
              >
                结束本次委托
              </button>
            )}
            {latest && !closed && record.state === 'failed' && (
              <button onClick={onSettings}>检查模型设置</button>
            )}
          </div>
          <RunInformation key={record.id} record={record} active={active} />
        </div>
      )}
    </article>
  );
}
