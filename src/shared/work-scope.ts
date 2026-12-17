import type { AgentRole, NovelEvent, ProjectManifest, ProjectState, ViewScope } from './types.js';

// Capture the rendered book, never the one that happens to be open when a
// delayed callback reaches the main process.
export function viewScope(project: Pick<ProjectState, 'root' | 'manifest' | 'localCopyId'> | null): ViewScope {
  if (!project) throw new Error('尚未打开作品。');
  return {
    projectRoot: project.root,
    localCopyId: project.localCopyId,
    projectId: project.manifest.projectId,
    workId: project.manifest.activeWorkId,
  };
}

export function activeWork(manifest: ProjectManifest) {
  return manifest.works.find((w) => w.id === manifest.activeWorkId) ?? manifest.works[0];
}

export function within(root: string, path: string) {
  return path === root || path.startsWith(root.replace(/\/$/, '') + '/');
}

export function validRelativeFile(name: string) {
  return (
    typeof name === 'string' &&
    !!name &&
    !/[\\:\x00-\x1f]/.test(name) &&
    !/^[A-Za-z]:/.test(name) &&
    name.split('/').every((part) => part && !part.startsWith('.') && part !== '..') &&
    /\.(?:md|markdown|txt)$/i.test(name)
  );
}

/** Shared series references are visible. A sibling manuscript and its work-specific notes never are. */
export function belongsToWork(manifest: ProjectManifest, path: string) {
  if (manifest.kind !== 'series') return true;
  const work = activeWork(manifest);
  if (within('manuscript', path)) return within(work.manuscriptRoot, path);
  if (path.normalize('NFC').toLowerCase() === 'planning/滚动规划.md') return work.id === 'work-1';
  const [folder, id, file] = path.split('/');
  if (
    file &&
    ['planning', 'canon', 'decisions', 'research'].includes(folder) &&
    (/^work-/i.test(id) ||
      manifest.works.some((w) => w.id.normalize('NFC').toLowerCase() === id.normalize('NFC').toLowerCase()))
  )
    return work.id === id;
  return true;
}

export function editableFile(manifest: ProjectManifest, file: string) {
  return (
    validRelativeFile(file) &&
    /^(?:manuscript|planning|canon|decisions|research)\//.test(file) &&
    belongsToWork(manifest, file)
  );
}

export function requireEditableFile(manifest: ProjectManifest, file: string) {
  if (!editableFile(manifest, file)) throw new Error('请选择当前作品中的正文或资料文件。');
  return file;
}

export function validateWritePaths(manifest: ProjectManifest, role: AgentRole, paths: string[]) {
  if (!['writer', 'researcher'].includes(role)) {
    if (paths.length) throw new Error('这项分析只能读取材料。');
    return [];
  }
  const root = role === 'writer' ? activeWork(manifest).manuscriptRoot : 'research';
  const unique = [...new Set(paths)];
  if (
    !unique.length ||
    unique.some((name) => !validRelativeFile(name) || !within(root, name) || !belongsToWork(manifest, name))
  )
    throw new Error(
      role === 'writer'
        ? '请明确选择当前作品中允许修改的正文章节，不可授权整个目录。'
        : '资料研究只允许写入 research/ 下本次选定的文件。'
    );
  return unique;
}

const inputFiles = new Set(['filePath', 'primaryFile', 'sourceFile', 'path', 'from', 'to', 'source']);
const inputLists = new Set([
  'scope',
  'links',
  'readPaths',
  'writePaths',
  'requestedPaths',
  'alignmentPaths',
  'omittedPaths',
  'sourcePaths',
  'reviewPaths',
  'contextSources',
]);
// Scope checks and move projections must agree about every nested citation.
// Material receipts describe the original request and are never renamed.
export const eventCitationFields = [
  'anchor',
  'evidence',
  'passage',
  'keepPassages',
  'followUp',
  'sources',
  'change',
  'chapterReadings',
  'findings',
  'unanchored',
  'readings',
  'coldReading',
  'notes',
  'rechecks',
  'recheckTargets',
  'coldResolutions',
  'commentSources',
  'quoteNormalizations',
  'assessments',
  'taskAlignment',
] as const;
const inputEvidence = new Set<string>([...eventCitationFields, 'materialSummary']);

