import { taskOrder } from '../../src/shared/task-progress.js';
import { goalsAt, isBlankGoal } from '../../src/shared/creative-goals.js';
import type {
  ContextRequest,
  CreativeTask,
  Goal,
  ObserverComment,
  ProjectState,
} from '../../src/shared/types.js';
import { readingObservations } from './reading-context.js';

// Reference chapters can supply evidence without becoming writing goals.
// Reviewed targets come only from the main process's validated reading bundle.
export function sceneDirections(state: ProjectState, input: ContextRequest, reviewed?: readonly string[]) {
  const targets = new Set(input.role === 'observer' && reviewed?.length ? reviewed : input.writePaths);
  if (!targets.size && input.filePath) targets.add(input.filePath);
  const chapters = [...targets].filter((path) => path.startsWith('manuscript/'));
  const chosen = new Set<Goal>();
  for (const file of chapters.length ? chapters : [undefined]) {
    const selected = goalsAt(state.goals ?? [], file);
    for (const goal of [selected.work, selected.volume, selected.chapter]) {
      if (goal && !isBlankGoal(goal)) chosen.add(goal);
    }
  }
  const goals = [...chosen];
  const multi = chapters.length > 1;
  const current = multi ? goals.find((goal) => !goal.filePath) : goals.at(-1);
  const others = goals.filter((goal) => goal !== current).map(goalInfo);
  return {
    targets,
    goals,
    material: {
      currentGoal: current && goalInfo(current),
      broaderGoals: !multi && others.length ? others : undefined,
      scopedGoals: multi && others.length ? others : undefined,
    },
  };
}

function goalInfo(goal: Goal) {
  const { title, description, level, authority, status, target, filePath } = goal;
  return { title, description, level, authority, status, target, filePath };
}

export function sceneGuidance(
  state: ProjectState,
  input: ContextRequest,
  scopedComments: ObserverComment[],
  unavailable: (path: string) => boolean,
  directions: ReturnType<typeof sceneDirections>
) {
  const { targets } = directions;
  const specific = targets.size > 0 && (input.role === 'writer' || input.role === 'observer');
  const reviews = input.role === 'observer' ? [] : readingObservations(state, targets, unavailable);
  // Do not feed the Writer a pending change via a review summary. A revision
  // request contains exactly the findings the author selected.
  const literaryReviews = input.role === 'writer' ? reviews.filter((row) => row.status === 'clear') : reviews;

  const planned = new Set(state.proposals.flatMap((row) => (row.resultTaskId ? [row.resultTaskId] : [])));
  const relevant = (row: CreativeTask) => {
    if (row.starter || (input.role === 'writer' && input.mode === 'revise')) return false;
    // A manually linked note is for navigation. Executing the note explicitly
    // carries its requirements once, in the task itself.
    if (row.id === input.intent?.creativeTaskId || (specific && !row.writePaths?.length)) return false;
    const chapters = [...row.links, ...(row.writePaths ?? []), ...(row.readPaths ?? [])].filter((path) =>
      path.startsWith('manuscript/')
    );
    if (chapters.some(unavailable)) return false;
    if (!specific) return true;
    // A reference is evidence, not the task to perform. A task mixing
    // chapters could reveal the unwritten consequence through its title.
    return chapters.length > 0 && chapters.every((path) => targets.has(path));
  };
  const compact = (row: CreativeTask) => ({
    title: row.title,
    status: row.status,
    kind: row.kind,
    assignee: row.assignee,
    whyNow: row.whyNow,
    known: planned.has(row.id) ? [] : row.known.slice(0, 3),
    missingDecisions: row.missingDecisions.slice(0, 2),
    completionCriteria: row.completionCriteria.slice(0, 2),
  });
  // An unrelated task near the top of the home screen cannot push a matching
  // chapter out of the window. Never include the generic onboarding task.
  const queue = specific
    ? state.tasks
        .filter((row) => row.status === 'now' || row.status === 'next')
        .filter(relevant)
        .sort(taskOrder)
    : state.continueCard.next.filter(relevant);
  const nextTasks = queue.slice(0, 3).map(compact);
  const blockers = state.continueCard.blockers.filter(relevant).slice(0, 3).map(compact);
  const openComments =
    input.role === 'writer' || input.role === 'observer' || input.mode === 'revise'
      ? []
      : scopedComments
          .filter((item) => item.status === 'open' && item.version === 'current')
          .slice(0, 5)
          .map((row) => ({
            id: row.id,
            issueType: row.issueType,
            severity: row.severity,
            summary: row.summary,
            suggestedAction: row.suggestedAction,
            status: row.status,
            anchor: { filePath: row.anchor.filePath, quote: row.anchor.quote },
          }));
  return { ...directions.material, literaryReviews, nextTasks, blockers, openComments };
}
