import type { AgentTaskRecord, ObserverRunRequest, ProjectState, RecheckPin, ReviewScope, WorkbenchApi } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { reviewVersions } from '../shared/review-selection';
import type { BufferState } from './document-session';
import { ModelRequest } from './model-request';
import { sha256 } from './format';

export type PanelReading = (
  file: string,
  scope: ReviewScope,
  size: number,
  writer?: string,
  paths?: string[],
  force?: boolean,
  request?: ModelRequest,
  reuseReadingId?: string,
  recheckPins?: RecheckPin[],
  earlierReference?: string,
  comparisonQuestions?: ObserverRunRequest['comparisonQuestions']
) => Promise<AgentTaskRecord | void>;

// A decision made in the review workspace is about the chapter on the card,
// which need not be open in the editor. Do not switch the editor to read it.
export function panelReader(
  project: ProjectState,
  api: Pick<WorkbenchApi, 'readFile' | 'runObserver' | 'cancelAgent'>,
  adapter: AgentTaskRecord['adapterId'] | undefined,
  current: () => BufferState | null,
  session: () => number | undefined,
  onReuse: () => void
): PanelReading {
  return async (
    filePath,
    reviewScope,
    reviewWindow,
    sourceWriterTaskId,
    reviewPaths,
    force,
    request = new ModelRequest(api),
    reuseReadingId,
    recheckPins,
    earlierReference,
    comparisonQuestions
  ) => {
    if (!adapter) throw new Error('选定的审阅助手当前不可用，请到设置里重新检测。');
    const versions = reviewVersions(project.files, filePath, reviewScope, reviewPaths, earlierReference);
    const scope = viewScope(project);
    const epoch = session();
    const owns = () => epoch !== undefined && epoch === session();
    const verify = () => {
      request.check();
      if (!owns()) throw new Error('作品已切换，未开始审阅。');
      const live = current();
      if (!live) return;
      const expected = versions.expectedHashes[live.path] ?? versions.referenceHashes[live.path];
      if (expected === undefined) return;
      if (live.composing || live.content !== live.savedContent || live.state !== 'saved' || live.conflict)
        throw new Error('本次要读的章节还有未保存的内容。请先保存，或在编辑器里检查当前草稿。');
      if (live.diskHash !== expected) throw new Error('本次要读的章节版本有变化，请按当前稿重新检查。');
      return live.path === filePath ? live.version : undefined;
    };
    verify();
    const file = await api.readFile(filePath, scope);
    const hash = await sha256(file.content);
    const version = verify();
    if (file.path !== filePath || file.hash !== hash || hash !== versions.expectedHashes[filePath])
      throw new Error('章节内容已变化，请刷新后按当前稿重新检查。');
    const snapshot = {
      id: crypto.randomUUID(),
      filePath,
      content: file.content,
      hash,
      editorVersion: version ?? 0,
      createdAt: new Date().toISOString(),
    };
    const result = await request.run((requestId) =>
      api.runObserver({
        requestId,
        ...scope,
        adapterId: adapter,
        mode: recheckPins ? 'review' : 'manual',
        force,
        reuseReadingId,
        recheckPins,
        earlierReference,
        comparisonQuestions,
        snapshot,
        reviewScope,
        reviewWindow,
        sourceWriterTaskId,
        reviewPaths,
        ...versions,
      })
    );
    if (result.reused && owns() && !request.cancelled) onReuse();
    return result;
  };
}
