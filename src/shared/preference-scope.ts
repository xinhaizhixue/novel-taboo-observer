import type { AuthorStyleRule, ProjectState } from './types.js';

// A shared preference file cannot know the chapter identity in another book.
export const chooseChapter = 'choose-chapter';

export function chapterTargets(paths: Iterable<string>, keys?: ProjectState['chapterKeys']) {
  return Object.fromEntries(
    [...paths].filter((path) => path.startsWith('manuscript/')).map((path) => [path, keys?.[path] ?? path])
  );
}

export function preferenceChapters(state: Pick<ProjectState, 'files' | 'chapterKeys'>) {
  const choices = new Map<string, string>();
  for (const file of state.files) {
    if (file.category !== 'manuscript' || file.unreadable) continue;
    choices.set(state.chapterKeys?.[file.path] ?? file.path, file.path);
  }
  return choices;
}

/** Each delivered/saved pair is one citation, even when the text spans
 * several lines. Its versions and offsets are separate from editable advice. */
export function fixedPreferenceEvidence(rule: Pick<AuthorStyleRule, 'id' | 'proposedBy' | 'evidence'>) {
  return !!rule.proposedBy || rule.id.startsWith('suggestion-') ||
    rule.evidence.some((entry) => /^manuscript\/[^\n]+\n交稿 [a-f0-9]{64} · 位置 \d+\n/u.test(entry));
}

/** Older suggestions sometimes copied a temporary lookup key into the
 * instruction. Leave author-written words and terms from the story alone. */
export function hasExampleNumber(text: string, sources: readonly string[]) {
  const tokens = (value: string) =>
    value.normalize('NFKC').match(/(?<![a-z0-9_])F(?:20|1\d|[1-9])(?![a-z0-9_])/giu) ?? [];
  const found = tokens(text);
  if (!found.length) return false;
  const original = new Set(sources.flatMap((row) => tokens(row).map((value) => value.toUpperCase())));
  return found.some((value) => !original.has(value.toUpperCase()));
}

export function readablePreference(
  rule: Pick<AuthorStyleRule, 'id' | 'proposedBy' | 'status' | 'text' | 'evidence'>
) {
  return (
    rule.status === 'confirmed' ||
    (!rule.proposedBy && !rule.id.startsWith('suggestion-')) ||
    !hasExampleNumber(rule.text, rule.evidence)
  );
}
