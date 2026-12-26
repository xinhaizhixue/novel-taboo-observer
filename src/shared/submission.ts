import { manuscriptCharacters } from './manuscript.js';
import { chineseNumber } from './natural-sort.js';
import { proofHints } from './proofreading.js';
import { firstModelMarker, markerWarning } from './model-markers.js';
import { volumeOf } from './review-plan.js';

export interface SubmissionScope { projectRoot: string; workId?: string; volume?: string; chapter?: string }
export interface SubmissionChapter {
  path: string; hash: string; title: string; characters: number; text: string; warnings: string[];
}
export interface SubmissionPreview { token: string; chapters: SubmissionChapter[] }

const ordinal = /^第([0-9零〇一二两三四五六七八九十百千万]+)(?:章|回|节)/u;

/** Preserve indentation and punctuation. Never infer text from a filename, task or outline. */
export function cleanChapter(input: string) {
  let source = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const warnings: string[] = [];
  const front = source.match(/^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/);
  if (front && /^[^:\n]{1,80}:[ \t]/m.test(front[1])) source = source.slice(front[0].length);
  source = source.replace(/<!--[\s\S]*?(?:-->|$)/g, match => {
    if (!match.endsWith('-->')) warnings.push('注释没有结束，后续文字已隐藏，请核对');
    return '';
  });
  // A closing control tag would otherwise vanish when formatting is removed.
  if (firstModelMarker(source)) warnings.push(markerWarning);
  source = source.replace(/<(script|style|template|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|li)>/gi, '\n')
    .replace(/<\/?[a-z][\w:-]*(?:\s+[^<>]*?)?\/?>/gi, '')
    .replace(/!\[[^\]\n]*\]\([^\n)]*\)/g, '')
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, '$1')
    .replace(/^[\t ]*\[[^\]\n]+\]:[ \t]+\S+.*$/gm, '')
    .replace(/\*\*(?=\S)([^\n*]+)\*\*/g, '$1')
    .replace(/^(?:[ \t\u3000]*\n)+|(?:\n[ \t\u3000]*)+$/g, '');
  const first = source.split('\n', 1)[0].trim();
  const heading = first.match(/^#{1,6}\s+(.+)/);
  const title = heading?.[1]?.trim() || (ordinal.test(first) || ['序','楔子','尾声','后记'].includes(first) ? first : '');
  const characters = manuscriptCharacters(source);
  if (!characters) return { text: '', title, characters, warnings: [...warnings, '空章，已跳过'] };
  if (!title) warnings.push('未识别章题，按原文保留');
  const text = source.replace(/^[ \t\u3000]*#{1,6}[ \t\u3000]+/gm, '');
  warnings.push(...proofHints(text,'submission').map(hint => hint.reason));
  return { text, title, characters, warnings: [...new Set(warnings)] };
}

export function checkSequence(chapters: SubmissionChapter[]) {
  const titles = new Map<string, SubmissionChapter>();
  const previous = new Map<string, number>();
  for (const chapter of chapters) {
    if (!chapter.text || !chapter.title) continue;
    const key = chapter.title.replace(/\s/g, '');
    const duplicate = titles.get(key);
    if (duplicate) {
      const message = '章题重复，请核对';
      if (!duplicate.warnings.includes(message)) duplicate.warnings.push(message);
      chapter.warnings.push(message);
    }
    titles.set(key, chapter);
    const match = chapter.title.match(ordinal);
    const number = match && chineseNumber(match[1]);
    if (number === undefined || number === null) continue;
    const volume = volumeOf(chapter.path);
    const before = previous.get(volume);
    if (before !== undefined && number !== before + 1) chapter.warnings.push('疑似跳号或倒序（' + before + ' → ' + number + '）');
    previous.set(volume, number);
  }
}

export function submissionText(preview: SubmissionPreview) {
  const text = preview.chapters.map(chapter => chapter.text).filter(Boolean).join('\n\n');
  return text ? text + '\n' : '';
}
