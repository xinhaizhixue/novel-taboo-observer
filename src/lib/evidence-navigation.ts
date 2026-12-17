import type { DeskPosition, FeedbackPosition } from './feedback-navigation';
import type { ReviewBrowser } from './report-window';
import { quoteLocation } from '../shared/quote-location';
import type { TextLocation } from './use-editor-location';
import { alignDialogue, type SpeechReference } from '../shared/dialogue';
import { readingText, visibleQuote } from '../shared/manuscript';
import type { CommentSource, TextAnchor, ReviewEvidence, ReviewReport } from '../shared/types';
import type { BufferState } from './document-session';

export interface ReviewBookmark {
  reportId: string;
  point: string;
  browser?: ReviewBrowser;
  feedback?: FeedbackPosition;
}
export type ReviewVisit = ReviewBookmark | { desk: DeskPosition; browser?: ReviewBrowser };
export type EvidenceReturn = ReviewVisit & {
  filePath: string;
  editorPath?: string;
  sidebar?: FeedbackPosition;
};
// The quoted passage and the selected review chapter may be two different
// files. Moving either must preserve the other end of the return trip.
export function moveEvidenceReturn(mark: EvidenceReturn | undefined, from: string, to: string) {
  if (!mark) return;
  if (mark.filePath !== from && mark.editorPath !== from && mark.browser?.file !== from) return mark;
  return {
    ...mark,
    editorPath: mark.editorPath === from ? to : mark.editorPath,
    filePath: mark.filePath === from ? to : mark.filePath,
    browser: mark.browser?.file === from ? { ...mark.browser, file: to } : mark.browser,
  };
}

export type EvidenceTarget = ReviewBookmark &
  ReviewEvidence & { hash: string; start?: number; desk?: DeskPosition; speech?: SpeechReference };
export function evidenceBack({
  reportId,
  point,
  filePath,
  feedback,
  desk,
  browser,
}: EvidenceTarget): EvidenceReturn {
  return desk ? { filePath, desk, browser } : { filePath, reportId, point, feedback, browser };
}

// Only the newest reading of a comment belongs to the shared list. Keep
// earlier citations within their own reports, including after a recheck.
export function commentReferences(reports: readonly ReviewReport[]) {
  const sources = new Map<string, { report: ReviewReport; source: CommentSource }>();
  const seen = new Set<string>();
  for (const report of reports) {
    for (const source of report.commentSources ?? []) {
      if (!seen.has(source.commentId) && source.evidence.length)
        sources.set(source.commentId, { report, source });
    }
    for (const id of report.commentIds) seen.add(id);
    for (const row of report.rechecks ?? []) seen.add(row.commentId);
  }
  return sources;
}

export type TraceEvidence = (target: EvidenceTarget) => void;

export function evidenceTarget(
  report: ReviewReport,
  point: string,
  evidence: ReviewEvidence,
  start?: number
): EvidenceTarget | undefined {
  if (report.sourceRemoved || report.stale || !evidence.quote.trim()) return;
  const source = report.sources.find((row) => row.filePath === evidence.filePath);
  if (!source?.hash) return;
  return {
    reportId: report.id,
    point,
    hash: source.hash,
    filePath: evidence.filePath,
    quote: evidence.quote,
    start,
  };
}

export function locateEvidence(
  target: Pick<EvidenceTarget, 'filePath' | 'quote' | 'hash' | 'start' | 'speech'>,
  current: Pick<BufferState, 'path' | 'diskHash' | 'content' | 'savedContent'>
) {
  const { quote, filePath } = target;
  if (
    filePath !== current.path ||
    !target.hash ||
    current.diskHash !== target.hash ||
    current.content !== current.savedContent
  ) {
    throw new Error('稿件有变化，已保留原稿与报告。请按当前版本复查。');
  }
  const visible = readingText(current.content);
  let identified = target.start;
  const speech = target.speech;
  if (identified == null && speech?.turns[speech.index]?.quote === quote) {
    const match = alignDialogue(visible, speech.turns).positions[speech.index];
    if (match?.exact && match.position >= 0) identified = match.position;
  }
  const start = identified ?? visible.indexOf(quote);
  if (!quote.trim() || !Number.isInteger(start) || start < 0 || !visibleQuote(current.content, quote, start))
    throw new Error('没有找到对应的原句，请核对当前稿。');
  if (identified == null && visible.lastIndexOf(quote) !== start)
    throw new Error('原句在这一章出现多次。请使用搜索选择要核对的位置。');
  return { path: filePath, quote, start, end: start + quote.length };
}

