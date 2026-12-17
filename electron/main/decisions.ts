import { chapterVolume, goalScope, sameGoalScope } from '../../src/shared/creative-goals.js';
import { revisedPlan } from '../../src/shared/attempts.js';
import { taskDetails } from '../../src/shared/task-progress.js';
import type {
  AgentTaskRecord,
  AuthorTaskEdit,
  CreativeTask,
  Goal,
  NavigationProposal,
  ObserverComment,
  ProjectState,
  WorkbenchApi,
} from '../../src/shared/types.js';
import { commentVersion } from '../../src/shared/comment-decisions.js';
import { storyPlanPath } from '../../src/shared/planning-audit.js';
import { combineStoryRoutes } from './navigation.js';
import type { EventChanges } from './events.js';
import { uid, now } from './utils.js';

/** Construct a complete author action from one consistent snapshot before publishing it. */
export function recordFeedback(
  changes: EventChanges,
  input: Parameters<WorkbenchApi['commentFeedback']>[0],
  current: ObserverComment | undefined
) {
  if (!current || current.id !== input.commentId) throw new Error('评论不存在');
  if (input.expectedVersion !== undefined && input.expectedVersion !== commentVersion(current))
    throw new Error('这条意见已有新的取舍，请查看后再决定。');
  if (
    (input.expectedHash !== undefined && input.expectedHash !== current.anchor.snapshotHash) ||
    (['accept', 'forward'].includes(input.action) && current.version !== 'current')
  )
    throw new Error('意见来自旧稿，请先复查。');
  if (
    input.action === 'forward' &&
    ['deferred', 'rejected', 'intentional', 'stale', 'obsolete', 'resolved'].includes(current.status)
  )
    throw new Error('这条意见已经处理，请重新选择。');
  if (input.action === 'accept' && current.status === 'accepted' && !input.reason) return current;
  const status: Record<typeof input.action, ObserverComment['status']> = {
    accept: 'accepted',
    reject: 'rejected',
    defer: 'deferred',
    review: 'review-requested',
    explain: current.status,
    intentional: 'intentional',
    forward: 'accepted',
    undo: 'open',
  };
  const actionLabel = {
    accept: '接受建议',
    reject: '拒绝建议',
    defer: '暂缓处理',
    review: '请求复查',
    explain: '请求解释',
    intentional: '作者有意保留',
    forward: '已交给助手修订',
    undo: '已撤回选择',
  }[input.action];
  const updated: ObserverComment = {
    ...current,
    status: status[input.action],
    updatedAt: now(),
    messages: [
      ...current.messages,
      {
        id: uid('msg'),
        source: 'author',
        intent: ['forward', 'explain', 'review'].includes(input.action) ? 'workflow' : 'decision',
        hasReason: !!input.reason?.trim() && ['accept', 'intentional', 'reject'].includes(input.action),
        decisionQuote: ['accept', 'reject', 'intentional'].includes(input.action)
          ? current.anchor.quote
          : undefined,
        body: `${actionLabel}${input.reason ? `：${input.reason}` : ''}`,
        createdAt: now(),
      },
    ],
  };
  delete updated.version;
  delete updated.originalStatus;
  changes.add('comment.updated', updated, 'author');
  return updated;
}

function nextVersion(current?: { updatedAt: string }): string {
  const time = now();
  return current &&
    current.updatedAt >= time &&
    Number.isFinite(Date.parse(current.updatedAt)) &&
    Date.parse(current.updatedAt) < 8640000000000000
    ? new Date(Date.parse(current.updatedAt) + 1).toISOString()
    : time;
}

export function editAuthorTask(changes: EventChanges, state: ProjectState, input: AuthorTaskEdit) {
  // Ignore legacy metadata. The route chooser and agent launcher own all grants.
  if ('writePaths' in input || 'readPaths' in input)
    throw new Error('关联文件仅供定位，请在发起委托时选择参考和可改章节。');
  const {
    id,
    expectedUpdatedAt,
    title,
    description,
    level,
    kind,
    assignee,
    status,
    priority,
    whyNow,
    completionCriteria,
    cancellationReason,
  } = input;
  let links: string[] | undefined;
  if (input.links !== undefined) {
    const keep = new Set(state.tasks.find((row) => row.id === id)?.links);
    const here = new Set(state.files.filter((file) => !file.unreadable).map((file) => file.path));
    if (!Array.isArray(input.links) || input.links.some((file) => !here.has(file) && !keep.has(file)))
      throw new Error('关联文件发生变化，请在当前作品中重新选择。');
    links = [...new Set(input.links)];
  }
  return recordTask(changes, state, {
    id,
    expectedUpdatedAt,
    title,
    description,
    level,
    kind,
    assignee,
    status,
    priority,
    links,
    whyNow,
    completionCriteria,
    cancellationReason,
    source: 'author',
  });
}

