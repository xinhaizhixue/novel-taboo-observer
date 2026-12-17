import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RecentWork } from '../../src/shared/types.js';
import { SerialQueue, checkedPath, exists, now, readJson, writeJson } from './utils.js';

export function localLocation(input: string) {
  if (typeof input !== 'string' || !input.trim() || /[\x00-\x1f]/.test(input.trim()))
    throw new Error('请填写本机的文件或文件夹位置。');
  let name = input.trim();
  if (name.startsWith('file://')) {
    try {
      name = fileURLToPath(name);
    } catch {
      throw new Error('无法读取这个位置。请使用本机文件或文件夹。');
    }
  }
  if (name.startsWith('~/')) name = path.join(os.homedir(), name.slice(2));
  if (!path.isAbsolute(name) || /[\x00-\x1f]/.test(name)) throw new Error('请使用完整的本机位置。');
  name = path.resolve(name);
  if (name === path.parse(name).root || name === os.homedir())
    throw new Error('请选择具体的作品目录，避免包含其他文件。');
  return name;
}

interface HistoryFile {
  recentProject?: string;
  recentWorks?: RecentWork[];
  updatedAt?: string;
}
const usable = (value: unknown): value is string =>
  typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0');

/** App-local navigation hints only. Never enumerate or initialize projects just to show the list. */
export class Library {
  private writes = new SerialQueue();
  constructor(private filename: string) {}
  private async read() {
    const file = await readJson<HistoryFile>(this.filename, {});
    const recentProject = usable(file?.recentProject) ? file.recentProject : undefined;
    const rows = Array.isArray(file?.recentWorks)
      ? file.recentWorks.filter(
          (item) => usable(item?.root) && typeof item?.title === 'string' && typeof item?.updatedAt === 'string'
        )
      : [];
    if (recentProject && !rows.some((item) => item.root === recentProject))
      rows.unshift({
        root: recentProject,
        title: path.basename(recentProject),
        updatedAt: typeof file.updatedAt === 'string' ? file.updatedAt : '',
      });
    return { recentProject, rows: rows.slice(0, 12) };
  }
  async last() {
    const { recentProject } = await this.read();
    if (!recentProject) return null;
    // A moved project or unmapped volume must not trigger initialization of an unrelated folder at startup.
    const manifest = await checkedPath(recentProject, '.novel/manifest.json');
    return (await exists(manifest)) && (await exists(path.join(recentProject, '.git'))) ? recentProject : null;
  }
  async list() {
    return (await this.read()).rows;
  }
  remember(root: string, title: string) {
    return this.writes.run(async () => {
      const { rows } = await this.read();
      const updatedAt = now();
      await writeJson(this.filename, {
        recentProject: root,
        updatedAt,
        recentWorks: [{ root, title, updatedAt }, ...rows.filter((item) => item.root !== root)].slice(0, 12),
      });
    });
  }
  forget(root: string) {
    return this.writes.run(async () => {
      const { rows, recentProject } = await this.read();
      const recentWorks = rows.filter((item) => item.root !== root);
      await writeJson(this.filename, {
        recentProject: recentProject === root ? undefined : recentProject,
        updatedAt: now(),
        recentWorks,
      });
      return recentWorks;
    });
  }
}
