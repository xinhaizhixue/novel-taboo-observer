import type { NavigationProposal, ProjectState, StoryRoute } from './types.js';

type DirectionBook = Pick<ProjectState, 'proposals'>;
export function chosenDirection(book: DirectionBook, route: StoryRoute) {
  return book.proposals.find((entry) => entry.status === 'confirmed' && entry.selectedRouteId === route.id);
}
export function mergedDirection(proposal?: NavigationProposal) {
  return (proposal?.selectedRouteIds?.length ?? 0) > 1;
}

function futureBeats(route: StoryRoute) {
  return [
    route.causalChain.length ? '可选推进 · ' + route.causalChain.join(' → ') : '',
    route.requiredSetup.length ? '待铺垫 · ' + route.requiredSetup.join('、') : '',
  ].filter(Boolean);
}

// A merged pitch comes from the author's own words. Combining every hook
// would quietly put declined material back into the writer's instructions.
export function directionMemo(book: DirectionBook, route: StoryRoute) {
  const plan = chosenDirection(book, route);
  const merged = mergedDirection(plan);
  return [
    '## 选定方向 · ' + route.title,
    (merged ? '我的取舍 · ' : '') + route.pitch,
    ...(!merged
      ? [route.firstChapterGoal ? '下一场 · ' + route.firstChapterGoal : '', ...futureBeats(route)]
      : []),
    plan?.authorConstraints?.length ? '写时保留 · ' + plan.authorConstraints.join('　') : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function nextScene(book: DirectionBook, route: StoryRoute) {
  const plan = chosenDirection(book, route);
  const merged = mergedDirection(plan);
  return [
    '接着当前稿写下一场。下列内容是创作方向，先核对正文写到了哪里，已经发生的情节别再演一遍。',
    (merged ? '按我的组合取舍 · ' : '方向 · ') + route.pitch,
    ...(!merged
      ? [
          route.firstChapterGoal ? '尚未写到时可从这里切入 · ' + route.firstChapterGoal : '',
          ...futureBeats(route),
        ]
      : []),
    ...(plan?.authorConstraints ?? []),
  ]
    .filter(Boolean)
    .join('\n');
}

export function plannedBeats(entry: NavigationProposal) {
  const chosen = entry.routes.find((route) => route.id === entry.selectedRouteId);
  if (!chosen || entry.status !== 'confirmed' || mergedDirection(entry)) return [];
  return futureBeats(chosen);
}
