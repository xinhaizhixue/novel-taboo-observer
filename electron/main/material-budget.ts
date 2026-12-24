import type { FeedbackPicker } from './feedback-context.js';
import type { ContextItem, ContextPack } from '../../src/shared/types.js';
import { windowText } from './materials.js';

export interface MaterialCandidate extends ContextItem {
  score: number;
  fixed?: boolean;
  essential?: boolean;
  requested?: boolean;
  style?: boolean;
  listedBy?: MaterialCandidate | 'author';
}
interface Allocation<T> {
  candidates: MaterialCandidate[];
  feedback?: FeedbackPicker;
  budget: number;
  manual: Map<string, boolean>;
  preview?: ContextPack;
  relevantFacts: T[];
}
// Keep each goal and fact intact. A fragment can reverse an author's negation
// or separate a later reveal from the chapter where it belongs.
function condense<T>(state: MaterialCandidate, facts: T[], room: number, budget: number) {
  const { currentGoal, broaderGoals, scopedGoals } = JSON.parse(state.content);
  const hasGoals = Boolean(currentGoal || scopedGoals?.length);
  const compact = { currentGoal, broaderGoals, scopedGoals };
  const kept: T[] = [];
  let content = hasGoals ? JSON.stringify({ ...compact, relevantFacts: kept }) : '';
  const useGoals = hasGoals && content.length <= room;
  if (!useGoals) content = '';
  const max = Math.min(room, Math.floor(budget * 0.4), 4000);
  for (const fact of facts) {
    const next = JSON.stringify({ ...(useGoals ? compact : {}), relevantFacts: [...kept, fact] });
    if (next.length > max) continue;
    kept.push(fact);
    content = next;
  }
  if (!content) return;
  const keptLabel = [useGoals && '当前目标', kept.length && kept.length + ' 条相关事实']
    .filter(Boolean)
    .join('和');
  const reason =
    (hasGoals && !useGoals ? '目标未能完整带入，请在本轮补充最重要的要求。' : '') +
    '材料上限内优先保留' +
    keptLabel +
    '。未列出的内容请回故事资料、任务或审改查看。';
  Object.assign(state, {
    title: '优先保留的' + (useGoals ? (kept.length ? '目标与相关事实' : '当前目标') : '相关事实'),
    content,
    characters: content.length,
    truncated: true,
    reason,
  });
  return { kept, reason, useGoals };
}
const key = (item: ContextItem) => item.kind + ':' + item.source;

/** The caller supplies fresh per-request candidates. Only selected items count towards the limit.
 * A preview is a closed set. Unticking one item cannot add uninspected material. */
