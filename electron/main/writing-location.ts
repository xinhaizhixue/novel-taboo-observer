import type { AgentTaskRecord, NovelEvent, ProjectFile } from '../../src/shared/types.js';

/** Opening an old quotation or switching to research must not move the writing location.
 * The caller supplies the current work's relocated history and visible manuscript files. */
export function writingLocation(history: readonly NovelEvent[], chapters: ProjectFile[]) {
  const files = new Map(chapters.map((row, order) => [row.path, { row, order }]));
  let lastWritten: string | undefined, lastViewed: string | undefined;
  // Renaming a character through several chapters is a maintenance edit.
  // Trace those exact versions back without moving the author's stopping place.
  const prior = new Map<string, string>();
  const matches = (path: string, hash: unknown) => {
    const entry = files.get(path);
    return entry && typeof hash === 'string' && hash === (prior.get(path) ?? entry.row.hash);
  };
  for (let i = history.length - 1; i >= 0 && (!lastWritten || !lastViewed); --i) {
    const event = history[i],
      data = event.payload as unknown as Record<string, unknown>;
    if (
      !lastViewed &&
      event.type === 'project.position' &&
      event.source === 'system' &&
      data.focus === undefined &&
      typeof data.filePath === 'string' &&
      files.has(data.filePath)
    )
      lastViewed = data.filePath;
    if (lastWritten) continue;
    if (
      event.type === 'file.changed' &&
      event.source === 'author' &&
      data.origin === 'author' &&
      typeof data.path === 'string' &&
      matches(data.path, data.hash)
    ) {
      if (
        (data.reason === 'manuscript-replace' || data.reason === 'manuscript-undo') &&
        typeof data.previousHash === 'string'
      )
        prior.set(data.path, data.previousHash);
      else lastWritten = data.path;
    }
    if (event.type === 'agent.task' && data.role === 'writer' && data.state === 'completed') {
      const run = data as unknown as AgentTaskRecord;
      let highest = -1;
      for (const file of run.changedFiles ?? []) {
        if (!matches(file, run.deliveryHashes?.[file])) continue;
        const rank = files.get(file)!.order;
        if (rank > highest) {
          lastWritten = file;
          highest = rank;
        }
      }
    }
  }
  return { lastWritten, lastViewed };
}
