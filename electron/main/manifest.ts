import path from 'node:path';
import type { ProjectManifest } from '../../src/shared/types.js';
import { MANIFEST_PATH } from '../../src/shared/constants.js';
import { assertStorageId, atomicWrite, checkedPath, readJson, safeRelative } from './utils.js';

export function validateManifest(root: string, manifest: ProjectManifest) {
  assertStorageId(manifest.projectId);
  if (!Number.isInteger(manifest.schemaVersion) || !['novel', 'series'].includes(manifest.kind) || !Array.isArray(manifest.works) || !manifest.works.length)
    throw new Error('作品清单缺少有效版本或作品条目，未改动原文件。');
  const ids = new Set<string>();
  const directories: string[] = [];
  for (const work of manifest.works) {
    assertStorageId(work.id);
    if (typeof work.manuscriptRoot !== 'string') throw new Error('作品清单缺少正文目录。');
    const relative = work.manuscriptRoot.replace(/\/$/, '');
    const directory = relative.normalize('NFC').toLowerCase();
    if (!relative || relative.includes('\\') || relative.startsWith('.') || path.isAbsolute(relative) ||
        safeRelative(root, relative) !== relative || ids.has(work.id) ||
        directories.some((existing) => directory === existing || directory.startsWith(existing + '/') || existing.startsWith(directory + '/')))
      throw new Error('作品清单有重复编号、重叠或无效的正文目录。请核对清单，原文已保留。');
    directories.push(directory);
    ids.add(work.id);
  }
  if (manifest.activeWorkId && !ids.has(manifest.activeWorkId)) throw new Error('作品清单中的当前作品不存在。');
}

export async function publishManifest(root: string, base: ProjectManifest, next: ProjectManifest) {
  validateManifest(root, next);
  const target = await checkedPath(root, MANIFEST_PATH);
  await atomicWrite(target, JSON.stringify(next, null, 2) + '\n', {
    beforePublish: async () => {
      if (JSON.stringify(await readJson(target)) !== JSON.stringify(base))
        throw new Error('作品清单已被其他窗口更改，请重新打开作品再试。');
    }
  });
}

export function nextWorkNumber(manifest: ProjectManifest) {
  const numbers = manifest.works.map((work) => Number(/^manuscript\/work-(\d+)\/?$/.exec(work.manuscriptRoot)?.[1] || 0));
  return Math.max(1, Number.isSafeInteger(manifest.nextWorkNumber) ? manifest.nextWorkNumber! : 1,
    ...numbers.filter(n => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER - 1).map(n => n + 1));
}
