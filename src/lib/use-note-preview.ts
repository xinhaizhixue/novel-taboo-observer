import { useEffect, useState } from 'react';
import { noteSources, type StoryCandidate } from '../shared/story';
import type { FileReadResult, ProjectState, StoryDraft, StoryFact, WorkbenchApi } from '../shared/types';
import { visibleQuote } from '../shared/manuscript';
import { viewScope } from '../shared/work-scope';
import { errorMessage, chapterLabel } from './format';

type Source = NonNullable<StoryDraft['recheckedSources']>[number];
type Preview = {
  note: StoryCandidate;
  book: string;
  rows: Array<{ source: Source; before: string; after: string }>;
};

const bookKey = (project: ProjectState) => JSON.stringify(viewScope(project));
const changed = '原文又有变化。请关掉这个窗口，在最新稿上重新核对。';

function checkFile(project: ProjectState, path: string, dirty?: string) {
  if (path === dirty) throw new Error('请先保存涉及的章节，再核对旧稿线索。');
  const file = project.files.find((row) => row.path === path && row.category === 'manuscript');
  if (!file?.hash) throw new Error('在本部找不到原章节的当前版本。请从正文重新选取。');
  return file.hash;
}

// Only read a chapter when the author asks about this particular old clue.
// No automatic relocation or promotion on refresh.
export async function previewOldNote(
  note: StoryCandidate,
  project: ProjectState,
  dirty: string | undefined,
  read: WorkbenchApi['readFile']
): Promise<Preview> {
  const sources = noteSources(note).map(({filePath, quote, hash}) => ({filePath, quote, hash}));
  const rows = await previewSources(sources, project, dirty, read);
  return { book: bookKey(project), note, rows };
}

export async function previewSources(
  sources: StoryFact['evidence'],
  project: ProjectState,
  dirty: string | undefined,
  read: WorkbenchApi['readFile']
) {
  const versions = new Map<string, FileReadResult>();
  const scope = viewScope(project);
  const rows: Preview['rows'] = [];
  for (const { filePath, quote, hash: originalHash, start } of sources) {
    if (!originalHash || !quote.trim() || quote.length > 2000)
      throw new Error('原记录缺少可核对的版本或引文。请从正文重新选取。');
    const hash = checkFile(project, filePath, dirty);
    const file = versions.get(filePath) ?? (await read(filePath, scope));
    if (file.path !== filePath || file.hash !== hash) throw new Error(changed);
    versions.set(filePath, file);
    const same = hash === originalHash && start !== undefined;
    const at = same ? start : file.content.indexOf(quote);
    if (at < 0 || (!same && at !== file.content.lastIndexOf(quote)) ||
        !visibleQuote(file.content, quote, at))
      throw new Error(
        chapterLabel(filePath) +
          ' · ' +
          (at < 0 || !visibleQuote(file.content, quote, at)
            ? '现稿已经找不到这句话。请在正文中选取新的出处。'
            : '现稿中有多处相同的原句。请在正文中选定具体位置。')
      );
    const end = at + quote.length;
    rows.push({
      source: { filePath, quote, originalHash, hash },
      before: (at > 80 ? '…' : '') + file.content.slice(Math.max(0, at - 80), at),
      after: file.content.slice(end, end + 80) + (end + 80 < file.content.length ? '…' : ''),
    });
  }
  return rows;
}

export function useNotePreview(candidate: StoryCandidate | undefined, project: ProjectState, dirty?: string) {
  const note = candidate && !candidate.current ? candidate : undefined;
  const [result, setResult] = useState<Preview | { note: StoryCandidate; error: string }>();
  // Hold the versions that were actually shown. Refreshing the workbench must
  // never silently switch the evidence while the author edits the statement.
  useEffect(() => {
    if (!note) return;
    let open = true;
    void previewOldNote(note, project, dirty, (path, scope) => window.workbench.readFile(path, scope))
      .then((value) => {
        if (open) setResult(value);
      })
      .catch((cause) => {
        if (open) setResult({ note, error: errorMessage(cause) });
      });
    return () => {
      open = false;
    };
  }, [note]);
  if (!note) return;
  if (!result || result.note !== note) return { message: '正在现稿中查找原句…' };
  if ('error' in result) return { error: result.error };
  try {
    if (
      result.book !== bookKey(project) ||
      project.ignoredNotes?.includes(note.id) ||
      project.facts.some((f) => f.sourceNote === note.id)
    )
      throw new Error('原记录已经变化，请重新选择。');
    for (const { source } of result.rows)
      if (checkFile(project, source.filePath, dirty) !== source.hash) throw new Error(changed);
  } catch (cause) {
    return { error: errorMessage(cause) };
  }
  return { rows: result.rows };
}
