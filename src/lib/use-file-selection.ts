import { useLayoutEffect, useMemo, useRef } from 'react';
import type { ProjectState } from '../shared/types';
import { selectedSources, selectionProblems } from '../shared/file-selection';

/** Selections belong to the particular file that was on screen. Keep pins
 * while the author temporarily restricts a question to the current chapter.
 * A deliberate deselection releases the pin. Don't clear the hand-written
 * request or expand to a default set of chapters on a background refresh. */
export function useFileSelection(
  project: Pick<ProjectState, 'chapterKeys' | 'files'>,
  session: string,
  primary: string | undefined,
  writes: string[],
  reads: string[],
  held: string[]
) {
  const saved = useRef<{ session: string; keys: Record<string, string> } | undefined>(undefined);
  const previous = saved.current?.session === session ? saved.current.keys : undefined;
  const sourceKeys = selectedSources(
    { filePath: primary, writePaths: writes, readPaths: reads },
    project.chapterKeys
  );
  const current = { ...sourceKeys };
  const moved: string[] = [];
  for (const [path, key] of Object.entries(sourceKeys)) {
    if (previous?.[path] && previous[path] !== key) {
      current[path] = previous[path];
      moved.push(path);
    }
  }
  for (const path of held) current[path] ??= previous?.[path] ?? project.chapterKeys?.[path] ?? path;
  useLayoutEffect(() => {
    saved.current = { session, keys: current };
  });
  const catalog = useMemo(() => new Map(project.files.map((file) => [file.path, file])), [project.files]);
  const problems = selectionProblems(catalog, { readPaths: reads, writePaths: writes }, moved);
  return { sourceKeys, problems };
}
