import { storyOrder } from './story-range.js';
import type { ContextPack, ProjectFile } from './types.js';

export interface HistoryGrant {
  filePath: string;
  hash: string;
}

/** Never count a match by title or a selection bearing the full file's hash. */
export function wholeChapters(grant: HistoryGrant[], pack?: Pick<ContextPack, 'items'>) {
  const allowed = new Map(grant.map(row => [row.filePath, row.hash]));
  return new Map(pack?.items.filter(item =>
    item.kind === 'manuscript' && item.included && item.truncated === false &&
    !!item.content && !!item.hash && allowed.get(item.source) === item.hash
  ).map(item => [item.source, item.content]));
}

/** A one-time grant is an explicit list of saved, earlier chapters, never a directory or glob. */
export function earlierFiles(files: ProjectFile[], target?: string, pack?: ContextPack) {
  const { chapters, positions } = storyOrder(files);
  const cutoff = target && positions.get(target);
  if (typeof cutoff !== 'number' || pack?.onlyChapter || pack?.passage) return [];
  const denied = new Set(
    pack?.items.filter((i) => i.kind === 'manuscript' && i.manual && !i.included).map((i) => i.source)
  );
  return chapters
    .slice(0, cutoff)
    .flatMap((file, order) =>
      file.bodyCharacters && file.hash && !file.unreadable && !denied.has(file.path)
        ? [{ filePath: file.path, hash: file.hash, order }]
        : []
    );
}
