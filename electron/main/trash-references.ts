import type { AgentTaskRecord, CreativeTask } from '../../src/shared/types.js';

const normal = (path: string) => path.replace(/^\.\//, '').replace(/\/$/, '');
/** Include ancestors once. A directory reference remains live if it still has a member. */
export function referenceIndex(paths: Iterable<string>) {
  const names = new Set<string>();
  for (const path of paths) {
    let part = normal(path);
    while (part && !names.has(part)) {
      names.add(part);
      const stop = part.lastIndexOf('/');
      if (stop < 0) break;
      part = part.slice(0, stop);
    }
  }
  return {
    exists: (name: string) => names.has(normal(name)),
    overlaps: (target: string) => (name: string) => {
      const value = normal(name);
      return value === target || value.startsWith(target + '/') || names.has(value);
    },
  };
}

export function taskReferences(task: CreativeTask) {
  return [...task.links, ...(task.readPaths ?? []), ...(task.writePaths ?? [])];
}
export function runReferences(task: AgentTaskRecord) {
  const removed = new Set([...(task.removedFiles ?? []), ...(task.retiredScope?.removedInputs ?? [])]);
  return [
    ...task.scope,
    ...task.changedFiles,
    ...(task.readPaths ?? []),
    ...(task.writePaths ?? []),
    ...(task.primaryFile ? [task.primaryFile] : []),
    ...(task.materialSummary?.map((row) => row.source) ?? []),
  ].filter((name) => !removed.has(name));
}
