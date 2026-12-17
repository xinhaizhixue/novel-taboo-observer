import type { ContextPack, ContextRequest, NovelEvent } from '../../../src/shared/types.js';
import { workProfile } from '../../../src/shared/work-scope.js';
import { ContextAssembler, type ReadingScope } from '../context.js';
import type { ProjectService } from '../project.js';
import { hashText } from '../utils.js';

export type CheckAuthorMaterials = () => Promise<void>;

function decisions(rows: readonly NovelEvent[], workId?: string) {
  return rows.filter(
    (event) =>
      (!event.workId || event.workId === workId) &&
      /^(?:(?:comment|fact|goal)\.|file\.(?:moved|trashed|restored)$)/u.test(event.type)
  );
}

// An unrelated chapter, operational messages or starting the task itself can change
// the activity feed. The author's instructions and the facts on the wire are binding.
function fingerprint(pack: ContextPack) {
  const rows = pack.items
    // Newly established directions can arrive after a previously empty preview.
    // An explicit exclusion still wins. Never add material to the old request.
    .filter((row) => row.included || (row.kind === 'workbench-state' && !row.manual))
    .flatMap((row) => {
      if (row.kind === 'workbench-state') {
        const state = JSON.parse(row.content);
        const facts = row.included ? state.relevantFacts : undefined;
        if (!state.currentGoal && !state.scopedGoals?.length && !facts?.length) return [];
        return [JSON.stringify([state.currentGoal, state.broaderGoals, state.scopedGoals, facts])];
      }
      if (row.kind === 'author-feedback' || row.kind === 'author-profile') return [row.content];
      return [];
    });
  return hashText(JSON.stringify([pack.sourceKeys, rows]));
}

/** Only the trusted main process retains this closure. Snapshots are immutable,
 * so an unchanged catalog doesn't require another book-wide retrieval. */
export async function prepareAuthorMaterials(
  project: ProjectService,
  request: ContextRequest,
  preferences?: ContextPack,
  reading?: ReadingScope
) {
  const assembler = new ContextAssembler(project, reading);
  const catalog = project.eventStore;
  const workId = project.activeManifest.activeWorkId;
  let previous = await catalog.view();
  let profile = workProfile(project.activeManifest)?.snapshot;
  const pack = await assembler.build(request, preferences);
  const expected = fingerprint(pack);
  const checkMaterials: CheckAuthorMaterials = async () => {
    if (project.eventStore !== catalog || workId !== project.activeManifest.activeWorkId)
      throw new Error('作品已切换，请重新准备材料。');
    const next = await catalog.view();
    const nextProfile = workProfile(project.activeManifest)?.snapshot;
    if (previous === next && profile === nextProfile) return;
    const before = decisions(previous, workId);
    const after = decisions(next, workId);
    if (
      profile !== nextProfile ||
      before.length !== after.length ||
      after.some((event, index) => event !== before[index])
    ) {
      const updated = await assembler.build(request, preferences);
      if (expected !== fingerprint(updated))
        throw new Error('本轮引用的设定、目标或作者取舍已有变化，未采用旧依据下的结果，请按当前记录重新准备。');
    }
    previous = next;
    profile = nextProfile;
  };
  return { pack, checkMaterials };
}