export function revealContainers(row: HTMLElement, report: HTMLElement) {
  for (let parent = row.parentElement; parent && parent !== report; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') (parent as HTMLDetailsElement).open = true;
    if (parent.hidden && parent.hasAttribute('data-reveal-panel')) {
      const button = parent.previousElementSibling;
      if (button instanceof HTMLButtonElement && button.getAttribute('aria-controls') === parent.id) {
        // Expand through the same control as a reader. Make the exact
        // anchor focusable now, before React commits the click.
        button.click();
        parent.hidden = false;
      }
    }
  }
}

/** Reach exactly the evidence that opened the editor, including nested disclosures.
 * Query only a fixed attribute. IDs and quotes from a book must never become selectors. */
export function restoreEvidenceFocus(report: HTMLElement, point?: string) {
  const row =
    point &&
    Array.from(report.querySelectorAll<HTMLElement>('[data-evidence]')).find(
      (item) => item.dataset.evidence === point
    );
  let target = report;
  if (row) {
    revealContainers(row, report);
    target = row.querySelector('button') ?? row;
  }
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: row ? 'center' : 'start' });
}

export type QuoteComparison = { message: string; text?: string };
export function commentLocation(
  anchor: TextAnchor,
  current: Pick<BufferState, 'path' | 'diskHash' | 'content' | 'savedContent' | 'conflict' | 'composing'>,
  pastQuote?: string
): { location?: TextLocation; comparison?: QuoteComparison } {
  if (current.path !== anchor.filePath || current.conflict || current.composing)
    return {
      comparison: { message: current.composing ? '请结束输入法选字，再看这句。' : '请先核对当前打开的稿件。' },
    };
  const saved = current.content === current.savedContent;
  const original =
    !!anchor.snapshotHash &&
    current.diskHash === anchor.snapshotHash &&
    saved &&
    (!anchor.currentHash || anchor.currentHash === anchor.snapshotHash);
  // A resolved issue's original quote often no longer exists. A past check
  // identifies a passage for comparison only, never a selection to revise.
  if (pastQuote?.trim() && !original) {
    if (!saved) return { comparison: { message: '请先保存当前改动，再对照上次复查的原句。' } };
    const start = current.content.indexOf(pastQuote);
    if (
      start < 0 ||
      start !== current.content.lastIndexOf(pastQuote) ||
      !visibleQuote(current.content, pastQuote, start)
    )
      return { comparison: { message: '上次复查的原句已变化或有多处相同，未自动定位。' } };
    return {
      location: { path: current.path, start, end: start + pastQuote.length, quote: pastQuote, caretOnly: true },
      comparison: { message: '上次复查的原句仍在，仅供对照', text: pastQuote },
    };
  }
  const found = quoteLocation(current.content, anchor, original);
  if (!found) return { comparison: { message: '引文已变化或有多处相似，未自动定位。' } };
  const { start, end, quote } = found;
  const location = { path: current.path, start, end, quote, caretOnly: !original };
  if (original) return { location };
  const message = found.kind === 'nearby' ? '按两侧原文对照，需你核对' : '新稿仍有相同原句，需你核对';
  return {
    location,
    comparison: {
      message: saved ? message : '未保存 · ' + message,
      text: found.kind === 'nearby' ? quote : undefined,
    },
  };
}
