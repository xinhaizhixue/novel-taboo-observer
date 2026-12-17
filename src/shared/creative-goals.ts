import type { Goal } from './types.js';

export type GoalScope = 'work' | 'volume' | 'chapter';

export function chapterVolume(file: string) {
  if (!file.startsWith('manuscript/')) return;
  const name = file.slice(0, file.lastIndexOf('/'));
  return /^manuscript(?:\/work-\d+)?$/.test(name) ? undefined : name;
}

export function goalScope(goal: Pick<Goal, 'filePath' | 'level'>): GoalScope | undefined {
  if (goal.level === 'series' || goal.level === 'work') return 'work';
  if (goal.filePath) {
    if (goal.level === 'volume') return 'volume';
    if (goal.level === 'chapter' || goal.level === 'scene') return 'chapter';
  }
}
export function sameGoalScope(a: Pick<Goal, 'filePath' | 'level'>, b: Pick<Goal, 'filePath' | 'level'>) {
  const level = goalScope(a);
  return !!level && level === goalScope(b) && (level === 'work' || a.filePath === b.filePath);
}

const order = ['author-pinned', 'active-task', 'confirmed-plan', 'agent-suggestion'];

/** The chapter the author is working on and reference chapters have separate goals.
 * Unbound local plans remain visible for adoption, never treated as global directions. */
export function goalsAt(goals: readonly Goal[], file?: string) {
  const selected: Partial<Record<GoalScope, Goal>> = {};
  const volume = file && chapterVolume(file);
  for (const row of goals) {
    const level = goalScope(row);
    if (row.status !== 'active' || !level) continue;
    if (level === 'volume' && (!volume || row.filePath !== volume)) continue;
    if (level === 'chapter' && (!file || row.filePath !== file)) continue;
    const prior = selected[level];
    const rank = order.indexOf(row.authority);
    if (rank < 0) continue;
    if (
      !prior ||
      rank < order.indexOf(prior.authority) ||
      (rank === order.indexOf(prior.authority) && (row.updatedAt ?? '') >= (prior.updatedAt ?? ''))
    )
      selected[level] = row;
  }
  return selected;
}

export function primaryGoal(goals: readonly Goal[], file?: string) {
  const selected = goalsAt(goals, file);
  return selected.chapter ?? selected.volume ?? selected.work;
}

export function isBlankGoal(goal: Goal) {
  return (
    goal.level === 'work' &&
    goal.authority === 'agent-suggestion' &&
    goal.title === '自由创作' &&
    !goal.description?.trim() &&
    !goal.target
  );
}
