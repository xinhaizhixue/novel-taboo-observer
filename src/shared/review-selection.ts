import { REVIEW_BUDGET, reviewLength } from './review-plan.js';
import { storyOrder } from './story-range.js';
import type { ObserverComment, ObserverRunRequest, ProjectFile, ProjectState, ReviewScope } from './types.js';

/** A hash alone cannot distinguish two chapters containing the same text.
 * Accept an unnamed reference only for a single explicit read path. */
export function comparisonPath(paths?: string[], selected?: string) {
  if (!Array.isArray(paths)) return;
  const path = selected === undefined && paths.length === 1 ? paths[0] : selected;
  if (typeof path === 'string' && path && paths.filter(p => p === path).length === 1) return path;
}

/** A blank target can be written. The earlier source must already exist in full. */
export function deliveryReferences(files: ProjectFile[], primary: string, references: string[]) {
  const { chapters, positions } = storyOrder(files);
  const wanted = new Set(references);
  const before = (positions.get(primary) ?? 0) - 1;
  return chapters.filter((row, index) =>
    index < before && wanted.has(row.path) && row.hash && row.bodyCharacters && !row.unreadable
  );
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

// A hand edit can still need the passage that prompted the original note.
// undefined = no prior comparison. null = tell the author it cannot travel.
export function originalComparison(note: ObserverComment, state: Pick<ProjectState, 'reviews' | 'files'>) {
  const report = state.reviews?.find(row => row.taskId === note.taskId);
  const extra = report?.earlierReference;
  if (!report || !extra) return;
  const path = note.anchor.filePath;
  const main = report.sources.find(row => !row.referenceOnly && row.filePath === path);
  const prior = report.sources.find(row => row.referenceOnly && row.filePath === extra);
  if (report.scope !== 'chapter' || report.sourceRemoved || report.orderChanged ||
      !report.commentIds.includes(note.id) || !prior?.hash || main?.hash !== note.anchor.snapshotHash ||
      note.status !== 'accepted' || note.version !== 'needs-review') return null;
  try {
    const versions = reviewVersions(storyOrder(state.files).chapters, path, 'chapter', undefined, extra);
    if (versions.referenceHashes[extra] !== prior.hash || versions.expectedHashes[path] === main.hash) return null;
    return { ...versions, earlierReference: extra, reviewScope: 'chapter' as const };
  } catch {
    return null;
  }
}

function chosenRecheck(input: ObserverRunRequest) {
  return input.mode === 'review' && input.reviewScope === 'chapter' &&
    !input.reviewPaths && !input.sourceWriterTaskId && !input.commentId && !input.force &&
    Array.isArray(input.recheckPins) && input.recheckPins.length > 0;
}

/** The original note and reference are checked again against the event log. */
export function canCompareChapter(input: ObserverRunRequest) {
  return input.reviewScope === 'chapter' && !input.batchId && !input.commentId &&
    ((input.mode === 'manual' && !input.recheckPins) ||
      (chosenRecheck(input) && input.recheckPins?.length === 1 && !input.reuseReadingId && !input.comparisonQuestions));
}

// A marker names a version, never a new path to open. The backend builds
// the actual bundle independently and requires equality before a paid call.
export function reviewPins(input: ObserverRunRequest) {
  const { reviewScope, reviewPaths, expectedHashes, referenceHashes, snapshot, earlierReference } = input;
  if (earlierReference !== undefined &&
      (!canCompareChapter(input) || typeof earlierReference !== 'string' ||
       !earlierReference || earlierReference === snapshot.filePath || !referenceHashes ||
       !Object.hasOwn(referenceHashes, earlierReference)))
    throw new Error('请在审改的本章精读中重新选择对照章。');
  if (!reviewScope && !reviewPaths && !expectedHashes && !referenceHashes) return {};
  // A desk recheck pins one chapter and the original decisions as well.
  // It never expands a comment into a sequence or inherits a Writer task.
  if (
    (input.mode !== 'manual' && !chosenRecheck(input)) ||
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