export function recordTask(
  changes: EventChanges,
  state: ProjectState,
  input: Partial<CreativeTask> & { expectedUpdatedAt?: string },
  run?: AgentTaskRecord
) {
  const current = input.id ? state.tasks.find((item) => item.id === input.id) : undefined;
  const timestamp = nextVersion(current);
  if (current && input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt)
    throw new Error('任务刚刚有了变化，请重新查看后再编辑。');
  if (input.id && !current) throw new Error('当前作品中已找不到这项任务。');
  if (
    current?.latestRunId &&
    state.agentTasks.some(
      (task) => task.id === current.latestRunId && ['running', 'queued'].includes(task.state)
    )
  )
    throw new Error('这项任务仍在执行中，请先停止再调整。');
  if (
    input.status === 'completed' &&
    current?.status !== 'completed' &&
    !revisedPlan(current) &&
    current?.latestRunId &&
    state.agentTasks.some((item) => item.id === current.latestRunId && item.role === 'writer')
  )
    throw new Error('请在审改区确认具体稿件版本。');
  const task: CreativeTask = {
    ...current,
    writePaths: input.writePaths ?? current?.writePaths,
    readPaths: input.readPaths ?? current?.readPaths,
    id: input.id || uid('task'),
    title: input.title || current?.title || '新任务',
    description: input.description ?? current?.description ?? '',
    level: input.level ?? current?.level ?? 'work',
    status: input.status ?? current?.status ?? 'next',
    kind: input.kind ?? current?.kind ?? 'writing',
    assignee: input.assignee ?? current?.assignee ?? 'author',
    source: input.source ?? current?.source ?? 'author',
    priority: input.priority ?? current?.priority ?? 'normal',
    whyNow: input.whyNow ?? current?.whyNow ?? '',
    known: input.known ?? current?.known ?? [],
    missingDecisions: input.missingDecisions ?? current?.missingDecisions ?? [],
    aiPreAnalysis: input.aiPreAnalysis ?? current?.aiPreAnalysis ?? '',
    authorDecision: input.authorDecision ?? current?.authorDecision ?? '',
    agentWork: input.agentWork ?? current?.agentWork ?? '',
    completionCriteria: input.completionCriteria ?? current?.completionCriteria ?? [],
    requiresAuthorReadability: input.requiresAuthorReadability ?? current?.requiresAuthorReadability,
    links: input.links ?? current?.links ?? [],
    dependencies: input.dependencies ?? current?.dependencies ?? [],
    createdAt: current?.createdAt ?? timestamp,
    updatedAt: timestamp,
    cancellationReason: input.cancellationReason ?? current?.cancellationReason,
  };
  if (!run && current) {
    const plan = (row: CreativeTask) =>
      JSON.stringify([
        row.title.trim(),
        taskDetails(row),
        row.kind,
        row.assignee,
        row.authorDecision || '',
        row.completionCriteria ?? [],
        row.links ?? [],
        row.readPaths ?? [],
        row.writePaths ?? [],
      ]);
    const previous = state.agentTasks.find(
      (row) => row.id === current.latestRunId && row.creativeTaskId === task.id
    );
    if (current.removedLinks?.length) {
      if (input.links === undefined && task.status !== 'completed' && task.status !== 'cancelled')
        throw new Error('原稿已移走。请选择新的关联文件，或从回收站恢复。');
      // A deliberate reassignment is a new plan. Links never grant access,
      // even if the new file has exactly the same name and content.
      delete task.removedLinks;
      task.readPaths = [];
      task.writePaths = [];
      if (task.status !== 'cancelled') {
        delete task.cancellationReason;
        if (task.whyNow === current.whyNow && current.cancellationReason === '关联内容位于工作台回收站')
          task.whyNow = '';
      }
      if (task.status === 'blocked' && current.status === 'blocked') task.status = 'next';
      if (previous && !['completed', 'awaiting-author'].includes(previous.state))
        task.revisedAfterRunId = previous.id;
    } else if (plan(current) !== plan(task)) {
      if (previous && ['failed', 'interrupted', 'cancelled', 'kept', 'needs-input'].includes(previous.state)) {
        task.revisedAfterRunId = previous.id;
        if (current.status === 'blocked' && task.status === 'blocked') task.status = 'next';
        task.writePaths = [];
        task.readPaths = [];
      } else if (!current.latestRunId) {
        // An unstarted route may carry targets chosen for the original plan.
        task.writePaths = input.writePaths ?? [];
        task.readPaths = input.readPaths ?? [];
      }
    }
  }
  if (run) {
    delete task.revisedAfterRunId;
    task.latestRunId = run.id;
    task.requiresAuthorReadability = run.role === 'writer' || task.requiresAuthorReadability;
    delete task.authorAcceptedAt;
    delete task.authorAcceptedHashes;
    delete task.authorReviewedReports;
    delete task.cancellationReason;
  }
  if (task.status === 'now') {
    for (const other of state.tasks.filter((item) => item.id !== task.id && item.status === 'now')) {
      changes.add('task.upsert', { ...other, status: 'next', updatedAt: nextVersion(other) }, 'system');
    }
  }
  changes.add('task.upsert', task, task.source);
  return task;
}

