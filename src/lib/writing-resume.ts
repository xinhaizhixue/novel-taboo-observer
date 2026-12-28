import type { ProjectState } from '../shared/types';
import { viewScope, within } from '../shared/work-scope';
import { resumeChapter } from '../shared/creative-actions';
import { manuscriptBody } from '../shared/manuscript';
import { sameDocumentScope, type BufferState } from './document-session';

/** The book can be saved at one chapter while another still holds the
 * author's uncommitted work. Browsing a clean file does not move this point. */
export function writingResume(project: ProjectState, draft?: BufferState | null, choice?: string) {
  const root = project.manifest.works?.find((w) => w.id === project.manifest.activeWorkId)?.manuscriptRoot;
  const chapters = project.files.filter(
    (f) => f.category === 'manuscript' && !f.unreadable && (!root || within(root, f.path))
  );
  const active =
    draft &&
    (draft.composing || draft.state === 'dirty' || draft.state === 'saving' || draft.state === 'conflict') &&
    sameDocumentScope(draft, viewScope(project)) &&
    chapters.some((f) => f.path === draft.path)
      ? draft
      : undefined;
  // A correction near the beginning should not move story progress backwards.
  // Keep an unsaved draft or a deliberately opened blank (including gaps before later chapters) in front.
  const lastPath = resumeChapter({ ...project, files: chapters });
  const last = chapters.findIndex((row) => row.path === lastPath);
  let final = chapters.length - 1;
  while (final >= 0 && !chapters[final].bodyCharacters) --final;
  const end = chapters[final]?.path;
  const edited = !active && last >= 0 && last < final && chapters[last].bodyCharacters ? lastPath : undefined;
  const chapter = active?.path ?? (edited && choice !== edited ? end : lastPath);
  const index = chapters.findIndex((row) => row.path === chapter);
  const file = chapters[index];
  const fresh = !project.manuscriptStats.draftedChapterCount && !active;
  const empty = !active && !!file && file.bodyCharacters === 0 && !fresh;
  // Previewing the previous ending must never change the target or read ahead.
  let tail = empty ? undefined : chapter;
  if (empty) {
    for (let i = index - 1; i >= 0; i--) {
      const row = chapters[i];
      if (row.category === 'manuscript' && !row.unreadable && row.bodyCharacters) {
        tail = row.path;
        break;
      }
    }
  }
  return { chapter, tail, active, fresh, empty, end, edited, modifiedAt: file?.modifiedAt };
}

export type DiscussionLocation =
  | {kind:'ready'; chapter:string}
  | {kind:'empty'}
  | {kind:'moved'; from:string; next?:string};

/** Returning from a parked conversation must not silently change its target.
 * Offer the open blank only when it follows the chapter we were writing. */
export function discussionLocation(project:ProjectState, draft?:BufferState|null, from?:string):DiscussionLocation {
  const {chapter,tail,empty,end}=writingResume(project,draft,from);
  if (!from || chapter===from) return chapter ? {kind:'ready',chapter} : {kind:'empty'};
  if (chapter && empty && tail===from && end===from && draft?.path===chapter &&
      sameDocumentScope(draft,viewScope(project)) && draft.state==='saved' &&
      !draft.composing && !draft.conflict && !draft.unverifiedBase &&
      draft.content===draft.savedContent && !manuscriptBody(draft.content).trim() &&
      draft.diskHash && project.files.some(f=>f.path===chapter && f.hash===draft.diskHash))
    return {kind:'moved',from,next:chapter};
  return {kind:'moved',from};
}
