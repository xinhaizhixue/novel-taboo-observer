import { feedbackExample, explainedChoices, memoryShortfall } from '../../../src/shared/author-decisions.js';
import type { ContextItem, ContextPack, ContextRequest, ProjectState } from '../../../src/shared/types.js';
import { now, hashText, uid } from '../utils.js';

export function memoryContext(
  state: ProjectState,
  input: ContextRequest,
  budget: number,
  preferences?: ContextPack
): ContextPack {
  const projectId = state.manifest.projectId,
    workId = state.manifest.activeWorkId;
  const previous =
    preferences &&
    preferences.role === 'memory-curator' &&
    preferences.workId === workId &&
    preferences.projectId === projectId &&
    preferences.task === input.task
      ? preferences.items
      : undefined;
  const items: ContextItem[] = [];
  const gaps: string[] = [];
  let used = 0;
  for (const note of previous ?? []) {
    if (note.kind !== 'author-note' || !note.content.trim()) continue;
    if (note.included) used += note.content.length;
    if (used > budget) throw new Error('本轮补充过长，请缩短后再试。');
    items.push({
      id: note.id,
      kind: 'author-note',
      title: '作者补充',
      content: note.content,
      source: 'author://task-context',
      characters: note.content.length,
      reason: '本轮说明，不作为历史取舍依据',
      included: note.included,
      manual: true,
    });
  }
  const previousChoices = new Map(
    previous?.filter((item) => item.kind === 'author-feedback').map((item) => [item.source, item])
  );
  const choices = explainedChoices(state.comments);
  let omitted = 0,
    selected = 0;
  for (const [index, entry] of choices.entries()) {
    const source =
      'feedback://' + encodeURIComponent(entry.id) + '/' + encodeURIComponent(entry.latestAuthorFeedback.id);
    const old = previousChoices.get(source);
    const content = JSON.stringify({ recentAuthorFeedback: [entry] });
    const hash = hashText(content);
    // Never include a newer decision behind the user's back after a preview.
    const wanted = !previous || (!!old?.included && old.hash === hash);
    const characters = feedbackExample(entry, selected).text.length;
    const included = wanted && characters + used <= budget;
    if (wanted && !included) omitted++;
    if (included) {
      used += characters;
      selected++;
    }
    items.push({
      id: uid('ctx'),
      kind: 'author-feedback',
      source,
      hash,
      content,
      characters,
      included,
      manual: old?.manual,
      title: '作者取舍 ' + (index + 1) + ' · ' + entry.anchor.filePath.split('/').pop(),
      reason: '当时的原句与作者的解释。仅用于提炼候选，可能与现稿不同。',
    });
  }
  const shortfall = memoryShortfall(items);
  if (shortfall) gaps.push(shortfall);
  if (omitted) gaps.push('有 ' + omitted + ' 条取舍超过材料上限，本轮没有选中。');
  const inputHash = hashText(
    JSON.stringify([
      projectId,
      workId,
      input.task,
      'memory-curator',
      items.filter((item) => item.included).map((item) => [item.source, item.hash ?? hashText(item.content)]),
    ])
  );
  return {
    id: uid('context'),
    createdAt: now(),
    workId,
    projectId,
    role: 'memory-curator',
    budget,
    task: input.task,
    items,
    characters: used,
    readPaths: [],
    writePaths: [],
    inputHash,
    gaps,
  };
}