/** Only structured inputs or citations establish ownership. Never infer it from
 * prose or from legacy whole-repository digest maps used to audit disk changes. */
export function eventScope(manifest: ProjectManifest, event: NovelEvent): 'other' | 'current' | 'ambiguous' {
  const active = activeWork(manifest);
  if (event.workId && event.workId !== active.id) return 'other';
  if (manifest.kind !== 'series') return 'current';
  const payload = event.payload as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== 'object') return 'other';
  const owner = typeof payload.workId === 'string' ? payload.workId : event.workId;
  if (owner && owner !== active.id) return event.workId ? 'ambiguous' : 'other';
  let here = false,
    elsewhere = false;
  const examine = (item: unknown) => {
    if (typeof item !== 'string' || !/^(?:manuscript|planning|canon|decisions|research)[/\\]/i.test(item))
      return;
    if (
      !/^(?:manuscript|planning|canon|decisions|research)\//.test(item) ||
      item.includes('\\') ||
      item.split('/').some((part) => part === '..' || part === '.')
    ) {
      elsewhere = true;
      return;
    }
    if (!belongsToWork(manifest, item)) {
      elsewhere = true;
      return;
    }
    const [folder, id] = item.split('/');
    if (folder === 'manuscript' || id === active.id || item === 'planning/滚动规划.md') here = true;
  };
  const pending: unknown[] = [payload];
  while (pending.length) {
    const part = pending.pop();
    if (!part || typeof part !== 'object') continue;
    if (Array.isArray(part)) {
      for (const item of part) if (item && typeof item === 'object') pending.push(item);
      continue;
    }
    for (const [name, value] of Object.entries(part)) {
      if (inputFiles.has(name)) examine(value);
      else if (name === 'requestedHashes' && value && typeof value === 'object') {
        for (const file of Object.keys(value)) examine(file);
      } else if (inputLists.has(name) && Array.isArray(value)) for (const file of value) examine(file);
      else if (inputEvidence.has(name) && value && typeof value === 'object') pending.push(value);
    }
  }
  if (elsewhere) return here || owner ? 'ambiguous' : 'other';
  return here || owner || payload.level === 'series' || active.id === 'work-1' ? 'current' : 'other';
}

export function eventBelongsToWork(manifest: ProjectManifest, event: NovelEvent) {
  return eventScope(manifest, event) === 'current';
}

/** Existing unscoped snapshots belong to the original work, even if it is currently in the bin. */
export function workProfile(manifest: ProjectManifest) {
  const work = activeWork(manifest);
  return manifest.kind === 'novel' || work.id === 'work-1'
    ? manifest.authorProfile
    : manifest.workProfiles?.[work.id];
}

/** A series' shared material cannot be made private (or vice versa) by a rename. */
export function locationGroup(manifest: ProjectManifest, name: string) {
  if (!editableFile(manifest, name)) return undefined;
  const [folder, work] = name.split('/');
  if (manifest.kind === 'novel') return folder;
  if (folder === 'planning' && name === 'planning/滚动规划.md') return 'planning/work-1';
  return work === manifest.activeWorkId ? folder + '/' + work : folder;
}

export function chapterLabel(file: string) {
  return file
    .replace(/^manuscript\/(?:work-\d+\/)?/, '')
    .replace(/\.(?:md|markdown|txt)$/i, '')
    .replaceAll('/', ' · ');
}

export function decisionTitle(paths: Iterable<string>) {
  const distinct = [...new Set(paths)];
  return distinct.length
    ? '作者取舍 · ' + chapterLabel(distinct[0]) + (distinct.length > 1 ? ' 等 ' + distinct.length + ' 章' : '')
    : '原句上的作者取舍';
}
