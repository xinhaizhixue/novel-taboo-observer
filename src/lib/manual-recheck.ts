import type { BufferState } from './document-session';
import { documentScope, sameDocumentScope, type DocumentScope } from './document-session';
import { pinRecheck } from '../shared/recheck';
import type { ObserverComment, RecheckPin } from '../shared/types';
import type { ReviewVisit } from './evidence-navigation';

/** Only the explicit “我来改” action starts this short-lived bookmark.
 * Opening a report, clicking a citation or a comment title does not. */
export type ManualChange = DocumentScope & {
  editorId: number;
  path: string;
  version: number;
  pin: RecheckPin;
};

export function beginChange(note: ObserverComment, draft: BufferState, origin?: ReviewVisit, sidebar?: true):
  ManualChange | undefined {
  const place = origin && ('desk' in origin ? origin.desk : origin.feedback);
  if (origin ? place?.control !== 'locate' || place.id !== note.id : !sidebar) return;
  if (note.status !== 'accepted' || note.version !== 'current' || draft.editorId === undefined ||
      draft.path !== note.anchor.filePath || draft.diskHash !== note.anchor.snapshotHash ||
      !saved(draft)) return;
  return { ...documentScope(draft), editorId: draft.editorId, path: draft.path, version: draft.version,
    pin: pinRecheck(note) };
}

function saved(draft: BufferState) {
  return draft.state === 'saved' && draft.content === draft.savedContent && !draft.composing &&
    !draft.conflict && !draft.unverifiedBase && !draft.mergeDraft && !draft.mergeComposing;
}

export function changedNote(mark: ManualChange | undefined, draft: BufferState | null, rows: ObserverComment[]) {
  if (!mark || !draft || !saved(draft) || draft.editorId !== mark.editorId ||
      !sameDocumentScope(draft, mark) || draft.path !== mark.path ||
      draft.version <= mark.version || draft.diskHash === mark.pin.hash) return;
  const row = rows.find(note => note.id === mark.pin.id);
  if (!row || row.version !== 'needs-review' || row.status !== 'accepted' ||
      row.anchor.filePath !== mark.path) return;
  const pin = pinRecheck(row);
  if (pin.version === mark.pin.version && pin.hash === mark.pin.hash && pin.updatedAt === mark.pin.updatedAt)
    return row;
}
