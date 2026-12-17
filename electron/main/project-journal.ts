import type {
  AgentTaskRecord,
  CreativeTask,
  Goal,
  NavigationProposal,
  NovelEvent,
  ObserverComment,
  ReviewReport,
  StoryFact,
} from '../../src/shared/types.js';

interface ReducedState {
  ignoredNotes: string[];
  reviews: ReviewReport[];
  goals: Goal[];
  tasks: CreativeTask[];
  comments: ObserverComment[];
  facts: StoryFact[];
  proposals: NavigationProposal[];
  agentTasks: AgentTaskRecord[];
  lastFile?: string;
  stage?: string;
  focus?: string;
  focusOrder?: number;
  focusSource?: NovelEvent['source'];
  taskOrder: Record<string, number>;
  fileOrigins: Record<string, 'author' | 'external'>;
}

function projectJournal(events: readonly NovelEvent[]): ReducedState {
  // Preserve insertion order on updates, including notes that also create a task.
  const indexes = new Map<unknown[], Map<string, number>>();
  function replaceById<T extends { id: string }>(items: T[], item: T) {
    let positions = indexes.get(items);
    if (!positions) {
      positions = new Map();
      indexes.set(items, positions);
    }
    const position = positions.get(item.id);
    if (position === undefined) {
      positions.set(item.id, items.length);
      items.push(item);
    } else items[position] = item;
  }
  const ignored = new Set<string>();
  const destinations = new Map<string, string>();
  const state: ReducedState = {
    ignoredNotes: [],
    reviews: [],
    goals: [],
    tasks: [],
    comments: [],
    facts: [],
    proposals: [],
    agentTasks: [],
    fileOrigins: Object.create(null),
    taskOrder: Object.create(null),
  };
  for (const [order, event] of events.entries()) {
    const payload = event.payload as unknown as Record<string, unknown>;
    if (event.type === 'review.report') replaceById(state.reviews, payload as unknown as ReviewReport);
    if (event.type === 'goal.upsert') replaceById(state.goals, payload as unknown as Goal);
    if (event.type === 'task.upsert') {
      replaceById(state.tasks, payload as unknown as CreativeTask);
      state.taskOrder[String(payload.id)] = order;
    }
    // Old decisions did not store the chosen destination on the goal. Only
    // the explicit selection recorded at the time is usable; links and later
    // retries are not proof that the author had picked that chapter.
    if (
      event.type === 'decision.recorded' &&
      event.source === 'author' &&
      typeof payload?.goalId === 'string' &&
      typeof payload.taskId === 'string'
    ) {
      const index = indexes.get(state.tasks)?.get(payload.taskId);
      const writes = index === undefined ? undefined : state.tasks[index]?.writePaths;
      if (writes?.length === 1 && writes[0].startsWith('manuscript/'))
        destinations.set(payload.goalId, writes[0]);
    }
    if (event.type === 'fact.upsert') {
      const { followUp, ...fact } = payload;
      replaceById(state.facts, Object.freeze(fact) as unknown as StoryFact);
      if (followUp && event.source === 'author') {
        const review = followUp as CreativeTask;
        replaceById(state.tasks, review);
        state.taskOrder[review.id] = order;
      }
    }
    if (event.type === 'story.note' && typeof payload.note === 'string') {
      if (payload.ignored) ignored.add(payload.note);
      else ignored.delete(payload.note);
    }
    if (event.type === 'proposal.created' || event.type === 'proposal.updated')
      replaceById(state.proposals, payload as unknown as NavigationProposal);
    if (event.type === 'agent.task') replaceById(state.agentTasks, payload as unknown as AgentTaskRecord);
    if (event.type === 'comment.created' || event.type === 'comment.updated')
      replaceById(state.comments, payload as unknown as ObserverComment);
    if (event.type === 'project.position') {
      state.lastFile = String(payload.filePath ?? state.lastFile ?? '');
      state.stage = String(payload.stage ?? state.stage ?? '逐章创作');
      if (typeof payload.focus === 'string') {
        state.focus = payload.focus;
        state.focusOrder = order;
        state.focusSource = event.source;
      }
    }
    if (
      event.type === 'file.changed' &&
      typeof payload.path === 'string' &&
      (payload.origin === 'author' || payload.origin === 'external')
    )
      state.fileOrigins[payload.path] = payload.origin;
  }
  if (destinations.size)
    state.goals = state.goals.map((goal) =>
      goal.level === 'chapter' && !goal.filePath && destinations.has(goal.id)
        ? Object.freeze({ ...goal, filePath: destinations.get(goal.id) })
        : goal
    );
  state.ignoredNotes = [...ignored];
  return state;
}

// A scoped, frozen journal is replaced on append, external edit, rename
// mapping or work switch. Only the historical view is reusable. Current text,
// review status, task retirement and goal projections must run on every read.
const journals = new WeakMap<readonly NovelEvent[], ReducedState>();
export function reduceEvents(events: readonly NovelEvent[]): ReducedState {
  if (!Object.isFrozen(events)) return projectJournal(events);
  let prior = journals.get(events);
  if (!prior) {
    prior = projectJournal(events);
    Object.freeze(prior.fileOrigins);
    Object.freeze(prior.taskOrder);
    journals.set(events, prior);
  }
  return {
    ...prior,
    ignoredNotes: prior.ignoredNotes.slice(),
    reviews: prior.reviews.slice(),
    goals: prior.goals.slice(),
    tasks: prior.tasks.slice(),
    comments: prior.comments.slice(),
    facts: prior.facts.slice(),
    proposals: prior.proposals.slice(),
    agentTasks: prior.agentTasks.slice(),
  };
}
