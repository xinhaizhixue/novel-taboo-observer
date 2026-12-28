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

export function checkPages(pages: IdeaPage[]) {
  if (new Set(pages.map(p => p.path)).size !== pages.length) throw Error('这章已选，请先移除再换版本。');
  if (pages.length > pageCount || pages.reduce((sum, p) => sum + p.text.length, 0) > discussionRoom)
    throw Error('这一轮选读超出了 60 章或 16 万字符。请缩短范围。');
}

export async function resolvePages(refs: IdeaReference[], read?: IdeaFileReader) {
  if (!refs.length) return [];
  if (!read || refs.length > pageCount || refs.some(p => !manuscriptPath(p.path))) throw Error('请从当前作品中选正文。');
  const pages: IdeaPage[] = [];
  for (const ref of refs) {
    const file = await read(ref.path);
    if (file.path !== ref.path || file.hash !== ref.hash)
      throw Error(chapterLabel(ref.path) + '已变化，请移除再选，核对新版后重新发送。');
    pages.push(ideaPage(file));
    checkPages(pages);
  }
  return pages;
}
