import { REVIEW_BUDGET, reviewLength } from './review-plan.js';
import { storyOrder } from './story-range.js';
import type { ObserverRunRequest, ProjectFile, ReviewScope } from './types.js';

/** A blank target can be written. The earlier source must already exist in full. */
export function deliveryReference(files: ProjectFile[], primary: string, reference: string) {
  const { chapters, positions } = storyOrder(files);
  const index = positions.get(reference);
  if (index === undefined || index >= (positions.get(primary) ?? 0) - 1) return;
  const row = chapters[index];
  if (row.hash && row.bodyCharacters && !row.unreadable) return row;
}

// Match buildReviewBundle's order and budget, including an empty chapter
// between two drafted chapters. It must not silently add more references.
export function chapterReferences(files: ProjectFile[], primary: string) {
  const chapters = files.filter((file) => file.category === 'manuscript');
  const index = chapters.findIndex((file) => file.path === primary);
  if (index < 0) return [];
  let available = REVIEW_BUDGET - reviewLength(chapters[index]);
  return chapters.filter((other, i) => {
    if (!other.bodyCharacters || Math.abs(i - index) !== 1 || reviewLength(other) > available) return false;
    available -= reviewLength(other);
    return true;
  });
}

export function reviewVersions(
  files: ProjectFile[],
  primary: string,
  scope: ReviewScope,
  requested?: string[],
  earlierReference?: string
) {
  const paths = scope === 'sequence' ? requested : [primary];
  if (!paths?.length || paths.at(-1) !== primary) throw new Error('章节范围已变，请重新选择要读的正文。');
  const index = new Map(files.filter((row) => row.category === 'manuscript').map((file) => [file.path, file]));
  const expectedHashes = Object.fromEntries(
    paths.map((name) => {
      const row = index.get(name);
      if (!row?.hash || !row.bodyCharacters) throw new Error('有章节尚未写入正文或已经移走，请重新选择。');
      return [name, row.hash];
    })
  );
  const refs = scope === 'chapter' ? chapterReferences(files, primary) : [];
  if (earlierReference !== undefined) {
    const paths = [...index.keys()];
    const extra = index.get(earlierReference);
    if (scope !== 'chapter' || !extra?.hash || !extra.bodyCharacters || extra.unreadable ||
        paths.indexOf(earlierReference) >= paths.indexOf(primary) - 1)
      throw new Error('对照章已变动，请重新选择较早的正文。');
    if ([index.get(primary)!, ...refs, extra].reduce((n, row) => n + reviewLength(row), 0) > REVIEW_BUDGET)
      throw new Error('加上这章超过 48,000 字符，请另选对照章。');
    refs.push(extra);
  }
  const referenceHashes = Object.fromEntries(refs.map((file) => [file.path, file.hash ?? '']));
  return { expectedHashes, referenceHashes };
}

// A marker names a version, never a new path to open. The backend builds
// the actual bundle independently and requires equality before a paid call.
export function reviewPins(input: ObserverRunRequest) {
  const { reviewScope, reviewPaths, expectedHashes, referenceHashes, snapshot, earlierReference } = input;
  if (earlierReference !== undefined &&
      (input.mode !== 'manual' || reviewScope !== 'chapter' || typeof earlierReference !== 'string' ||
       !earlierReference || earlierReference === snapshot.filePath || !referenceHashes ||
       !Object.hasOwn(referenceHashes, earlierReference) || input.recheckPins || input.commentId || input.batchId))
    throw new Error('请在审改的本章精读中重新选择对照章。');
  if (!reviewScope && !reviewPaths && !expectedHashes && !referenceHashes) return {};
  // A desk recheck pins one chapter and the original decisions as well.
  // It never expands a comment into a sequence or inherits a Writer task.
  const selectedRecheck =
    input.mode === 'review' &&
    reviewScope === 'chapter' &&
    !reviewPaths &&
    !input.sourceWriterTaskId &&
    !input.commentId &&
    !input.force &&
    Array.isArray(input.recheckPins) &&
    input.recheckPins.length > 0;
  if (
    (input.mode !== 'manual' && !selectedRecheck) ||
    !reviewScope ||
    !['chapter', 'sequence'].includes(reviewScope)
  )
    throw new Error('请在审改里重新选择章节和范围。');
  const paths = reviewScope === 'chapter' ? [snapshot.filePath] : reviewPaths;
  const valid = (hash: string) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash);
  if (
    !paths?.length ||
    paths.at(-1) !== snapshot.filePath ||
    paths.length > 5 ||
    (reviewScope === 'sequence' && paths.length < 2) ||
    new Set(paths).size !== paths.length ||
    !expectedHashes ||
    Object.keys(expectedHashes).length !== paths.length ||
    paths.some((file) => !Object.hasOwn(expectedHashes, file) || !valid(expectedHashes[file])) ||
    expectedHashes[snapshot.filePath] !== snapshot.hash ||
    !referenceHashes ||
    Object.keys(referenceHashes).length > (earlierReference ? 3 : reviewScope === 'chapter' ? 2 : 0) ||
    !Object.values(referenceHashes).every(valid)
  )
    throw new Error('章节范围或版本已变化，请保存并重新选择要读的正文。');
  return { expectedHashes, referenceHashes };
}
