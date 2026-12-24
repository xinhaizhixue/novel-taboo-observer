import path from 'node:path';
import { hasDraftedChapter, readingText } from '../../src/shared/manuscript.js';
import { recallHistory, surrounding, type HistoryPage } from './history-search.js';
import type { ContextRequest, ProjectFile } from '../../src/shared/types.js';
import { storyOrder } from '../../src/shared/story-range.js';
import { activeStyleText, styleFile } from './agents/style-context.js';
import { focusedChapters, type Hit, type MaterialMatch } from './material-match.js';
import {
  asksToReadAhead,
  chapterNumber,
  excerpt,
  listedChapters,
  meaningfulDocument,
  taskReferencesFile,
  windowText,
} from './materials.js';
import type { MaterialCandidate } from './material-budget.js';
import type { ProjectService } from './project.js';
import { uid } from './utils.js';

const chapterLimit = 5000;

// Do not turn the end of a chapter into a search result. A quoted reference
// outside the lead-in may share its budget, with the break clearly marked.
function includeReference(item: MaterialCandidate, full: string, named: Hit) {
  const term = named.focus.text;
  const end = windowText(full, -chapterLimit);
  if (end.toLowerCase().includes(term)) {
    item.content = end;
    item.characters = end.length;
    return;
  }
  const at = full.toLowerCase().indexOf(term);
  if (at < 0 || full.slice(at, at + term.length).toLowerCase() !== term) return;
  const hit = surrounding(
    { source: item.source, hash: item.hash!, order: named.order, content: full }, at, term.length, 1100
  );
  const gap = '\n\n【中间有省略，以下为本章末尾】\n\n';
  const tail = windowText(full, -(chapterLimit - hit.content.length - gap.length));
  const tailStart = full.length - tail.length;
  if (tailStart < hit.span.end) return;
  item.content = hit.content + gap + tail;
  item.characters = item.content.length;
  item.historySpan = { ...hit.span, tailStart };
  item.reason = '紧邻前章，同时保留“' + hit.span.term + '”的出处和停笔处。';
}

interface CatalogueRequest {
  project: Pick<ProjectService, 'indexedText'>;
  files: ProjectFile[];
  input: ContextRequest;
  writes: Set<string>;
  reads: Set<string>;
  manual: Map<string, boolean>;
  match: (text: string) => MaterialMatch;
  firstOccurrence: boolean;
  authorNotes?: string[];
}

