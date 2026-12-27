import { attemptIndex } from './attempts.js';
import type { AgentTaskRecord, CreativeTask, ProjectState } from './types.js';
import { latestReadingByChapter, isFullReading, revisedBasis } from './review-state.js';
import { commentNeedsAction } from './comments.js';

export type DeliveryDecision = {
  projectRoot: string;
  workId?: string;
  runId: string;
  hashes: Record<string, string>;
  reportIds: string[];
  authorOnly?: boolean;
};

export function deliveryIndex(project: ProjectState) {
  const comments = new Map<string, ProjectState['comments']>();
  for (const item of project.comments) {
    const path = item.anchor.filePath;
    const list = comments.get(path);
    if (list) list.push(item);
    else comments.set(path, [item]);
  }
  const spot = new Map<string, AgentTaskRecord>();
  const latest = new Map<string, AgentTaskRecord>();
  const attempts=attemptIndex(project.agentTasks,project.tasks,project.files);
  function record(map: Map<string, AgentTaskRecord>, key: string, row: AgentTaskRecord) {
    const before = map.get(key);
    if (!before || before.startedAt <= row.startedAt) map.set(key, row);
  }
  for (const row of project.agentTasks) {
    if (row.checkedWriterId && row.observation === 'selection') record(spot, row.checkedWriterId, row);
    if (row.state === 'completed' && row.role === 'writer')
      for (const path of row.changedFiles) record(latest, path, row);
  }
  const spotProblems = new Map<string, NonNullable<ProjectState['reviews']>[number]>();
  for (const row of project.reviews ?? []) {
    if (row.stale || (row.attemptedCheck !== 'changes' && row.attemptedCheck !== 'reader') || !row.sourceWriterTaskId || row.status !== 'failed')
      continue;
    const prior = spotProblems.get(row.sourceWriterTaskId);
    if (!prior || prior.createdAt <= row.createdAt) spotProblems.set(row.sourceWriterTaskId, row);
  }
  return {
    comments,
    spot,
    spotProblems,
    latest,
    ...attempts,
    files: new Map(project.files.map((file) => [file.path, file])),
    routes: new Map(
      (project.proposals ?? []).filter((row) => row.status === 'pending').map((row) => [row.sourceTaskId, row])
    ),
    readings: latestReadingByChapter(project.reviews ?? []),
  };
}

export type DeliveryIndex = ReturnType<typeof deliveryIndex>;

