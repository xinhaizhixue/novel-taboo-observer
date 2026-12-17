import type { NovelEvent } from '../../src/shared/types.js';
import { editExamples, type EditExample, type EditSelection } from '../../src/shared/edit-examples.js';
import { hashText } from './utils.js';
import type { ProjectService } from './project.js';
import type { RecoveryStore } from './recovery.js';

const manual = new Set(['editor-save', 'switch-file', 'before-review']);

/** Trace a complete chain from a local delivered version to the saved editor
 * version. Missing links, undo, old event formats and external writes are unknown. */
export function editorSaves(events: readonly NovelEvent[], workId?: string) {
  const chain = new Map<string, { last: string; predecessors: Set<string> }>();
  for (const event of events) {
    if (event.type !== 'file.changed' || event.workId !== workId) continue;
    const row = event.payload as Record<string, unknown>;
    if (!row || typeof row.path !== 'string' || !row.path.startsWith('manuscript/')) continue;
    if (
      event.source !== 'author' ||
      row.origin !== 'author' ||
      typeof row.reason !== 'string' ||
      !manual.has(row.reason) ||
      typeof row.previousHash !== 'string' ||
      typeof row.hash !== 'string'
    ) {
      chain.delete(row.path);
      continue;
    }
    const last = chain.get(row.path);
    const predecessors = last && last.last === row.previousHash ? last.predecessors : new Set<string>();
    predecessors.add(row.previousHash);
    chain.set(row.path, { last: row.hash, predecessors });
  }
  return (path: string, writer: string, saved: string) => {
    if (writer === saved) return true;
    const links = chain.get(path);
    return links?.last === saved && links.predecessors.has(writer);
  };
}

export async function recentEdits(
  project: ProjectService,
  recovery: RecoveryStore,
  dirty: (path: string) => boolean
) {
  const store = project.eventStore;
  const state = await project.state();
  const workId = state.manifest.activeWorkId;
  const check = () => {
    if (store !== project.eventStore || workId !== project.activeManifest.activeWorkId)
      throw Error('作品已经切换，请重新核对改稿。');
  };
  check();
  const read = await recovery.comparisonReader(project);
  const traced = editorSaves(await store.view(), workId);
  const files = new Map(
    state.files.filter((f) => f.category === 'manuscript' && !f.unreadable).map((f) => [f.path, f])
  );
  const seen = new Set<string>();
  const examples: EditExample[] = [];
  for (const run of [...state.agentTasks]
    .filter((r) => r.role === 'writer' && r.state === 'completed' && !r.retiredScope)
    .sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt))) {
    for (const [filePath, writerHash] of Object.entries(run.deliveryHashes ?? {})) {
      if (!files.has(filePath) || seen.has(filePath) || seen.size >= 12) continue;
      seen.add(filePath);
      const currentHash = files.get(filePath)!.hash;
      const originalHash = run.startHashes[filePath];
      if (!currentHash || !originalHash || dirty(filePath) || !traced(filePath, writerHash, currentHash))
        continue;
      check();
      const original =
        originalHash === 'missing' ? '' : await read(filePath, originalHash).catch(() => undefined);
      if (original === undefined) continue;
      const current = await project.readFile(filePath).catch(() => undefined);
      if (!current || current.hash !== currentHash) continue;
      const delivered =
        writerHash === currentHash
          ? current.content
          : await read(filePath, writerHash).catch(() => undefined);
      if (delivered === undefined || hashText(delivered) !== writerHash || dirty(filePath)) continue;
      const chapterKey = state.chapterKeys?.[filePath] ?? filePath;
      for (const example of editExamples(original, delivered, current.content)) {
        const id = hashText(JSON.stringify([run.id, filePath, chapterKey, writerHash, currentHash, example]));
        examples.push({ ...example, id, chapterKey, filePath, writerHash, currentHash });
      }
    }
  }
  check();
  return examples.filter((row) => !dirty(row.filePath));
}

export function ruleFromExamples(rows: EditExample[], input: EditSelection) {
  if (
    !Array.isArray(input.ids) ||
    !input.ids.length ||
    input.ids.length > 6 ||
    new Set(input.ids).size !== input.ids.length ||
    !['chapter', 'work'].includes(input.scope) ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    input.text.length > 400
  )
    throw Error('请选择一至六处依据，写下你想沿用的写法。');
  const selected = input.ids.map((id) => {
    const row = rows.find((t) => t.id === id);
    if (!row) throw Error('保存稿、交稿或依据已变，请重新查看改稿。');
    return row;
  });
  if (input.scope === 'chapter' && selected.some((r) => r.chapterKey !== selected[0].chapterKey))
    throw Error('所选片段跨章，请明确选择整部作品，或仅保留同一章的依据。');
  return {
    status: 'confirmed' as const,
    text: input.text.trim(),
    category: 'preference' as const,
    chapterKey: input.scope === 'chapter' ? selected[0].chapterKey : undefined,
    evidence: selected.map((r) =>
      [
        r.filePath + ' · ' + r.action,
        '交稿 ' + r.writerHash + ' · 位置 ' + (r.from + 1) + '\n' + r.before,
        r.after === r.before
          ? '作者选为保留示例'
          : r.after
            ? '现稿 ' + r.currentHash + ' · 位置 ' + (r.to + 1) + '\n' + r.after
            : '现稿 ' + r.currentHash + ' · 此处已删',
      ].join('\n')
    ),
  };
}
