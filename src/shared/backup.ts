const baseline = new Set([
  'before-move',
  'before-manuscript-edit',
  'before-manuscript-undo',
  'before-writer',
  'after-writer',
  'revision-candidate',
  'writer-opening',
  'before-round-restore',
  'before-history-restore',
  'before-conflict-resolution',
  'before-conflict-external',
]);

/** Generated checkpoints stay in history without causing a crash reminder.
 * Keep accepting old and unknown reasons to surface possible lost edits. */
export function isDraftReason(reason: string) {
  return !baseline.has(reason);
}