/** A writing run delivers text. Only an explicit author action accepts a particular version. */
export function deliveryState(project: ProjectState, run: AgentTaskRecord, index = deliveryIndex(project)) {
  const task = run.creativeTaskId ? index.tasks.get(run.creativeTaskId) : undefined;
  const removed=!!run.removedFiles?.length;
  const delivered = !removed && run.role === 'writer' && run.state === 'completed' && !!run.changedFiles.length;
  const superseded = Boolean(task?.latestRunId && task.latestRunId !== run.id);
  const hashes: Record<string, string> = {};
  for (const name of run.changedFiles) {
    const file = index.files.get(name);
    if (file?.hash && file.category === 'manuscript' && file.bodyCharacters) hashes[name] = file.hash;
  }
  const missing = run.changedFiles.filter((name) => !hashes[name]);
  const accepted =
    delivered &&
    !superseded &&
    !!task?.authorAcceptedAt &&
    task.status === 'completed' &&
    run.changedFiles.every((name) => hashes[name] && hashes[name] === task.authorAcceptedHashes?.[name]);
  const changed = run.changedFiles.some(
    (name) => run.deliveryHashes?.[name] && hashes[name] !== run.deliveryHashes[name]
  );
  const newer = run.changedFiles.some((name) => {
    const later = index.latest.get(name);
    return (
      later &&
      later.id !== run.id &&
      later.startedAt > run.startedAt &&
      later.deliveryHashes?.[name] === hashes[name] &&
      hashes[name]
    );
  });
  const previousAcceptance = !!task?.authorAcceptedAt && !accepted;
  const closed = removed || previousAcceptance || !!newer || (task?.status === 'completed' && !accepted);
  const reports = run.changedFiles.map((name) => index.readings.get(name));
  const basisChanged=reports.some(revisedBasis);
  const pending = run.changedFiles.filter(
    (_, i) => !isFullReading(reports[i]) || revisedBasis(reports[i]) || reports[i]?.sourceWriterTaskId !== run.id
  );
  const reportIds = [...new Set(reports.flatMap((report) => (report ? [report.id] : [])))];
  const read = delivered && !missing.length && reports.every((report) => isFullReading(report));
  const complete = read && !pending.length;
  const related = run.changedFiles.flatMap((path) => index.comments.get(path) ?? []);
  const open = related.filter(commentNeedsAction);
  const deferred = related.filter((c) => c.status === 'deferred' && c.version === 'current');
  const outstanding = open.filter((c) => !['accepted', 'review-requested'].includes(c.status));
  const unknown = reports.some(
    (report) =>
      report?.taskAlignment?.status === 'unmet' ||
      (report?.status === 'findings' &&
        ((!report.commentIds.length && !report.rechecks?.length) ||
          report.commentIds.some((id) => !related.some((c) => c.id === id))))
  );
  const reader = run.reviewAfter?.check === 'reader';
  const check = reader || run.reviewAfter?.check === 'changes' ? index.spot.get(run.id) : undefined;
  const spot = check?.snapshotHash === hashes[run.changedFiles[0]] &&
    (reader ? check?.readingLens === 'reader' : !check?.readingLens) ? check : undefined;
  const failedLaunch = index.spotProblems.get(run.id);
  const spotError =
    !read && !closed && !accepted && !changed && !missing.length && !spot && failedLaunch?.summary;
  const waiting = spot?.state === 'running' || reports.some((report) => report?.status === 'running');
  const objections = !!open.length || !!deferred.length || unknown;
  const next = outstanding.length
    ? '有意见待取舍'
    : open.length
    ? '已采纳，待修改'
    : deferred.length
    ? '有暂缓意见'
    : unknown
    ? '请核对审阅结论'
    : '待作者顺读';
  const label = removed ? '交付的原稿已移入回收站' : superseded
    ? '历史尝试'
    : accepted
    ? '作者已验收'
    : previousAcceptance
    ? '旧版已验收，正文有变动'
    : closed
    ? '旧版已结束'
    : missing.length
    ? '稿件不完整'
    : waiting
    ? '审阅中'
    : basisChanged && read
    ? '设定或约定已更新'
    : !complete && read
    ? '当前稿已精读，未核对本轮要求'
    : !complete && changed && !reportIds.length
    ? '交付后已改动，待复查'
    : !complete
    ? reportIds.length
      ? '审阅有缺口'
      : spot?.state === 'completed'
      ? reader ? '已试读本章，未精读' : '只查过局部'
      : spot || spotError
      ? reader ? '读者试读未完成' : '片段检查未完成'
      : '待审阅'
    : next;
  return {
    task,
    spotError,
    superseded,
    accepted,
    missing,
    hashes,
    complete,
    changed,
    closed,
    pending,
    read,
    basisChanged,
    reportIds,
    open,
    deferred,
    objections,
    waiting,
    label,
    canDecide:
      delivered &&
      !closed &&
      !missing.length &&
      !!task &&
      !accepted &&
      !superseded &&
      !waiting &&
      task.status !== 'cancelled',
  };
}

export function validateAcceptance(project: ProjectState, decision: DeliveryDecision): CreativeTask {
  const run = project.agentTasks.find((item) => item.id === decision.runId);
  if (!run || decision.projectRoot !== project.root || decision.workId !== project.manifest.activeWorkId)
    throw new Error('作品或任务已切换，请重新选择交付。');
  const current = deliveryState(project, run);
  if (
    !current.canDecide ||
    !current.task ||
    current.task.latestRunId !== run.id ||
    run.changedFiles.some((path) => !decision.hashes[path] || decision.hashes[path] !== current.hashes[path])
  )
    throw new Error('稿件或本轮任务已变化，请阅读当前版本后再确认。');
  if (
    current.reportIds.length !== decision.reportIds.length ||
    current.reportIds.some((id) => !decision.reportIds.includes(id))
  )
    throw new Error('审阅结果刚有变化，请查看后再确认。');
  if (!current.complete && !decision.authorOnly)
    throw new Error('本轮尚无完整审阅。可先精读，或明确选择自行审稿。');
  return current.task;
}

export function taskBlockers(tasks: CreativeTask[], runs: AgentTaskRecord[]) {
  const done = new Set(runs.filter((run) => run.state === 'completed').map((run) => run.id));
  return tasks.filter((task) => task.status === 'blocked' && !(task.latestRunId && done.has(task.latestRunId)));
}
