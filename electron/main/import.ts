import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { scanTextTree } from './text-tree.js';
import { bookLayout } from './book-creation.js';
import { importSource, importSample } from './import-text.js';
import type { ImportPreview, ProjectCreateInput, LegacyEncoding } from '../../src/shared/types.js';
import { manuscriptCharacters } from '../../src/shared/manuscript.js';
import { validRelativeFile } from '../../src/shared/work-scope.js';
import { compareNaturalPath } from '../../src/shared/natural-sort.js';
import { checkedPath, exists, uid } from './utils.js';

export interface ImportedFile {
  path: string;
  content: string;
}
interface SourceFile {
  root: string;
  relative: string;
  name: string;
  hash: string;
  encodings: LegacyEncoding[];
}

async function canonicalDestination(target: string) {
  let cursor = path.resolve(target);
  const tail: string[] = [];
  while (!(await exists(cursor))) {
    tail.unshift(path.basename(cursor));
    const parent = path.dirname(cursor);
    if (parent === cursor) throw new Error('无法访问导入目录。');
    cursor = parent;
  }
  return path.join(await realpath(cursor), ...tail);
}

function inside(root: string, file: string) {
  const relative = path.relative(root, file);
  return (
    relative === '' ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
}

export function splitChapters(content: string) {
  const pattern =
    /^[\t \u3000\ufeff]*(?:#{1,5}[\t ]*)?第[〇零一二三四五六七八九十百千万两\d]+[章回节话](?:[ \t\u3000:：·—-]+[^\r\n]{0,70})?[\t ]*\r?$/gmu;
  const matches = Array.from(content.matchAll(pattern));
  if (matches.length < 2) return [];
  const width = String(matches.length).length;
  return matches.map((match, i) => {
    const title = match[0]
      .trim()
      .replace(/^#+\s*/, '')
      .replace(/[\\/:*?"<>|\0]/g, '_')
      .slice(0, 60)
      .replace(/[\ud800-\udbff]$/u, '');
    return {
      path: String(i + 1).padStart(width, '0') + ' ' + title + '.txt',
      content: content.slice(i === 0 ? 0 : match.index, matches[i + 1]?.index),
    };
  });
}

/** The main process keeps the selected paths and byte hashes. Only legacy conversions need text samples. */
export class ImportService {
  private selection?: { id: string; folder?: string; files: SourceFile[]; splittable: boolean };
  async inspectLooseDirectory(root: string) {
    if (!(await exists(root))) throw new Error('找不到这个作品目录。请确认它没有移动，或重新选择。');
    return (await bookLayout(root)) === 'import' ? this.inspect([root], true) : null;
  }

  async inspect(paths: string[], loose = false): Promise<ImportPreview> {
    this.selection = undefined;
    if (!paths.length || paths.some((file) => !path.isAbsolute(file)))
      throw new Error('请选择本机的稿件文件或目录。');
    const info = await lstat(paths[0]);
    const folder = info.isDirectory() ? await realpath(paths[0]) : undefined;
    if (info.isSymbolicLink()) throw new Error('请直接选择原文件，不要选择链接。');
    let root = folder;
    if (!loose && root && (await exists(path.join(root, 'manuscript'))))
      root = await checkedPath(root, 'manuscript');
    const tree = root ? await scanTextTree(root, loose ? 'loose' : 'import') : undefined;
    const candidates =
      root && tree
        ? tree.files.map((relative) => ({ root: root!, relative }))
        : paths.map((file) => ({ root: path.dirname(file), relative: path.basename(file) }));
    candidates.sort((a, b) => compareNaturalPath(a.relative, b.relative));
    const title = path.basename(paths[0], folder ? '' : path.extname(paths[0]));
    const result: ImportPreview = { id: uid('import'), title, files: [], parts: [], warnings: [] };
    for (const name of tree?.skipped ?? [])
      result.warnings.push(name + ' · 独立作品或版本库已跳过，如需导入请单独选择。');
    const files: SourceFile[] = [];
    const keys = new Set<string>();
    for (const source of candidates) {
      const name = source.relative.replace(/\.(md|txt|markdown)$/i, (ext) => ext.toLowerCase());
      const key = name.normalize('NFC').toLowerCase();
      if (keys.has(key)) throw new Error('所选文件重名，请先区分文件名 ' + name);
      if (!validRelativeFile(name)) {
        result.warnings.push(name + ' · 不支持的文件名');
        continue;
      }
      try {
        const { hash, options } = await importSource(await checkedPath(source.root, source.relative));
        const readings = options.flatMap(({ encoding, content }) =>
          encoding
            ? [
                {
                  encoding,
                  sample: importSample(content),
                  characters: manuscriptCharacters(content),
                  parts: candidates.length === 1 ? splitChapters(content).map((part) => part.path) : undefined,
                },
              ]
            : []
        );
        keys.add(key);
        files.push({ ...source, name, hash, encodings: readings.map((item) => item.encoding) });
        const [first] = options;
        const characters = readings[0]?.characters ?? manuscriptCharacters(first.content);
        result.files.push(readings.length ? { name, characters, readings } : { name, characters });
        if (candidates.length === 1 && !readings.length)
          result.parts = splitChapters(first.content).map((part) => part.path);
      } catch (cause) {
        result.warnings.push(name + ' · ' + (cause as Error).message);
      }
    }
    if (!files.length) throw new Error('没有可导入的 Markdown 或 TXT 稿件。' + (result.warnings[0] || ''));
    this.selection = { id: result.id, folder, files, splittable: candidates.length === 1 };
    return result;
  }

  async prepare(input: ProjectCreateInput): Promise<ImportedFile[]> {
    if (!input.import) return [];
    const selection = this.selection;
    if (!selection || selection.id !== input.import.id) throw new Error('请重新选择要导入的原稿。');
    if (!path.isAbsolute(input.root)) throw new Error('请选择新作品目录。');
    const dest = await canonicalDestination(input.root);
    if (selection.folder && (inside(selection.folder, dest) || inside(dest, selection.folder)))
      throw new Error('新作品请放在原目录之外，原稿不会改动。');
    const included = new Set(input.import.names);
    const selected = selection.files.filter((item) => included.has(item.name));
    if (!included.size || selected.length !== included.size) throw new Error('请先选中要导入的章节。');
    const chapters: ImportedFile[] = [];
    for (const source of selected) {
      const conversions = input.import.conversions;
      const choice =
        conversions && Object.hasOwn(conversions, source.name) ? conversions[source.name] : undefined;
      if (source.encodings.length ? !choice || !source.encodings.includes(choice) : choice !== undefined)
        throw new Error('请核对旧稿的预览文字再导入 ' + source.name);
      const { options } = await importSource(await checkedPath(source.root, source.relative), source.hash);
      const file = options.find((option) => option.encoding === choice);
      if (!file) throw new Error('无法重现选定的文字，请重新预览。');
      if (input.import.split) {
        const parts = selected.length === 1 && selection.splittable ? splitChapters(file.content) : [];
        if (!parts.length) throw new Error('当前选择无法拆章。');
        chapters.push(...parts);
      } else chapters.push({ path: source.name, content: file.content });
    }
    return chapters;
  }
  clear() {
    this.selection = undefined;
  }
}