export function allocateMaterials<T>({
  candidates,
  budget,
  manual,
  preview,
  relevantFacts,
  feedback,
}: Allocation<T>) {
  for (const row of candidates) {
    const chosen = manual.get(key(row));
    if (chosen !== undefined && !row.fixed) {
      row.manual = true;
      row.fixed = chosen;
      row.included = chosen;
    }
  }
  const selection = preview?.previewed
    ? new Set(preview.items.filter((row) => row.included).map(key))
    : undefined;
  const available = candidates
    .filter((item) => !item.manual || item.included)
    .sort((a, b) => b.score - a.score);
  const ranked = selection ? available.filter((item) => item.fixed || selection.has(key(item))) : available;
  let used = 0;
  for (const row of ranked) {
    row.included = Boolean(row.fixed);
    if (row.included) used += row.characters;
  }
  if (used > budget) throw new Error('本次必须保留的正文和补充说明超过材料上限，请减少所选章节或缩小选段。');
  function include(item?: MaterialCandidate) {
    if (item && !item.included && used + item.characters <= budget) {
      item.included = true;
      used += item.characters;
    }
  }
  ranked.filter((row) => row.kind === 'reading-advice' || row.requested).forEach(include);
  // A reference omitted by the user, preview or budget contributes no hint.
  let promoted = false;
  for (const row of ranked) {
    const via = row.listedBy;
    if (!via || (via !== 'author' && !via.included)) continue;
    row.score = Math.max(170, row.score);
    row.retrieval ??= 'named';
    row.reason = (via === 'author' ? '本轮要求' : '指定参考「' + via.title + '」') +
      '列出的前文章号。' + (row.historySpan ? row.reason : '请核对这章是否相关。');
    promoted = true;
  }
  if (promoted) ranked.sort((a, b) => b.score - a.score);
  ranked.filter((row) => row.kind === 'author-profile').forEach(include);
  let missingFeedback = 0;
  if (feedback) {
    // Reserve the actual lead-in before considering decisions about that text.
    if (budget >= 12000) include(ranked.find((row) => row.retrieval === 'previous'));
    const feedbackKey = 'author-feedback:.novel/events/';
    const choice = manual.get(feedbackKey);
    const wanted = choice ?? (!selection || selection.has(feedbackKey));
    const previous = selection ? preview?.items.find((item) => key(item) === feedbackKey) : undefined;
    const sources = new Set(
      ranked.filter((row) => row.kind === 'manuscript' && row.included).map((row) => row.source)
    );
    // An empty initial offer is closed too. Keep its overflow warning stable
    // when the same preview is verified immediately before sending.
    const restrict = selection && !previous ? [] : previous?.decisionKeys;
    const { item, omitted } = feedback(wanted ? budget - used : budget, sources, restrict);
    if (wanted || (!previous && choice !== false)) missingFeedback = omitted;
    if (choice === true && (!item || previous?.decisionKeys?.some((id) => !item.decisionKeys?.includes(id))))
      throw new Error('勾选的作者取舍放不下或原句有变，请减少材料或重新预览。');
    if (item) {
      if (choice !== undefined) item.manual = true;
      candidates.push(item);
      if (choice !== false) available.push(item);
      if (wanted) include(item);
    }
  }
  ranked.filter((row) => row.style).forEach(include);
  for (const kind of ['canon', 'planning']) {
    const rows = ranked.filter((row) => row.kind === kind && !row.style);
    if (!rows.some((row) => row.included)) include(rows[0]);
  }
  if (budget >= 12000)
    ranked
      .filter((row) => (row.essential || row.retrieval) && !row.included)
      .slice(0, 2)
      .forEach(include);
  const state = ranked.find((row) => row.kind === 'workbench-state');
  let directionsKept = true;
  let offeredFacts = relevantFacts,
    reduced = '';
  if (state && !state.included && used + state.characters > budget) {
    const fitted = condense(state, relevantFacts, budget - used, budget);
    if (fitted) {
      directionsKept = fitted.useGoals;
      offeredFacts = fitted.kept;
      reduced = fitted.reason;
    }
  }
  include(state);
  // A candidate created only by a dropped reference has no independent score.
  for (const row of ranked) if (!row.listedBy || row.score > 0 || row.manual) include(row);
  return {
    available,
    used,
    missingFeedback,
    offeredFacts,
    reduced,
    usedState: !!state?.included,
    directionsKept,
  };
}

/** Never expose internal weights as model input. An unselected excerpt is for browsing only. */
export function materialPreview(
  candidates: MaterialCandidate[],
  available: MaterialCandidate[]
): ContextItem[] {
  const visible = candidates.filter(
    (item) => item.included || item.manual || item.requested || item.style || item.kind !== 'manuscript'
  );
  visible.push(
    ...available
      .filter((item) => !item.included && !item.manual && !item.requested && item.kind === 'manuscript' &&
        (!item.listedBy || item.score > 0))
      .slice(0, 6)
  );
  return visible.map(
    ({ score: _score, fixed: _fixed, essential: _essential, requested: _requested, listedBy: _via, style, ...item }) =>
      !item.included &&
      (!style || item.content.length > 80000) &&
      item.content.length > 200 &&
      ['manuscript', 'canon', 'planning', 'research', 'decision'].includes(item.kind)
        ? { ...item, content: windowText(item.content, 0, 190) + '…', previewOnly: true }
        : item
  );
}
