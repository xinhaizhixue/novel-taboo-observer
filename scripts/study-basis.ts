import { lstat, readFile } from 'node:fs/promises';
import { authorGuidance } from '../electron/main/author-guidance.js';
import { factBasis, matchesGoal } from '../electron/main/fact-basis.js';
import { checkedPath, hashText } from '../electron/main/utils.js';
import { compareNaturalPath } from '../src/shared/natural-sort.js';
import { factWithCurrentEvidence } from '../src/shared/story.js';
import { editableFile } from '../src/shared/work-scope.js';
import type { AgentTaskRecord, Goal, ProjectManifest, StoryFact } from '../src/shared/types.js';

export interface StudyBook {
  root: string;
  manifest: ProjectManifest;
  facts: Map<string, StoryFact>;
  goals?: Map<string, Goal>;
}
export interface StudyReading {
  primary: string;
  texts: Map<string, string>;
  hashes: Record<string, string>;
  reader?: AgentTaskRecord;
}

/** Only read named dependencies of an existing, isolated reading. Do not open
 * the project in the app service, migrate it, or publish fresh events. */
export async function verifyStudyBasis(book: StudyBook, reading: StudyReading) {
  const { primary, reader } = reading;
  // Supplementary files may validate a pinned premise, not a literary quote
  // that was absent from the original reading.
  const texts = new Map(reading.texts);
  const hashes = { ...reading.hashes };
  const pins = reader?.factBasis ?? [];
  const files = (reader?.materialSummary ?? []).filter(
    (row) =>
      row.hash &&
      (row.source === '.novel/manifest.json' || /^(?:canon|planning|decisions|research)\//u.test(row.source))
  );
  const guidanceHash = authorGuidance(book.manifest).hash;
  const documents = new Set(files.map((row) => row.source).filter((name) => name !== '.novel/manifest.json'));
  for (const { id } of pins) {
    for (const ev of book.facts.get(id)?.evidence ?? []) {
      if (ev.filePath.startsWith('manuscript/')) documents.add(ev.filePath);
    }
  }
  const missing = new Set<string>();
  for (const name of documents) {
    if (texts.has(name)) continue;
    if (!editableFile(book.manifest, name)) throw new Error('审阅引用超出测试作品范围。');
    try {
      const file = await checkedPath(book.root, name);
      const stat = await lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
        throw new Error('未能安全读取引用版本。');
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file));
      hashes[name] = hashText(content);
      texts.set(name, content);
    } catch {
      missing.add(name);
    }
  }
  const ordered = [...texts.keys()].filter((name) => name.startsWith('manuscript/')).sort(compareNaturalPath);
  const positions = new Map(ordered.map((file, index) => [file, index]));
  const facts = new Map<string, StoryFact>();
  let changed = 0,
    unknown = 0;
  for (const { id, hash } of pins) {
    const source = book.facts.get(id);
    if (
      !source ||
      source.evidence.some((row) => missing.has(row.filePath) || !row.filePath.startsWith('manuscript/'))
    ) {
      unknown++;
      continue;
    }
    const current = factWithCurrentEvidence(source, texts, hashes);
    facts.set(id, current);
    if (factBasis(current, positions, primary) !== hash) changed++;
  }
  for (const { source, hash } of files) {
    if (missing.has(source)) unknown++;
    else if ((source === '.novel/manifest.json' ? guidanceHash : hashes[source]) !== hash) changed++;
  }
  const directions = reader?.goalBasis ?? [];
  for (const pin of directions) {
    const goal = book.goals?.get(pin.id);
    if (!goal) unknown++;
    else if (!matchesGoal(pin, goal, [primary])) changed++;
  }
  const total = files.length + pins.length + directions.length;
  return {
    guidanceHash,
    hashes,
    positions,
    facts,
    goals: book.goals,
    summary: {
      total,
      ...(directions.length ? { directions: directions.length } : {}),
      story: pins.length,
      matched: total - changed - unknown,
      changed,
      unknown,
    },
  };
}
