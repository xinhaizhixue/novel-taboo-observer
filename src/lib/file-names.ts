import { createContext, useContext } from 'react';
import { chapterLabel, fileTitle } from './format';

export type PathLabel = (path: string) => string;
const ordinary = { chapterLabel, fileTitle, treeTitle: fileTitle };
const key = (value: string) => value.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
function conflicts(paths: readonly string[], label: PathLabel) {
  const seen = new Map<string, string>(),
    hits = new Set<string>();
  for (const path of paths) {
    const name = key(label(path));
    const previous = seen.get(name);
    if (previous !== undefined && previous !== path) {
      hits.add(previous);
      hits.add(path);
    } else seen.set(name, path);
  }
  return hits;
}

// Resolve against the whole open work, before filtering, pagination or
// hiding blocked choices. Keep short labels when no collision exists.
function rawNames(files: readonly { path: string }[]) {
  const paths = Array.from(new Set(files.map((file) => file.path)));
  const short = conflicts(paths, fileTitle);
  // If one leaf already ends in a suffix, revealing a sibling's suffix
  // must not produce two identical labels in the directory.
  const full = conflicts(paths, (path) => chapterLabel(path).replace(/(?:\.(?:md|markdown|txt))+$/i, ''));
  if (!short.size && !full.size) return ordinary;
  const detailed = (path: string) => path.replace(/^manuscript\//, '');
  const name = (path: string) => (full.has(path) ? detailed(path) : chapterLabel(path));
  const brief = (path: string) => (short.has(path) || full.has(path) ? name(path) : fileTitle(path));
  const treeTitle = (path: string) => (full.has(path) ? path.split('/').at(-1)! : fileTitle(path));
  return { chapterLabel: name, fileTitle: brief, treeTitle };
}
// Only use saved subtitles in live navigation. Old reports, backups and
// citations keep their own names even if a new chapter reuses the path.
export function bookFileNames(
  files: readonly { path: string; chapterSubtitle?: string; unreadable?: boolean }[]
) {
  const names = rawNames(files);
  const suffixes = new Map<string, string>();
  for (const file of files) {
    if (
      file.chapterSubtitle &&
      !file.unreadable &&
      file.path.startsWith('manuscript/') &&
      !fileTitle(file.path).endsWith(file.chapterSubtitle)
    )
      suffixes.set(file.path, ' ' + file.chapterSubtitle);
  }
  if (!suffixes.size) return { ...names, navigation: names };
  const paths = files.map((file) => file.path);
  const decorate = (label: PathLabel) => (path: string) => label(path) + (suffixes.get(path) ?? '');
  // Preserve the visible distinction between a handwritten filename and a
  // numbered sibling whose subtitle happens to spell the same thing.
  for (const label of [names.fileTitle, names.chapterLabel]) {
    for (const path of conflicts(paths, decorate(label))) suffixes.delete(path);
  }
  return {
    ...names,
    navigation: {
      fileTitle: decorate(names.fileTitle),
      chapterLabel: decorate(names.chapterLabel),
      treeTitle: decorate(names.treeTitle),
    },
  };
}
export const FileNames = createContext({ ...ordinary, navigation: ordinary });
export const useFileNames = () => useContext(FileNames);
export const useNavigationNames = () => useFileNames().navigation;
