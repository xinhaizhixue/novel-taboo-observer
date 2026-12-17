import { wholeReadingRequest } from '../shared/reading-ref';
import { breakNear, characterEdges } from '../shared/prose-break';
import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import type { AgentTaskRecord, ManuscriptFinding, ProjectFile, ReadingSource } from '../shared/types';
import { hasDraftedChapter, withoutAuthorNotes, visibleQuote } from '../shared/manuscript';
import { editorText } from '../shared/text-position';
import { sameDraft, type BufferState } from './document-session';
import type { AssistantPreset } from './agent-followup';

export interface ReadingChoice {
  draft: BufferState;
  finding: ManuscriptFinding;
  run: AgentTaskRecord;
}

export function currentChoice(choice: ReadingChoice, live: BufferState | null, files: ProjectFile[]) {
  const { draft, finding, run } = choice;
  if (
    !live ||
    !sameDraft(live, draft) ||
    live.conflict ||
    live.composing ||
    live.state !== 'saved' ||
    live.content !== live.savedContent ||
    !finding.sources.length ||
    !run.findings?.includes(finding) ||
    run.retiredScope ||
    !finding.advice?.trim() ||
    (run.role === 'editor' ? finding.category !== 'structure' : finding.category !== 'voice') ||
    run.state !== 'completed' ||
    (run.workId && run.workId !== live.workId) ||
    (run.role !== 'editor' && run.role !== 'style-coach') ||
    finding.basis !== 'reading'
  )
    return false;
  const { start, end, filePath, hash, quote } = finding.sources[0];
  const edge = characterEdges(live.content);
  return (
    filePath === live.path &&
    live.diskHash === hash &&
    filePath.startsWith('manuscript/') &&
    !!hash &&
    !!quote &&
    quote.length <= 240 &&
    Number.isSafeInteger(end) &&
    end === start + quote.length &&
    visibleQuote(live.content, quote, start) &&
    edge(start) &&
    edge(end) &&
    finding.sources.every((ref) =>
      files.some(
        (file) =>
          file.path === ref.filePath &&
          file.category === 'manuscript' &&
          !file.unreadable &&
          file.hash === ref.hash
      )
    )
  );
}

// The finding is advice. Never inherit a previous write scope, a task or a personal note.
export function prepareReadingChange({ finding, run }: ReadingChoice, whole: boolean) {
  const source = finding.sources[0];
  const objective = whole
    ? wholeReadingRequest
    : finding.category === 'voice'
    ? '只润色这一处，保留原有口气和停顿。原句更合适就保留原文。'
    : '只在这处试另一种写法，接顺前后文，保留原意。原句更好时，请保留原文。';
  const choices = run.materialChoices?.filter((item) => !item.included) ?? [];
  const omittedFactIds = run.omittedFactIds;
  const retrySelection =
    choices.length || omittedFactIds?.length
      ? { fromReading: true, choices, omittedFactIds, notes: [], changed: false }
      : undefined;
  const preset: Partial<AssistantPreset> = {
    mode: finding.category === 'voice' ? 'polish' : 'revise',
    readingRef: {
      runId: run.id,
      index: run.findings?.indexOf(finding) ?? -1,
      range: whole ? 'chapter' : 'selection',
    },
    writePaths: [source.filePath],
    passage: whole ? undefined : source,
    retrySelection,
  };
  return { objective, preset };
}

export function readingTrial(draft: BufferState, source: ReadingSource) {
  const { start, end } = source;
  // Keep offsets in the original file. Remove notes only from each displayed side.
  const left = withoutAuthorNotes(draft.content.slice(0, start));
  const right = withoutAuthorNotes(draft.content.slice(end));
  const removed = draft.content.slice(0, start) + draft.content.slice(end);
  const changesVisibility = withoutAuthorNotes(removed) !== left + right;
  const remains = hasDraftedChapter(removed);
  return {
    before: left.length <= 280 ? left : '…' + left.slice(breakNear(left, left.length - 220, 60)),
    after: right.length <= 280 ? right : right.slice(0, breakNear(right, 220, 60)) + '…',
    canOmit: remains && !changesVisibility && visibleQuote(draft.content, source.quote, start),
    changesVisibility,
  };
}

/** Adopt through the same editor transaction as an author's own deletion.
 * Never touch the file directly. Preserve the editor's save, recovery and undo lifecycle. */
export function adoptOmission(
  view: EditorView | null,
  choice: ReadingChoice,
  live: BufferState | null,
  files: ProjectFile[]
) {
  if (
    !view?.dom.isConnected ||
    !live ||
    !currentChoice(choice, live, files) ||
    view.state.readOnly ||
    !view.state.facet(EditorView.editable) ||
    view.composing ||
    view.compositionStarted ||
    view.state.doc.toString() !== editorText(live.content)
  )
    return false;
  const source = choice.finding.sources[0];
  if (!readingTrial(live, source).canOmit) return false;
  const from = editorText(live.content.slice(0, source.start)).length;
  const to = from + editorText(source.quote).length;
  if (view.state.sliceDoc(from, to) !== editorText(source.quote)) return false;
  const previous = view.state.doc;
  view.dispatch({
    changes: { from, to, insert: '' },
    annotations: isolateHistory.of('full'),
    selection: { anchor: from },
    scrollIntoView: true,
    userEvent: 'input.replace',
  });
  return view.state.doc !== previous;
}
