import { expect, it, vi } from 'vitest';
import { panelReader } from '../src/lib/panel-reading';
import { ModelRequest } from '../src/lib/model-request';
import { recheckReceipt } from '../src/lib/recheck-receipt';
import type { BufferState } from '../src/lib/document-session';
import { sha256 } from '../src/lib/format';
import { reviewPins } from '../src/shared/review-selection';
import type { AgentTaskRecord, ObserverRunRequest, ProjectState, ReviewReport } from '../src/shared/types';
import { readingFixture } from './reading-fixture';

const [one, two, three] = ['一', '二', '三'].map((n) => 'manuscript/第' + n + '章.md');
const pins = [{ id: 'note', version: 'decision', updatedAt: 'yesterday', hash: 'previous' }];

async function desk() {
  const content = '测试夹具';
  const hash = await sha256(content);
  const file = { path: one, content, hash, modifiedAt: '', size: 12 };
  const project = {
    root: 'qa',
    localCopyId: 'copy',
    manifest: { projectId: 'p', activeWorkId: 'a' },
    files: [one, two, three].map((path, i) => ({
      path,
      category: 'manuscript',
      bodyCharacters: 4,
      size: 12,
      hash: i ? String(i).repeat(64) : hash,
    })),
  } as unknown as ProjectState;
  const api = {
    readFile: vi.fn(async () => file),
    runObserver: vi.fn(
      async (_input: ObserverRunRequest) => ({ id: 'r', role: 'observer', state: 'running' } as AgentTaskRecord)
    ),
    cancelAgent: vi.fn(),
  };
  const state = {
    epoch: 1 as number | undefined,
    active: { path: three, content: 'editing', savedContent: '', state: 'dirty' } as BufferState | null,
  };
  const reused = vi.fn();
  const read = panelReader(
    project,
    api,
    'codex',
    () => state.active,
    () => state.epoch,
    reused
  );
  const request = new ModelRequest(api);
  const recheck = () => read(one, 'chapter', 1, undefined, undefined, undefined, request, undefined, pins);
  return { file, project, api, state, read, request, recheck, reused };
}
it('编辑器停在第三章，复查第一章只锁定第一章、邻章和所选意见，第三章的编辑不被触及', async () => {
  const d = await desk();
  await d.recheck();
  const input = d.api.runObserver.mock.calls[0][0];
  expect(input).toMatchObject({
    mode: 'review',
    projectRoot: 'qa',
    localCopyId: 'copy',
    projectId: 'p',
    workId: 'a',
    snapshot: { filePath: one, content: d.file.content, hash: d.file.hash, editorVersion: 0 },
    reviewScope: 'chapter',
    recheckPins: pins,
  });
  expect(reviewPins(input)).toEqual({
    expectedHashes: { [one]: d.file.hash },
    referenceHashes: { [two]: '1'.repeat(64) },
  });
  expect(d.state.active?.content).toBe('editing');
  expect(d.api.readFile).toHaveBeenCalledTimes(1);
  for (const changed of [
    { reviewScope: 'sequence' },
    { reviewPaths: [one] },
    { sourceWriterTaskId: 'w' },
    { force: true },
    { commentId: 'other' },
    { recheckPins: [] },
    { recheckPins: undefined },
    { mode: 'explain' },
    { mode: 'selection' },
  ]) {
    expect(() => reviewPins({ ...input, ...changed } as ObserverRunRequest)).toThrow('审改');
  }
});
it('对照复查限制为一处，不能夹带其他意见、写作记录或连读决定', async () => {
  const d=await desk();
  const main=d.project.files[2];
  const ref=d.project.files[0];
  const request = {
    reviewScope:'chapter', earlierReference:ref.path, recheckPins:pins, mode:'review',
    snapshot:{filePath:main.path,hash:main.hash}, expectedHashes:{[main.path]:main.hash},
    referenceHashes:{[ref.path]:ref.hash},
  } as ObserverRunRequest;
  expect(reviewPins(request)).toMatchObject({referenceHashes:request.referenceHashes});
  for(const patch of [{recheckPins:[...pins,...pins]},{batchId:'other'},{commentId:'other'},
    {force:true},{sourceWriterTaskId:'writer'},{reuseReadingId:'before'},{reviewPaths:[main.path]}])
    expect(()=>reviewPins({...request,...patch})).toThrow('对照章');
});
it('指定前文也校验编辑中的缓冲，仍只把主章交给独立首读', async () => {
  const d = await desk();
  const main = d.project.files[2];
  const earlier = d.project.files[0];
  const choice = { reportId:'verified', pins:[{ id:'note', hash:d.file.hash, version:'v', updatedAt:'1' }] };
  const open = () => d.read(three, 'chapter', 1, undefined, [three], undefined, undefined, undefined,
    undefined, one, choice);
  d.state.active!.path = one;
  await expect(open()).rejects.toThrow('未保存');
  expect(d.api.runObserver).not.toHaveBeenCalled();
  d.state.active = null;
  Object.assign(d.file, { path: three });
  main.hash = d.file.hash;
  await open();
  const request = d.api.runObserver.mock.calls[0][0];
  expect(request.earlierReference).toBe(one);
  expect(request.comparisonQuestions).toEqual(choice);
  expect(request.mode).toBe('manual');
  expect(request.recheckPins).toBeUndefined();
  expect(reviewPins(request)).toEqual({
    expectedHashes: { [three]: d.file.hash },
    referenceHashes: { [one]: earlier.hash, [two]: d.project.files[1].hash },
  });
});
it('普通精读仍按手动发起，只有在同一次打开内才能提示已沿用', async () => {
  const d = await desk();
  d.api.runObserver.mockResolvedValueOnce({ id: 'old', reused: true } as AgentTaskRecord);
  await d.read(one, 'chapter', 1);
  const input = d.api.runObserver.mock.calls[0][0];
  expect(input.mode).toBe('manual');
  expect(input.recheckPins).toBeUndefined();
  expect(reviewPins(input).expectedHashes).toEqual({ [one]: d.file.hash });
  expect(d.reused).toHaveBeenCalledTimes(1);
  d.api.runObserver.mockImplementationOnce(async () => {
    d.state.epoch = 2;
    return { id: 'old', reused: true } as AgentTaskRecord;
  });
  await d.recheck();
  expect(d.reused).toHaveBeenCalledTimes(1);
});
it.each(['切书', '切走再切回', '邻章未存', '输入法选字', '稿件更新', '换错文件', '旧索引', '停止'] as const)(
  '读取途中%s时模型未收到复查请求',
  async (change) => {
    const d = await desk();
    const pending = d.recheck();
    if (change === '切书') d.state.epoch = undefined;
    if (change === '切走再切回') d.state.epoch = 3;
    if (change === '邻章未存') d.state.active!.path = two;
    if (change === '输入法选字')
      d.state.active = {
        path: one,
        state: 'saved',
        content: '',
        savedContent: '',
        diskHash: d.file.hash,
        composing: true,
      } as BufferState;
    if (change === '稿件更新') d.file.content += '!';
    if (change === '换错文件') d.file.path = two;
    if (change === '旧索引')
      d.state.active = {
        path: one,
        state: 'saved',
        content: '',
        savedContent: '',
        diskHash: 'old',
      } as BufferState;
    if (change === '停止') await d.request.cancel();
    await expect(pending).rejects.toThrow(/未保存|变化|切换|已停止/);
    expect(d.api.runObserver).not.toHaveBeenCalled();
    expect(d.api.cancelAgent).not.toHaveBeenCalled();
  }
);
it('当前稿与同一意见必须同时匹配，另一轮的“已解决”不能代替复查', () => {
  const check = {
    filePath: one,
    commentId: pins[0].id,
    version: pins[0].version,
    result: 'resolved' as const,
    quote: '证据',
    reason: '理由',
  };
  const report = { ...readingFixture([one]), rechecks: [check] };
  const run = { id: report.taskId, state: 'completed' } as AgentTaskRecord;
  const request = { path: one, taskId: report.taskId, pins };
  const receipt = (item: ReviewReport, coverage = 'current', latest = item) =>
    recheckReceipt(request, [item], [run], latest, () => coverage);
  expect(receipt(report).text).toContain('1 条已解决');
  for (const other of [
    { ...report, taskId: 'other' },
    { ...report, primaryFile: two },
    { ...report, stale: true },
    { ...report, rechecks: [{ ...check, version: 'old' }] },
    { ...report, rechecks: [] },
    { ...report, rechecks: [check, check] },
    { ...report, rechecks: [{ ...check, result: 'unresolved' as const }] },
  ]) {
    const notice = receipt(other);
    expect(notice.warn).toBe(true);
    expect(notice.text).not.toContain('已解决');
  }
  expect(receipt(report, 'missing').warn).toBe(true);
  expect(receipt(report, 'changed').warn).toBe(true);
  expect(receipt(report, 'current', { ...report, id: 'newer' }).text).toContain('不是当前');
  for (const state of ['cancelled', 'failed'] as const)
    expect(recheckReceipt(request, [report], [{ ...run, state }], report, () => 'current').warn).toBe(true);
});
