import type { AgentTaskRecord, ProjectState } from './types.js';
import { editableFile } from './work-scope.js';

export function pendingChange(run: AgentTaskRecord) {
  return (
    run.state === 'awaiting-author' &&
    !run.inspectedAt &&
    (!run.removedFiles?.length || !!run.changedFiles.length)
  );
}

export function comparisonReady(run: AgentTaskRecord, path: string) {
  return (
    !run.removedFiles?.includes(path) &&
    !!run.startHashes?.[path] &&
    !!(run.deliveryHashes?.[path] || run.verifiedTextFiles?.find((file) => file.path === path)?.hash)
  );
}

export function changeVersions(state: Pick<ProjectState, 'manifest' | 'files'>, run: AgentTaskRecord) {
  // The scan may also have seen unrelated paths. Acknowledging a warning
  // never authorizes reading hidden files or opening another work.
  const files = new Map(state.files.map((file) => [file.path, file.hash]));
  return Object.fromEntries(
    run.changedFiles
      .filter((name) => editableFile(state.manifest, name))
      .map((name) => [name, files.get(name) ?? 'missing'])
  );
}

export function sameChanges(left: Record<string, string>, right: Record<string, string>) {
  return (
    !!right &&
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([name, hash]) => Object.hasOwn(right, name) && right[name] === hash)
  );
}
