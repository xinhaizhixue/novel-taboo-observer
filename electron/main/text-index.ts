import { chapterSubtitle } from '../../src/shared/chapter-subtitle.js';
import { isUtf8 } from 'node:buffer';
import { lstat, readFile } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import { scanTextTree } from './text-tree.js';
import { manuscriptLengths } from '../../src/shared/manuscript.js';
import { compareNaturalPath } from '../../src/shared/natural-sort.js';
import type { ProjectFile, ProjectManifest } from '../../src/shared/types.js';
import { editableFile } from '../../src/shared/work-scope.js';
import { checkedPath, hashText } from './utils.js';

export function revisionOf(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

export function fileCategory(relative: string): ProjectFile['category'] {
  if (relative.startsWith('manuscript/')) return 'manuscript';
  if (relative.startsWith('canon/')) return 'canon';
  if (relative.startsWith('planning/')) return 'planning';
  if (relative.startsWith('research/')) return 'research';
  if (relative.startsWith('decisions/')) return 'decision';
  if (relative.startsWith('.novel/')) return 'system';
  return 'other';
}

async function batches<T, U>(items: T[], read: (item: T) => Promise<U>) {
  const result: U[] = [];
  for (let start = 0; start < items.length; start += 32) {
    result.push(...(await Promise.all(items.slice(start, start + 32).map(read))));
  }
  return result;
}

interface Text {
  content: string;
  hash: string;
  bodyCharacters?: number;
  readingLength?: number;
  chapterSubtitle?: string;
  revision: string;
}
const changed = () => Object.assign(new Error('作品目录正在变化，请稍后再试。'), { code: 'ESTALE' });

/** Per-open-project, rebuildable memory only. Publishing, restoration, export and Git use fresh disk checks. */
export class UnreadableText extends Error {
  constructor(name: string) {
    super(name + ' 不是可读的 UTF-8 文本，请保留原件并转换副本。');
  }
}
function decodable(bytes: Buffer) {
  return !bytes.includes(0) && isUtf8(bytes);
}

export class TextIndex {
  skippedDirectories: string[] = [];
  private cache = new Map<string, Text>();
  private revisions = new WeakMap<ProjectFile, string>();
  private characters = 0;
  private digests = new Map<string, { revision: string; hash: string; unreadable?: true }>();
  private counters = { textReads: 0, textHits: 0, textBytes: 0, digestReads: 0 };
  constructor(private readonly root: string, private readonly maxCharacters = 24_000_000) {}
  get stats() {
    return { ...this.counters };
  }

  forget(file: string) {
    const previous = this.cache.get(file);
    if (previous) this.characters -= previous.content.length;
    this.cache.delete(file);
    this.digests.delete(file);
  }

  async files() {
    const { files: names, skipped } = await scanTextTree(this.root, 'index');
    this.skippedDirectories = skipped;
    const entries = await batches(names, async (name) => {
      try {
        const info = await lstat(path.join(this.root, name), { bigint: true });
        if (!info.isFile()) return;
        const file: ProjectFile = {
          path: name,
          name: path.basename(name),
          category: fileCategory(name),
          extension: path.extname(name).toLowerCase(),
          size: Number(info.size),
          modifiedAt: info.mtime.toISOString(),
        };
        const revision = revisionOf(info);
        this.revisions.set(file, revision);
        const saved = this.cache.get(name);
        if (saved?.revision === revision && saved.chapterSubtitle) file.chapterSubtitle = saved.chapterSubtitle;
        const digest = this.digests.get(name);
        if (digest?.revision === revision && digest.unreadable) {
          file.unreadable = true;
          file.hash = digest.hash;
        }
        return file;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    });
    const visible = entries.filter((item): item is ProjectFile => !!item);
    const keep = new Set(visible.map((item) => item.path));
    for (const name of this.digests.keys()) if (!keep.has(name)) this.digests.delete(name);
    for (const name of this.cache.keys()) if (!keep.has(name)) this.forget(name);
    return visible.sort((a, b) => compareNaturalPath(a.path, b.path));
  }

  private async digest(file: ProjectFile) {
    const name = file.path;
    const revision = this.revisions.get(file)!;
    for (const cached of [this.cache.get(name), this.digests.get(name)]) {
      if (cached?.revision === revision) return cached.hash;
    }
    const target = await checkedPath(this.root, name);
    const bytes = await readFile(target);
    if (!decodable(bytes)) file.unreadable = true;
    const hash = hashText(bytes);
    this.counters.digestReads++;
    if (revisionOf(await lstat(target, { bigint: true })) !== revision) throw changed();
    this.digests.set(name, { revision, hash, unreadable: file.unreadable });
    return hash;
  }

  /** An Agent receives only changes in its original work. The unscoped
   * audit can still include system notes. Neither grants write access. */
  async changeSnapshot(work?: ProjectManifest) {
    const files = (await this.files()).filter((file) => !work || editableFile(work, file.path));
    const hashes = await batches(files, async (file) => [file.path, await this.digest(file)] as const);
    return Object.fromEntries(hashes) as Record<string, string>;
  }

  async read(file: ProjectFile) {
    const name = file.path;
    const revision = this.revisions.get(file);
    if (file.unreadable) throw new UnreadableText(name);
    const previous = this.cache.get(name);
    if (revision && previous?.revision === revision) {
      this.counters.textHits++;
      return previous;
    }
    const target = await checkedPath(this.root, name);
    const bytes = await readFile(target);
    const info = await lstat(target, { bigint: true });
    if (!info.isFile() || (revision && revisionOf(info) !== revision) || bytes.length !== Number(info.size))
      throw changed();
    if (!decodable(bytes)) {
      this.forget(name);
      const hash = hashText(bytes);
      this.digests.set(name, { revision: revisionOf(info), hash, unreadable: true });
      file.hash = hash;
      file.unreadable = true;
      throw new UnreadableText(name);
    }
    const content = bytes.toString('utf8');
    this.counters.textReads++;
    this.counters.textBytes += bytes.length;
    const current: Text = {
      content,
      hash: hashText(bytes),
      revision: revisionOf(info),
      ...(file.category === 'manuscript' ? manuscriptLengths(content) : {}),
      chapterSubtitle: chapterSubtitle(name, content),
    };
    this.forget(name);
    if (content.length <= this.maxCharacters) {
      this.cache.set(name, current);
      this.characters += content.length;
      while (this.characters > this.maxCharacters) this.forget(this.cache.keys().next().value!);
    }
    return current;
  }

  async snapshot(files: ProjectFile[], manifest: ProjectManifest, allWorks: boolean) {
    const indexed = files.filter(
      (item) =>
        ['manuscript', 'planning', 'canon'].includes(item.category) &&
        (allWorks || editableFile(manifest, item.path))
    );
    const results = await batches(indexed, async (file) => {
      if (file.unreadable) return;
      const doc = await this.read(file).catch((error) => {
        if (error instanceof UnreadableText) return;
        throw error;
      });
      if (!doc) return;
      file.hash = doc.hash;
      if (file.category === 'manuscript') {
        file.bodyCharacters = doc.bodyCharacters;
        file.readingLength = doc.readingLength;
        if (doc.chapterSubtitle) file.chapterSubtitle = doc.chapterSubtitle;
        file.textLength = doc.content.length;
      }
      return { path: file.path, content: doc.content, body: file.category === 'manuscript' };
    });
    // Research and decision notes participate in change review, but their
    // full text is neither loaded into planning nor retained in the text cache.
    await batches(
      files.filter(
        (file) => ['research', 'decision'].includes(file.category) && editableFile(manifest, file.path)
      ),
      async (file) => {
        file.hash = await this.digest(file);
      }
    );
    const items = results.filter((row): row is NonNullable<typeof row> => !!row);
    const currentTexts = new Map(items.filter((item) => item.body).map((item) => [item.path, item.content]));
    const planningDocuments = items.filter((item) => !item.body);
    return { files, currentTexts, planningDocuments };
  }
}
