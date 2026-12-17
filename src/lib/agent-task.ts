import type { CreativeTask, ProjectState } from '../shared/types';
import { ASSISTANTS, resumeChapter } from '../shared/creative-actions';
import { authorInstruction } from '../shared/task-progress';
import { revisedPlan } from '../shared/attempts';
import type { AssistantPreset } from './agent-followup';

const roles = {
  writing: 'writer',
  planning: 'architect',
  canon: 'canon-keeper',
  research: 'researcher',
  revision: 'writer',
  review: 'editor',
  release: 'release-assistant',
} as const;

/** A title or related file is useful for navigation. Only named, available
 * targets can preselect editable chapters. Never silently shrink a range. */
export function prepareTaskAction(project: ProjectState, task: CreativeTask) {
  if (task.removedLinks?.length) return { action: 'relink' } as const;
  const proposed = task.assignee === 'author' ? roles[task.kind] : task.assignee;
  const role = Object.hasOwn(ASSISTANTS, proposed) ? proposed : 'navigator';
  if (role === 'release-assistant') return { action: 'submission' } as const;
  const files = new Map(project.files.filter((row) => !row.unreadable).map((row) => [row.path, row]));
  const links = (task.links ?? []).filter((file) => files.has(file));
  const chapters = links.filter((file) => files.get(file)?.category === 'manuscript');
  if (role === 'observer') return { action: 'review', path: chapters[0] } as const;
  const targets = role === 'writer' ? [...new Set(task.writePaths ?? [])] : [];
  const references = role === 'memory-curator' ? [] : [...new Set(task.readPaths ?? [])];
  if (
    task.assignee === 'author' &&
    task.kind === 'revision' &&
    !targets.length &&
    !chapters.length &&
    links.some((path) => files.get(path)?.category === 'planning')
  )
    return { action: 'plan' } as const;
  const stale =
    targets.some((file) => files.get(file)?.category !== 'manuscript' || references.includes(file)) ||
    references.some((file) => !files.has(file));
  const writes = stale || revisedPlan(task) ? [] : targets;
  const reads = revisedPlan(task) ? [] : references.filter((file) => files.has(file));
  const fallback = resumeChapter(project);
  const path =
    role === 'memory-curator'
      ? undefined
      : writes[0] ||
        (role === 'writer' ? chapters[0] : links[0]) ||
        reads[0] ||
        (fallback && files.has(fallback) ? fallback : undefined);
  const preset: Omit<AssistantPreset, 'nonce'> = {
    role,
    objective: authorInstruction(task, project),
    creativeTaskId: task.id,
    taskVersion: task.updatedAt,
    writePaths: writes,
    readPaths: reads,
    mode: role === 'writer' ? (task.kind === 'revision' ? 'revise' : 'continue') : undefined,
  };
  const notice = stale
    ? '原有范围包含缺失、不可读或用途冲突的文件。请重新核对参考和可改章节。'
    : revisedPlan(task) && role === 'writer'
    ? '已带入修改后的要求，请重新选择本轮可改章节。'
    : undefined;
  return { action: 'assistant', path, preset, notice } as const;
}
