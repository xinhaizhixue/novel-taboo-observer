import { movedSource } from '../shared/file-selection';
import type { ContextPack, ProjectFile } from '@/shared/types';

function recount(pack: ContextPack, items: ContextPack['items']) {
  return {
    ...pack,
    items,
    characters: items.filter((item) => item.included).reduce((sum, item) => sum + item.characters, 0),
  };
}

/** Classify the actual preview, including items outside the current search or
 * page. The picker records requested paths, even if a chapter did not fit. */
export function writerReferences(pack?: ContextPack) {
  if (!pack?.previewed || pack.role !== 'writer' || pack.writePaths?.length !== 1 ||
      !pack.readPaths?.length) return;
  const requested = new Set(pack.readPaths);
  const extras: ContextPack['items'] = [];
  let included = 0;
  let added = 0;
  let linked = 0;
  for (const item of pack.items) {
    if (item.kind !== 'manuscript' || !item.included || item.unmatched ||
        item.source === pack.filePath || item.source === pack.writePaths[0]) continue;
    if (requested.has(item.source)) included++;
    else if (item.manual) added++;
    else if (pack.readingBasis?.[item.source]) linked++;
    else extras.push(item);
  }
  const summary = [
    `指定参考已选 ${included} / ${requested.size} 章`,
    added && `另勾选 ${added} 章`,
    linked && `关联原文 ${linked} 章`,
    extras.length && `自动选入 ${extras.length} 章`,
  ].filter(Boolean).join(' · ');
  return { extras, summary };
}

/** Same exclusions as unticking these rows individually, in one closed
 * preview. Never copy a row or id from a prior preview. */
export function excludeAutomaticChapters(pack: ContextPack) {
  const extras = new Set(writerReferences(pack)?.extras);
  if (!extras.size) return pack;
  return recount(pack, pack.items.map(item =>
    extras.has(item) ? { ...item, included: false, manual: true } : item
  ));
}

export function setContextItemIncluded(
  pack: ContextPack,
  itemId: string,
  included: boolean
): { pack: ContextPack; error?: string } {
  const target = pack.items.find((item) => item.id === itemId);
  if (!target) return { pack, error: '找不到这条上下文内容。' };
  if (target.unmatched) return { pack, error: '这组材料暂时没有匹配内容，重新匹配后才可加入。' };
  if ((target.kind === 'current-buffer' || pack.writePaths?.includes(target.source)) && !included)
    return { pack, error: '当前任务直接作用的正文不能排除；请缩小任务范围或切换文件。' };
  const next = recount(
    pack,
    pack.items.map((item) => (item.id === itemId ? { ...item, included, manual: true } : item))
  );
  if (next.characters > next.budget)
    return { pack, error: `加入后将超过上下文预算 ${next.budget.toLocaleString()} 字符。请先排除其他内容。` };
  if (!included && pack.selectedVoice && (target.kind === 'workbench-state' ||
      (target.kind === 'manuscript' && pack.readingBasis?.[target.source]))) next.selectedVoice = undefined;
  return { pack: next };
}

export function addAuthorContextNote(
  pack: ContextPack,
  contentInput: string,
  id: string
): { pack: ContextPack; error?: string } {
  const content = contentInput.trim();
  if (!content) return { pack, error: '请先填写本轮补充。' };
  const note = {
    id,
    kind: 'author-note',
    title: '作者补充',
    source: 'author://task-context',
    content,
    reason: '只对本轮生效',
    manual: true,
    characters: content.length,
    included: true,
  };
  const prior = pack.items.find((item) => item.id === id);
  if (prior && prior.kind !== 'author-note') return { pack, error: '补充说明已变化，请从当前列表重新选择。' };
  const next = recount(
    pack,
    prior ? pack.items.map((row) => (row.id === id ? note : row)) : [...pack.items, note]
  );
  if (next.characters > next.budget)
    return {
      pack,
      error: `补充内容将超过上下文预算 ${next.budget.toLocaleString()} 字符。请先排除其他内容或缩短补充。`,
    };
  return { pack: next };
}

/** A direction can be discussed before there is an open file. Never substitute a different buffer for its materials. */
export async function rebuildMaterials(
  api: Pick<import('../shared/types').WorkbenchApi, 'createContextPack' | 'readFile'>,
  scope: import('@/shared/types').ViewScope,
  draft: { path: string; content: string } | null,
  preferences: ContextPack | null,
  current: () => boolean
) {
  if (!preferences) throw new Error('先在写作助手选择任务，点“本轮材料”查看。');
  if (preferences.projectId !== scope.projectId || preferences.workId !== scope.workId || !current())
    throw new Error('作品或任务已切换，请重新选择。');
  const { filePath, task, role, mode, passage, readPaths, writePaths, budget } = preferences;
  const content = !filePath
    ? undefined
    : draft?.path === filePath
    ? draft.content
    : (await api.readFile(filePath, scope)).content;
  if (!current()) throw new Error('稿件有变化，请再准备一次。');
  const pack = await api.createContextPack({
    ...scope,
    intent: preferences.plan?.intent,
    sourceKeys: preferences.sourceKeys,
    task,
    onlyChapter: preferences.onlyChapter,
    filePath,
    content,
    role,
    mode,
    passage,
    preferences,
    readPaths,
    writePaths,
    budget,
  });
  if (!current() || pack.projectId !== scope.projectId || pack.workId !== scope.workId)
    throw new Error('稿件有变化，请再准备一次。');
  return pack;
}

/** Only index a book when it or the preview changes. Typing in the open
 * chapter must not walk every reference in a long work on each keystroke.
 * The main process independently verifies every selected source on send. */
export function watchPreview(
  pack: ContextPack | null,
  files?: readonly ProjectFile[],
  identities?: Readonly<Record<string, string>>
) {
  if (!pack?.previewed || !files) return;
  const moved = movedSource(pack.sourceKeys, identities);
  if (moved) return () => moved;
  const byName = new Map(files.map((file) => [file.path, file]));
  for (const [name, hash] of Object.entries(pack.readingBasis ?? {})) {
    const cited = byName.get(name);
    if (!cited || cited.unreadable || (cited.hash && cited.hash !== hash)) return () => name;
  }
  let active: ContextPack['items'][number] | undefined;
  for (const row of pack.items) {
    if (!row.included || !row.hash || !row.source.startsWith('manuscript/')) continue;
    if (row.kind === 'current-buffer') {
      active = row;
      continue;
    }
    if (row.kind !== 'manuscript') continue;
    const file = byName.get(row.source);
    if (!file || file.unreadable || (file.hash && file.hash !== row.hash)) return () => row.source;
  }
  if (!active) return;
  const { source, truncated, content, hash } = active;
  const saved = byName.get(source);
  return (draft?: { path: string; content: string; diskHash?: string; state: string } | null) => {
    if (draft?.path === source) {
      // A full preview may contain changes that had not yet been saved.
      if (!truncated) return draft.content === content ? undefined : source;
      if (draft.state === 'saved' && draft.diskHash) return draft.diskHash === hash ? undefined : source;
      return;
    }
    if (!saved || saved.unreadable || (saved.hash && saved.hash !== hash)) return source;
  };
}
