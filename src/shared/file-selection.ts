import type { ContextRequest, ProjectFile, ProjectState } from './types.js';
type Targets = Pick<ContextRequest, 'filePath' | 'readPaths' | 'writePaths'>;
type FileKeys = ProjectState['chapterKeys'];

/** This only binds existing selections to files. The main process must still
 * check project, permissions, saved text and the current version. */
export function selectedSources(input: Targets, identities: FileKeys) {
  const paths = [
    ...(input.filePath ? [input.filePath] : []),
    ...(input.writePaths ?? []),
    ...(input.readPaths ?? []),
  ];
  return Object.fromEntries(paths.map((path) => [path, identities?.[path] ?? path]));
}

export function movedSource(keys: FileKeys, identities: FileKeys) {
  if (!keys) return;
  return Object.keys(keys).find((path) => keys[path] !== (identities?.[path] ?? path));
}

type SourceProblem = 'moved' | 'missing' | 'unreadable' | 'empty';
/** Only the chapter chooser requires prose in references. An empty manuscript
 * is still a valid place to start writing, including the very first chapter. */
export function selectionProblems(
  files: ReadonlyMap<string, ProjectFile>,
  input: Targets,
  moved: readonly string[] = []
) {
  const issues = new Map<string, SourceProblem>();
  for (const path of moved) issues.set(path, 'moved');
  const references = new Set(input.readPaths);
  for (const path of [...(input.writePaths ?? []), ...references]) {
    if (issues.has(path)) continue;
    const file = files.get(path);
    if (!file) issues.set(path, 'missing');
    else if (file.unreadable) issues.set(path, 'unreadable');
    else if (references.has(path) && file.category === 'manuscript' && file.bodyCharacters === 0)
      issues.set(path, 'empty');
  }
  return issues;
}

export function sourceProblemText(name: string, problem: SourceProblem) {
  switch (problem) {
    case 'moved':
      return '「' + name + '」的原稿已移走，不能沿用原选择。';
    case 'missing':
      return '找不到「' + name + '」。';
    case 'unreadable':
      return '「' + name + '」不可读。';
    case 'empty':
      return '参考章「' + name + '」没有正文。';
  }
}
