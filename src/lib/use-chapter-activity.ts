import { matchesSpot } from './passage-inquiry';
import { useMemo } from 'react';
import type { ProjectState } from '../shared/types';
import { editingTask } from '../shared/creative-actions';
import { sortAgentTasksForDisplay } from './agent-progress';
import type { BufferState } from './document-session';

/** Derive from immutable project slices. A local keystroke changes neither the catalogue nor run ownership. */
export function useChapterActivity(project: ProjectState | null, buffer: BufferState | null) {
  const files = project?.files,
    tasks = project?.agentTasks;
  const path = buffer?.path,
    diskHash = buffer?.diskHash,
    workId = buffer?.workId;
  const activeBufferFile = useMemo(
    () => (path ? files?.find((file) => file.path === path) : undefined),
    [files, path]
  );
  const orderedRuns = useMemo(() => sortAgentTasksForDisplay(tasks ?? []), [tasks]);
  const hasRunningProjectAgent = useMemo(
    () => Boolean(tasks?.some((task) => task.state === 'running' || task.state === 'queued')),
    [tasks]
  );
  const assistantBusy = useMemo(
    () =>
      Boolean(
        tasks?.some((task) => task.role !== 'observer' && (task.state === 'running' || task.state === 'queued'))
      ),
    [tasks]
  );
  const writerOwnsCurrentBuffer = useMemo(
    () => Boolean(path && tasks && editingTask(tasks, path)),
    [tasks, path]
  );
  // Among completed runs the display order is descending completion time.
  const lastDelivery = useMemo(
    () =>
      path
        ? orderedRuns.find(
            (task) =>
              (task.role === 'writer' || task.role === 'researcher') &&
              task.state === 'completed' &&
              task.changedFiles.includes(path)
          )
        : undefined,
    [orderedRuns, path]
  );
  const lastChange = useMemo(
    () =>
      path
        ? orderedRuns.find(
            (task) =>
              task.role === 'writer' &&
              task.state === 'completed' &&
              task.changedFiles.includes(path) &&
              task.deliveryHashes?.[path]
          )
        : undefined,
    [orderedRuns, path]
  );
  const spot = useMemo(
    () =>
      path && diskHash && workId
        ? orderedRuns.find((row) => matchesSpot(row, { path, workId }, diskHash))
        : undefined,
    [orderedRuns, path, workId, diskHash]
  );
  const recentSpot = buffer && !buffer.conflict && buffer.savedContent === buffer.content ? spot : undefined;
  return {
    activeBufferFile,
    orderedRuns,
    hasRunningProjectAgent,
    assistantBusy,
    writerOwnsCurrentBuffer,
    lastDelivery,
    lastChange,
    recentSpot,
  };
}
