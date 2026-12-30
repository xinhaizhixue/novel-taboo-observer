import { manuscriptBody } from './manuscript.js';
import type { FileReadResult } from './types.js';
import { chapterLabel, validRelativeFile } from './work-scope.js';

export type IdeaReference = Pick<FileReadResult, 'path' | 'hash'>;
export type IdeaPage = IdeaReference & { text: string };
export type IdeaFileReader = (path: string) => Promise<Pick<FileReadResult, 'path' | 'hash' | 'content'>>;
// Each chapter is still read and version-checked separately. A range is
// explicit, one-turn input, never permission to look up unselected chapters.
export const pageCount = 60;
export const pageRoom = 12000;
export const discussionRoom = 160000;
// A reader sees only the selected prose. Other requests may need the
// conversation, choices and pins too. The main process chooses the limit.
export type PageUse = 'talk' | 'listen';
const capacity = (use: PageUse) => use==='listen' ? 200000 : discussionRoom;

/** Plan a continuous range using the local index only. Already chosen pages
 * keep their own versions and occupy their existing place and space. */
export function fitIdeaRange(extra: readonly string[], chosen: readonly IdeaPage[],
  lengths?: ReadonlyMap<string, number>, use: PageUse = 'talk') {
  const count = pageCount - chosen.length;
  const room = capacity(use) - chosen.reduce((n,p)=>n+p.text.length,0);
  let problem = extra.length > count ? '这次最多选 60 章，请缩短范围。' : '';
  const sizes: number[] = [];
  for (const path of extra) {
    const length = lengths?.get(path);
    // No estimate from raw file size or non-space count. A normal selection
    // can still read and validate these pages when the index is incomplete.
    if (length === undefined || !Number.isSafeInteger(length) || length <= 0) return {problem};
    sizes.push(length);
  }
  const overlong = sizes.findIndex(n=>n>pageRoom);
  if (overlong!==-1) problem = chapterLabel(extra[overlong])+'超过单章 1.2 万字符，请换个范围。';
  else if (!problem && sizes.reduce((n,v)=>n+v,0)>room)
    problem = '超过本轮 '+capacity(use)/10000+' 万字符，请缩短范围。';
  if (!problem) return {problem};
  function edge(start: number, direction: 1 | -1) {
    let left = room;
    let last: string | undefined;
    for (let i=0, j=start; i<Math.min(count,extra.length); i++, j+=direction) {
      if (sizes[j]>pageRoom || sizes[j]>left) break;
      left -= sizes[j];
      last = extra[j];
    }
    return last;
  }
  return {problem, last: edge(0,1), first: edge(extra.length-1,-1)};
}

export function manuscriptPath(path: string) {
  return validRelativeFile(path) && path.startsWith('manuscript/');
}

/** Same extraction for the displayed preview and the actual, separately verified turn. */
export function ideaPage(file: Awaited<ReturnType<IdeaFileReader>>): IdeaPage {
  if (!manuscriptPath(file.path)) throw Error('只能选择本部正文。');
  const text = manuscriptBody(file.content);
  if (!text) throw Error(chapterLabel(file.path) + '还没有正文。');
  if (text.length > pageRoom) throw Error('这一章太长，试试只贴想聊的片段。');
  return { path: file.path, hash: file.hash, text };
}

export function checkPages(pages: IdeaPage[], use: PageUse = 'talk') {
  if (new Set(pages.map(p => p.path)).size !== pages.length) throw Error('这章已选，请先移除再换版本。');
  if (pages.length > pageCount || pages.reduce((sum, p) => sum + p.text.length, 0) > capacity(use))
    throw Error('这一轮选读超出了 60 章或 '+capacity(use)/10000+' 万字符。请缩短范围。');
}

export async function resolvePages(refs: IdeaReference[], read?: IdeaFileReader, use: PageUse = 'talk') {
  if (!refs.length) return [];
  if (!read || refs.length > pageCount || refs.some(p => !manuscriptPath(p.path))) throw Error('请从当前作品中选正文。');
  const pages: IdeaPage[] = [];
  for (const ref of refs) {
    const file = await read(ref.path);
    if (file.path !== ref.path || file.hash !== ref.hash)
      throw Error(chapterLabel(ref.path) + '已变化，请移除再选，核对新版后重新发送。');
    pages.push(ideaPage(file));
    checkPages(pages,use);
  }
  return pages;
}