export function recordGoal(
  changes: EventChanges,
  state: ProjectState,
  input: Parameters<WorkbenchApi['updateGoal']>[0]
) {
  const current = input.id ? state.goals.find((row) => row.id === input.id) : undefined;
  const changed = () => new Error('目标或适用章节已经变化。请保留当前文字，重新核对后再保存。');
  if (
    input.id &&
    (!current || (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt))
  )
    throw changed();
  const level = input.level ?? current?.level ?? 'work';
  const filePath = level === 'work' ? undefined : input.filePath ?? current?.filePath;
  const target = { level, filePath };
  const scope = goalScope(target);
  if (!scope || !['work', 'volume', 'chapter'].includes(level)) throw new Error('请选择本书、分卷或具体章节。');
  if (
    scope !== 'work' &&
    !state.files.some(
      (row) =>
        row.category === 'manuscript' &&
        !row.unreadable &&
        (scope === 'volume' ? chapterVolume(row.path) : row.path) === filePath
    )
  )
    throw changed();
  if (current && !sameGoalScope(current, target)) throw changed();
  const existing = state.goals.filter((row) => row.status === 'active' && sameGoalScope(row, target));
  if (current?.status !== 'active' && input.expectedUpdatedAt !== undefined && existing.length) throw changed();
  const title = (input.title ?? current?.title ?? '').trim();
  if (!title) throw new Error('请填写目标。');
  const status = input.status ?? current?.status ?? 'active';
  if (!['active', 'completed', 'paused'].includes(status)) throw new Error('请选择目标状态。');
  const stamp = nextVersion(current);
  if (status === 'active')
    for (const prior of existing) {
      if (prior.id !== current?.id)
        changes.add('goal.upsert', { ...prior, status: 'paused', updatedAt: nextVersion(prior) }, 'author');
    }
  const goal: Goal = {
    id: current?.id ?? uid('goal'),
    ...target,
    title,
    description: (input.description ?? current?.description ?? '').trim(),
    authority: 'author-pinned',
    target: input.target ?? current?.target,
    status,
    updatedAt: stamp,
  };
  changes.add('goal.upsert', goal, 'author');
  return goal;
}

