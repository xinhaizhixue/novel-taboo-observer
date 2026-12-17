import { changeVersions, pendingChange, sameChanges } from '../../src/shared/change-review.js';
import type { WorkbenchApi } from '../../src/shared/types.js';
import type { ProjectService } from './project.js';
import { EventChanges } from './events.js';
import { now } from './utils.js';

/** Only acknowledge what the author inspected. No author acceptance,
 * recovered model result, writer credit or change to the manuscript. */
export async function acknowledgeChange(
  project: ProjectService,
  input: Parameters<WorkbenchApi['acknowledgeChange']>[0],
  dirty: (path: string) => boolean
) {
  const state = await project.state();
  const run = state.agentTasks.find((row) => row.id === input.runId);
  if (!run || !pendingChange(run)) throw new Error('这条改动已处理，或不属于当前作品。');
  const hashes = changeVersions(state, run);
  const files = Object.keys(hashes);
  if (
    !sameChanges(hashes, input.hashes) ||
    !sameChanges(hashes, await project.hashFiles(files)) ||
    files.some(dirty) ||
    state.agentTasks.some(
      (task) =>
        ['running', 'queued'].includes(task.state) && task.writePaths?.some((file) => files.includes(file))
    )
  )
    throw new Error('核对期间稿件又有变化，请保存后重新检查。');
  const time = now();
  const changes = new EventChanges();
  changes.add('agent.task', { ...run, inspectedAt: time, inspectedVersions: hashes }, 'author');
  const task = state.tasks.find((row) => row.id === run.creativeTaskId);
  if (
    task &&
    task.latestRunId === run.id &&
    !task.authorAcceptedAt &&
    !['cancelled', 'completed'].includes(task.status)
  ) {
    changes.add(
      'task.upsert',
      {
        ...task,
        status: 'cancelled',
        updatedAt: time,
        cancellationReason: '作者已核对中断时的改动，保留当前稿并结束本轮。',
      },
      'author'
    );
  }
  await changes.commit(project.eventStore, state.manifest.activeWorkId);
}
