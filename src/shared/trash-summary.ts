import type { TrashEntry, TrashSummary } from './types.js';

// The local path, restoration journal and original author profile stay in the main process.
export function trashSummary(entry: TrashEntry): TrashSummary {
  const { id, workId, kind, category, originalPath, title, files, characters, createdAt, legacy, work } = entry;
  return {
    id,
    workId,
    kind,
    category,
    originalPath,
    title,
    files,
    characters,
    createdAt,
    legacy,
    work: work
      ? { item: { id: work.item.id, manuscriptRoot: work.item.manuscriptRoot, title: work.item.title } }
      : undefined,
  };
}
