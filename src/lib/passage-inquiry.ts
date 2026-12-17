import { readingWindow } from '../shared/reading-question';
import type { AgentTaskRecord, Passage } from '../shared/types';
import type { BufferState } from './document-session';
import { sha256 } from './format';

export interface Inquiry {
  draft: BufferState;
  passage: Passage;
  previous?: string;
  selectedOnly?: true;
  window: ReturnType<typeof readingWindow>;
}

export function prepareInquiry(
  draft: BufferState,
  passage: Passage,
  previous?: string,
  selectedOnly?: true
): Inquiry {
  if (
    draft.conflict ||
    draft.path !== passage.filePath ||
    draft.content.slice(passage.start, passage.end) !== passage.quote
  )
    throw new Error('稿件已改动，请从当前稿重新选段。');
  return { draft, passage, previous, selectedOnly, window: readingWindow(draft.content, passage) };
}

export function matchesSpot(run: AgentTaskRecord, draft: Pick<BufferState, 'path' | 'workId'>, hash: string) {
  return (
    run.role === 'observer' &&
    (run.observation === 'automatic' || run.observation === 'selection') &&
    run.state === 'completed' &&
    !run.retiredScope &&
    !run.removedFiles?.length &&
    (!run.workId || run.workId === draft.workId) &&
    run.scope.length === 1 &&
    run.scope[0] === draft.path &&
    !!hash &&
    run.snapshotHash === hash
  );
}

// A reply contains a short citation. The original selected text is often much
// longer. Never broaden the scope from a citation or an old draft.
export async function priorInquiry(draft: BufferState, run?: AgentTaskRecord) {
  if (
    !run ||
    run.observation !== 'selection' ||
    !run.readingRange ||
    run.checkedWriterId ||
    !matchesSpot(run, draft, run.snapshotHash ?? '') ||
    run.snapshotHash !== (await sha256(draft.content))
  )
    throw new Error('原选段与当前稿对不上，请在正文里重新选段。');
  const { start, end } = run.readingRange;
  return prepareInquiry(
    draft,
    { start, end, quote: draft.content.slice(start, end), filePath: draft.path, hash: run.snapshotHash },
    run.readingQuestion,
    run.selectedOnly
  );
}