export function recordProposal(
  changes: EventChanges,
  state: ProjectState,
  input: {
    chapterPath?: string;
    proposalId: string;
    routeId?: string;
    routeIds?: string[];
    combinationNote?: string;
    decision: 'confirm' | 'reject';
  }
) {
  const current = state.proposals.find((item) => item.id === input.proposalId);
  if (!current) throw new Error('剧情方案不存在');
  if (current.status !== 'pending') throw new Error('这组方案已经处理。如需改变方向，请调整当前目标。');
  if (input.decision === 'reject') input = { proposalId: input.proposalId, decision: 'reject' };
  const selectedRoutes = input.routeIds?.length
    ? current.routes.filter((item) => input.routeIds!.includes(item.id))
    : [];
  let route = input.routeId ? current.routes.find((item) => item.id === input.routeId) : undefined;
  if (!route && selectedRoutes.length > 1) {
    route = combineStoryRoutes(selectedRoutes, input.combinationNote || '', uid('route-combined'));
  }
  if (input.decision === 'confirm' && !route) throw new Error('请明确选择一条剧情路线');
  if (
    input.chapterPath &&
    !state.files.some((file) => file.category === 'manuscript' && file.path === input.chapterPath)
  )
    throw new Error('选中的章节已经变化，请重新选择。');
  const resultTaskId = route ? uid('task') : undefined;
  const proposal: NavigationProposal = {
    ...current,
    resultTaskId,
    routes:
      route && !current.routes.some((item) => item.id === route!.id)
        ? [...current.routes, route]
        : current.routes,
    status: input.decision === 'confirm' ? 'confirmed' : 'rejected',
    selectedRouteId: route?.id,
    selectedRouteIds:
      selectedRoutes.length > 1 ? selectedRoutes.map((item) => item.id) : route ? [route.id] : undefined,
    updatedAt: now(),
  };
  changes.add('proposal.updated', proposal, 'author');
  if (route) {
    const fullOutline = current.planningScope === 'work';
    const goalLevel: Goal['level'] = fullOutline || current.kind === 'opening' ? 'work' : 'chapter';
    const activeWork = state.manifest.works.find((work) => work.id === state.manifest.activeWorkId);
    const manuscriptFiles = state.files.filter(
      (file) =>
        file.category === 'manuscript' &&
        (!activeWork ||
          file.path === activeWork.manuscriptRoot ||
          file.path.startsWith(`${activeWork.manuscriptRoot}/`))
    );
    const currentChapter =
      input.chapterPath ??
      (state.tasks
        .find((task) => task.status === 'now')
        ?.links.find((file) => manuscriptFiles.some((item) => item.path === file)) ||
        manuscriptFiles.find((file) => file.path === state.continueCard.lastFile)?.path ||
        manuscriptFiles[0]?.path);
    const destination = {
      level: goalLevel,
      filePath: goalLevel === 'chapter' ? input.chapterPath || undefined : undefined,
    };
    for (const goal of state.goals.filter(
      (item) => item.status === 'active' && sameGoalScope(item, destination)
    )) {
      changes.add('goal.upsert', { ...goal, status: 'paused', updatedAt: nextVersion(goal) }, 'author');
    }
    for (const task of state.tasks.filter((item) => item.status === 'now')) {
      changes.add('task.upsert', { ...task, status: 'next', updatedAt: nextVersion(task) }, 'author');
    }
    const goal: Goal = {
      id: uid('goal'),
      ...destination,
      title: fullOutline ? `全书路线：${route.title}` : `推进剧情：${route.title}`,
      description: route.pitch,
      authority: 'author-pinned',
      status: 'active',
      updatedAt: now(),
    };
    const timestamp = now();
    const task: CreativeTask = {
      id: resultTaskId!,
      title: fullOutline
        ? `完善全书路线：${route.title}`
        : selectedRoutes.length > 1
        ? '按组合取舍写下一场'
        : route.firstChapterGoal || '按「' + route.title + '」写下一场',
      description: route.pitch,
      level: fullOutline ? 'work' : current.kind === 'opening' ? 'chapter' : 'scene',
      status: 'now',
      kind: fullOutline ? 'revision' : 'writing',
      assignee: 'author',
      source: 'author',
      priority: 'high',
      readPaths: fullOutline ? [storyPlanPath(state.manifest)] : [],
      writePaths: !fullOutline && input.chapterPath ? [input.chapterPath] : [],
      whyNow: selectedRoutes.length > 1 ? '按你写下的取舍继续。' : route.effect,
      // A selected direction does not establish that its events have happened.
      known: [],
      missingDecisions: current.highImpactQuestions,
      aiPreAnalysis: `候选因果：${route.causalChain.join(' → ')}\n代价：${
        route.tradeoffs.join('；') || '无'
      }\n风险：${route.risks.join('；') || '无'}\n后续影响：${route.followUpImpact}`,
      authorDecision: ['已选择「' + route.title + '」', ...(current.authorConstraints ?? [])].join('\n'),
      agentWork: fullOutline
        ? `先整理全书路线与正典边界；候选铺垫：${route.requiredSetup.join('；') || '无'}`
        : `可由 Writer 按此路线执行；新增铺垫：${route.requiredSetup.join('；') || '无'}`,
      completionCriteria: fullOutline
        ? ['写明作者已确定的方向、尚未决定的取舍和下一步', '候选机制与已确认正典保持区分']
        : [route.firstChapterGoal || `完成「${route.title}」所需场景目标`, '正文结果与已确认正典不冲突'],
      links: fullOutline ? [storyPlanPath(state.manifest)] : currentChapter ? [currentChapter] : [],
      dependencies: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    changes.add('goal.upsert', goal, 'author');
    changes.add('task.upsert', task, 'author');
    changes.add(
      'decision.recorded',
      { proposalId: proposal.id, route, goalId: goal.id, taskId: task.id },
      'author'
    );
    changes.add(
      'project.position',
      {
        filePath: fullOutline ? storyPlanPath(state.manifest) : currentChapter || '',
        stage: fullOutline
          ? '全书路线与结局假设'
          : current.kind === 'opening'
          ? '开篇和前三章'
          : state.continueCard.stage,
        focus: task.title,
      },
      'system'
    );
  }
  const sourceRun = state.agentTasks.find((item) => item.id === current.sourceTaskId);
  const sourceTask = state.tasks.find((item) => item.id === sourceRun?.creativeTaskId);
  if (
    sourceRun?.state === 'completed' &&
    sourceTask &&
    !['completed', 'cancelled'].includes(sourceTask.status)
  ) {
    const decision = route
      ? `已选择「${route.title}」，候选细节仍须写入并核对大纲与正典。`
      : '本次候选均未采用，未写入正典。';
    changes.add(
      'task.upsert',
      {
        ...sourceTask,
        status: 'completed',
        authorDecision: [sourceTask.authorDecision, decision].filter(Boolean).join('\n'),
        updatedAt: now(),
      },
      'author'
    );
  }
  return proposal;
}
