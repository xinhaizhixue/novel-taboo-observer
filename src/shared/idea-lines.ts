import { manuscriptPath, type IdeaFileReader, type IdeaReference } from './idea-pages.js';
import { phraseLimit, searchableBody } from './prior-phrases.js';
import { compareNaturalPath } from './natural-sort.js';
import { characterEdges } from './prose-break.js';
import { chapterLabel } from './work-scope.js';

export type LineRef = IdeaReference & { start: number; end: number };
export interface StoryLine extends LineRef { before: string; quote: string; after: string }
export const earlierLimit = 5;
export const currentLimit = phraseLimit;

export function locationOf({path, hash, start, end}: LineRef): LineRef {
  return {path, hash, start, end};
}

export function lineOrder(a: LineRef, b: LineRef) {
  return a.path === b.path ? a.start - b.start : compareNaturalPath(a.path, b.path);
}

export function sameLine(a: LineRef, b: LineRef) {
  return a.path === b.path && a.hash === b.hash && a.start === b.start && a.end === b.end;
}

export function lineReferenceProblem(refs: readonly LineRef[]) {
  if (refs.length < 2 || refs.length > earlierLimit + 1)
    return '请选一至五处前文和眼下这一处。';
  for (const [i,r] of refs.entries()) {
    const prev = refs[i-1];
    if (!manuscriptPath(r.path) || !/^[a-f0-9]{64}$/.test(r.hash) ||
        !Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || r.start < 0 ||
        r.end <= r.start || r.end - r.start > currentLimit)
      return '请重新选择正文里的原句。';
    if (prev && (lineOrder(prev,r) >= 0 ||
        (prev.path === r.path && (prev.end > r.start || prev.hash !== r.hash))))
      return '引句重叠、顺序或版本有变化，请重新查前文。';
  }
}

// Only the visible words at these offsets may be compared. The last passage
// marks a hard cutoff, even when another passage is in the same chapter.
export async function readLines(refs: LineRef[], read?: IdeaFileReader): Promise<StoryLine[]> {
  const focus = refs.at(-1);
  if (!read || !focus) throw Error('请选一至五处前文和眼下这一处。');
  const problem = lineReferenceProblem(refs);
  if (problem) throw Error(problem);
  const lines: StoryLine[] = [];
  let last: { path: string; text: string; edge: (i:number)=>boolean } | undefined;
  for (const ref of refs) {
    const {path, hash, start, end} = ref;
    if (last?.path !== path) {
      const file = await read(path);
      if (file.path !== path || file.hash !== hash)
        throw Error(chapterLabel(path) + '已变化，请回到编辑器重新查前文。');
      const text = searchableBody(file.content);
      last = {path, text, edge: characterEdges(file.content)};
    }
    const {text, edge} = last;
    const quote = text.slice(start, end);
    if (end > text.length || !edge(start) || !edge(end) || !quote.trim() || quote.includes('\0'))
      throw Error('请选正文里的完整文字，避开章题和批注。');
    const until = path === focus.path ? (start === focus.start ? focus.end : focus.start) : text.length;
    let left = Math.max(0, start - 110), right = Math.min(until, end + 110);
    while (left < start && !edge(left)) left++;
    while (right > end && !edge(right)) right--;
    lines.push({ ...locationOf(ref), before:text.slice(left,start).split('\0').at(-1)!, quote,
      after:text.slice(end,right).split('\0')[0] });
  }
  return lines;
}

export function textOfLine(line: StoryLine) {
  return line.before + line.quote + line.after;
}

export interface ReadingBlock extends LineRef {
  text: string;
  selections: LineRef[];
}

// One physical occurrence should appear only once in the preview and the
// question. The same words at another position can be a different event.
export function readingBlocks(lines: StoryLine[]) {
  const blocks: ReadingBlock[] = [];
  for (const line of lines) {
    const prev = blocks.at(-1), start = line.start-line.before.length, end = line.end+line.after.length;
    const text = textOfLine(line);
    if (prev && prev.path===line.path && prev.hash===line.hash && start<=prev.end) {
      if (start<prev.start || text.slice(0,prev.end-start)!==prev.text.slice(start-prev.start, end-prev.start))
        throw Error('选段的前后文有变化，请重新查前文。');
      if (end>prev.end) {
        prev.text += text.slice(prev.end-start);
        prev.end = end;
      }
      prev.selections.push(locationOf(line));
    } else {
      blocks.push({path:line.path,hash:line.hash,start,end,text,selections:[locationOf(line)]});
    }
  }
  return blocks;
}