// Scope, chapter order and evidence must apply to the same snapshot as the editor and history.
export async function catalogMaterials({
  project,
  files: sourceFiles,
  input,
  writes,
  reads,
  manual,
  match,
  firstOccurrence,
  authorNotes = [],
}: CatalogueRequest) {
  const local = Boolean(input.passage);
  const documents: MaterialCandidate[] = [];
  const { chapters: manuscriptFiles, positions: manuscriptOrder } = storyOrder(sourceFiles);
  const currentManuscriptIndex = manuscriptFiles.findIndex((item) => item.path === input.filePath);
  const currentChapterNumber = chapterNumber(input.filePath);
  const writingForward = input.role === 'writer' && (input.mode === undefined || input.mode === 'continue');
  const laterChapter = (file: string) => {
    if (!file.startsWith('manuscript/')) return false;
    const index = manuscriptOrder.get(file);
    if (currentManuscriptIndex >= 0 && index !== undefined) return index > currentManuscriptIndex;
    const order = chapterNumber(file);
    return currentChapterNumber !== undefined && order !== undefined && order > currentChapterNumber;
  };
  const future = (file: string) => writingForward && laterChapter(file);
  const futureReferences = new Set<string>();
  const excluded = (file: string) => manual.get('manuscript:' + file) === false;
  const namedTask = input.task.normalize('NFKC');
  const orderedChapters = new Map<number, number>();
  for (const row of manuscriptFiles) {
    const ordinal = chapterNumber(row.path);
    if (ordinal !== undefined) orderedChapters.set(ordinal, (orderedChapters.get(ordinal) ?? 0) + 1);
  }
  const files = sourceFiles.filter(
    (file) =>
      file.path !== input.filePath &&
      !(input.role === 'observer' && file.category === 'manuscript') &&
      ['manuscript', 'canon', 'planning', 'research', 'decision'].includes(file.category)
  );
  // Only the authorised earlier prose can inform frequency or proximity.
  // A selection, a one-chapter task or a future chapter grants no extra pages.
  const history: HistoryPage[] = [];
  const searchEarlier = writingForward && !local && !input.onlyChapter && currentManuscriptIndex >= 10;
  const hits: Hit[] = [];
  const longMatches = new Map<string, string>();
  const excerpts = new Map<string, string>();
  let skippedLater = false;
  // Skip planned headings, but do not treat a future chapter as the lead-in.
  let preceding: string | undefined;
  for (let i = currentManuscriptIndex - 1; i >= 0; i--) {
    const file = manuscriptFiles[i];
    if (file.bodyCharacters !== 0 && !file.unreadable) {
      preceding = file.path;
      break;
    }
  }
  for (const file of files) {
    const fixed = writes.has(file.path);
    const filename = path.posix.basename(file.path);
    const style = file.category === 'canon' && styleFile(file.path);
    const fileChapterNumber = file.category === 'manuscript' ? chapterNumber(file.path) : undefined;
    const ambiguous = fileChapterNumber !== undefined && (orderedChapters.get(fileChapterNumber) ?? 0) > 1;
    const direct = namedTask.includes(file.path.normalize('NFKC'));
    const requested =
      !fixed && (reads.has(file.path) || ((direct || !ambiguous) && taskReferencesFile(input.task, file.path)));
    const chosen = manual.get(file.category + ':' + file.path);
    const explicit = fixed || requested || chosen !== undefined;
    // A chapter number in an instruction like “别透露第十章” is not a request to read ahead.
    if (
      future(file.path) &&
      !fixed &&
      !reads.has(file.path) &&
      chosen === undefined &&
      !(requested && asksToReadAhead(input.task, file.path))
    ) {
      if (requested) skippedLater = true;
      continue;
    }
    if (file.unreadable) {
      if (requested || chosen) throw new Error('指定的资料不可读，请核对原件。');
      continue;
    }
    if (writingForward && file.category === 'manuscript' && file.bodyCharacters === 0 && !explicit) continue;
    if (!explicit && /^readme\.(?:md|markdown|txt)$/iu.test(filename)) continue;
    if (!explicit && local && !style && file.category !== 'canon') continue;
    if (future(file.path) && !excluded(file.path)) futureReferences.add(file.path);
    const manuscriptIndex = manuscriptOrder.get(file.path) ?? -1;
    const sameVolume = input.filePath && path.posix.dirname(input.filePath) === path.posix.dirname(file.path);
    // The ordered directory wins when a volume restarts at chapter one.
    // A mixed flat/volume import can have large gaps in its chapter numbers.
    const mixedDepth = input.filePath && input.filePath.split('/').length !== file.path.split('/').length;
    const delta =
      currentChapterNumber !== undefined && fileChapterNumber !== undefined && (sameVolume || mixedDepth)
        ? fileChapterNumber - currentChapterNumber
        : currentManuscriptIndex >= 0 && manuscriptIndex >= 0
        ? manuscriptIndex - currentManuscriptIndex
        : undefined;
    const manuscriptDistance = Math.abs(delta ?? Infinity);
    const { content: raw, hash } = await project.indexedText(file);
    const full = style ? activeStyleText(raw)
      : file.category === 'manuscript' && !fixed ? readingText(raw) : raw;
    if (!explicit && !meaningfulDocument(full)) continue;
    if (searchEarlier && manuscriptIndex >= 0 && manuscriptIndex < currentManuscriptIndex &&
        !fixed && chosen !== false) {
      history.push({ source: file.path, hash, order: manuscriptIndex, content: full });
    }
    const { score: lexicalRelevance, focus, mentions } = match(full);
    const priorMatch =
      focus &&
      file.category === 'manuscript' &&
      manuscriptIndex >= 0 &&
      manuscriptIndex < currentManuscriptIndex &&
      chosen !== false;
    if (priorMatch)
      for (const term of mentions) hits.push({ source: file.path, focus: term, order: manuscriptIndex });
    if (!explicit && !style && !lexicalRelevance && (local || file.category === 'research')) continue;
    const base =
      file.category === 'canon'
        ? 60
        : file.category === 'planning'
        ? 45
        : file.category === 'research'
        ? 85
        : file.category === 'decision'
        ? 40
        : 0;
    const related =
      writingForward && file.path === preceding
        ? 115
        : manuscriptDistance <= 3
        ? 130 - manuscriptDistance * 15
        : 0;
    const score = base + related + Math.min(lexicalRelevance, 50);
    if (score <= 0 && !explicit && !priorMatch) continue;
    const maxExcerpt = file.category === 'manuscript' ? chapterLimit : local ? 1_200 : 3_500;
    const content =
      style || fixed || reads.has(file.path)
        ? full
        : related && delta !== undefined && delta < 0 && !requested && (!focus || file.path === preceding)
        ? windowText(full, -maxExcerpt)
        : excerpt(full, match, maxExcerpt, focus?.text);
    // Retain the original coordinates while matching local author decisions.
    // These strings never become additional entries in the model request.
    if (
      file.category === 'manuscript' &&
      full !== content &&
      (fixed || requested || manuscriptDistance <= 2 || file.path === preceding)
    )
      excerpts.set(file.path, full);
    if (priorMatch && full !== content && file.path !== preceding) longMatches.set(file.path, full);
    const reason = style
      ? full === raw
        ? '本书的写作约定'
        : '只提供生效部分，已略过候选或停用的内容'
      : file.category === 'canon'
      ? '相关正典与故事事实'
      : file.category === 'planning'
      ? '当前目标与滚动规划'
      : file.category === 'research'
      ? '任务相关研究资料，尚不等于正典'
      : file.category === 'decision'
      ? '作者已确认的高影响决定'
      : related > 0
      ? '当前章节相邻正文'
      : '任务关键词命中的既有正文';
    documents.push({
      id: uid('ctx'),
      kind: file.category,
      fixed,
      hash,
      truncated: content !== full,
      title: (laterChapter(file.path) ? '后文参考 · 此时人物未必知情 · ' : '') + path.basename(file.path),
      source: file.path,
      content,
      reason: requested ? `本次任务明确引用；${reason}` : reason,
      characters: content.length,
      included: false,
      score,
      requested,
      style,
      essential: file.category === 'manuscript' && manuscriptDistance <= 2,
    });
  }
  // Prefer the chapter we are continuing from, then one or two exact author references.
  const recalled = focusedChapters(hits, manuscriptFiles.length, firstOccurrence);
  for (const item of documents)
    if (item.kind === 'manuscript' && !item.fixed) {
      const named = recalled.find((row) => row.source === item.source);
      const full = longMatches.get(item.source);
      if (named && full && !item.content.toLowerCase().includes(named.focus.text)) {
        item.content = excerpt(full, match, chapterLimit, named.focus.text);
        item.characters = item.content.length;
      }
      if (item.source === preceding && writingForward) {
        item.score = Math.max(item.score, 195);
        item.essential = true;
        item.retrieval = 'previous';
        if (!item.requested) item.reason = '紧邻前章，衔接停笔处';
        const prior = excerpts.get(item.source);
        if (named?.focus.quoted && prior) includeReference(item, prior, named);
      }
      // A named match can also be the lead-in. Preserve that stronger role
      // for the budget, feedback anchors and the optional reading request.
      if (named && item.retrieval !== 'previous' && item.content.toLowerCase().includes(named.focus.text)) {
        item.score = Math.max(item.score, 185 - recalled.indexOf(named));
        item.retrieval = 'named';
        if (!item.requested)
          item.reason = '本轮意图中的“' + named.focus.text + '”在这里出现。核对原文后再判断是否相关。';
      }
    }
  if (history.length) {
    const linking = /回收|照应|前后|当初|后来|一直|变化/u.test(input.task);
    // An empty chapter has no scene yet. Use only the authorised preceding
    // chapter. Do not jump back another chapter if the author excluded it.
    const lead =
      input.mode === 'continue' && !hasDraftedChapter(input.content ?? '')
        ? history.find((page) => page.source === preceding)
        : undefined;
    const selected = recallHistory(history, {
      task: input.task,
      scene: lead?.content ?? input.content,
      leadSource: lead?.source,
      order: firstOccurrence ? 'first' : linking ? 'both' : undefined,
    });
    const existing = new Map(documents.map((row) => [row.source, row]));
    // Only promote pages in the authorised search snapshot. A mention in a
    // supplied reference is weaker than the author's explicit file choices.
    const cited = new Map<number, MaterialCandidate | 'author'>();
    const collect = (text: string, via: MaterialCandidate | 'author') => {
      if (cited.size >= 3 || !text.includes('第')) return;
      for (const n of listedChapters(text)) {
        if (orderedChapters.get(n) === 1 && !cited.has(n)) cited.set(n, via);
        if (cited.size >= 3) break;
      }
    };
    for (const note of authorNotes) collect(note, 'author');
    collect(input.task, 'author');
    for (const doc of documents)
      if ((doc.kind === 'canon' || doc.kind === 'planning') && !doc.style &&
          reads.has(doc.source) && manual.get(doc.kind + ':' + doc.source) !== false)
        collect(doc.content, doc);
    for (const page of history) {
      if (!cited.size) break;
      const n = chapterNumber(page.source);
      if (n === undefined) continue;
      const via = cited.get(n);
      if (!via) continue;
      cited.delete(n);
      let row = existing.get(page.source);
      if (row?.retrieval || row?.essential || row?.requested) continue;
      if (!row) {
        const content = excerpt(page.content, match, chapterLimit);
        row = {
          id: uid('ctx'), kind: 'manuscript', title: path.basename(page.source), source: page.source,
          hash: page.hash, included: false, characters: content.length, reason: '前文章号线索',
          content, truncated: content !== page.content, score: 0,
        };
        documents.push(row);
        existing.set(row.source, row);
      }
      row.listedBy = via;
    }
    for (const hit of selected) {
      const row = existing.get(hit.source);
      if (row?.fixed || row?.requested || row?.essential || row?.retrieval) continue;
      const item: MaterialCandidate = row ?? {
        id: uid('ctx'), kind: 'manuscript', title: path.basename(hit.source), source: hit.source,
        hash: hit.hash, included: false, characters: 0, reason: '', content: '', score: 0,
      };
      item.content = hit.content;
      item.characters = hit.content.length;
      item.truncated = hit.content.length !== history.find((p) => p.source === hit.source)!.content.length;
      item.retrieval = 'history';
      item.historySpan = hit.span;
      item.score = 166;
      item.reason = '前文提到“' + hit.span.term + '”，只据附近原文判断，人物未必知情。';
      if (!row) documents.push(item);
    }
  }
  return {
    manuscriptFiles,
    manuscriptOrder,
    future,
    excluded,
    skippedLater,
    futureReferences,
    documents,
    excerpts,
  };
}
