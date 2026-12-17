import type { AgentRunRequest } from '../../../src/shared/types.js';
import { bindingMaterial } from '../../../src/shared/review-state.js';
import type { ProjectService } from '../project.js';
import { taskReferencesFile } from '../materials.js';
import { hashText } from '../utils.js';

/** The author can continue organising notes. Only files relied on as explicit
 * references or binding directions pin delivery, separate from writable targets. */
export function writingBasis(
  project: ProjectService,
  input: AgentRunRequest,
  draftFor: (path: string) => string | undefined
) {
  const needed = new Map<string, string>();
  const reads = new Set(input.readPaths);
  const writes = new Set(input.writePaths);
  // Advisory text may rely on a different chapter even when that chapter
  // was not sent again. Pin the cited version, not the whole book.
  for (const [path, hash] of Object.entries(input.contextPack?.readingBasis ?? {})) {
    if (!writes.has(path)) needed.set(path, hash);
  }
  for (const row of input.contextPack?.items ?? []) {
    if (
      !row.included ||
      !row.hash ||
      writes.has(row.source) ||
      !/^(?:canon|manuscript|planning|research|decisions)\//u.test(row.source)
    )
      continue;
    if (
      row.manual ||
      reads.has(row.source) ||
      (input.role === 'writer' && row.kind === 'manuscript' && !!row.retrieval) ||
      bindingMaterial(row.source) ||
      taskReferencesFile(input.objective, row.source)
    ) {
      needed.set(row.source, row.hash);
    }
  }
  if (!needed.size && !input.historyGrant?.length) return;
  function relyOn(rows: { source: string; hash: string }[]) {
    for (const row of rows) needed.set(row.source, row.hash);
  }
  function check(disk?: Record<string, string>) {
    for (const [file, hash] of needed) {
      const draft = draftFor(file);
      const name = file.split('/').pop();
      if (draft !== undefined && hashText(draft) !== hash)
        throw new Error('参考文件「' + name + '」还有未保存的修改。请先保存，再按新内容准备写作。');
      if (disk && disk[file] !== hash)
        throw new Error('本轮参考文件「' + name + '」已变化。已停止按旧依据交付，请查看当前版本再试。');
    }
  }
  return { check, relyOn, verify: async () => check(await project.hashFiles([...needed.keys()])) };
}
