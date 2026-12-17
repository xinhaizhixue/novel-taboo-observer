import { describe, it, expect } from 'vitest';
import type { ProjectState } from '../src/shared/types';
import { passageReadings } from '../src/lib/report-window';
import { errorMessage } from '../src/lib/format';
describe('作者看到的检查范围与失败说明', () => {
  it('当前稿、旧稿和手动选段各自归位，解释和整章报告不混入局部', () => {
    const run = {
      role: 'observer',
      state: 'completed',
      finalMessage: '读到这里',
      scope: ['a'],
      startedAt: '01',
      observation: 'selection',
      snapshotHash: 'h',
    };
    const project = {
      files: [
        { path: 'a', category: 'manuscript', hash: 'h' },
        { path: 'b', category: 'manuscript', hash: 'v2' },
      ],
      agentTasks: [
        run,
        { ...run, observation: 'automatic', startedAt: '02' },
        { ...run, scope: ['b'] },
        { ...run, observation: 'explain' },
        { ...run, observation: 'manual' },
        { ...run, state: 'cancelled' },
        { ...run, role: 'writer' },
      ],
    } as unknown as ProjectState;
    expect(passageReadings(project, false).map((item) => item.startedAt)).toEqual(['02', '01']);
    expect(passageReadings(project, true)).toHaveLength(1);
    expect(passageReadings(project, true, 'a')).toEqual([]);
    expect(passageReadings(project, false, 'b')).toEqual([]);
  });
  it('只去掉内部通信包装，保留可采取行动的提示并解释存储失败', () => {
    const message = '文件已存在，请选择新的文件名。未覆盖原稿。';
    expect(
      errorMessage(new Error("Error invoking remote method 'workbench:exportSubmission': Error: " + message))
    ).toEqual(message);
    expect(
      errorMessage(
        "Error: Error invoking remote method 'workbench:writeFile': Error: ENOSPC: no space left on device, write"
      )
    ).toContain('磁盘空间不足');
    expect(errorMessage(new Error('请重新选择第一章。'))).toBe('请重新选择第一章。');
  });
});

it('只在本部历史里保留移走的局部记录，不能重挂到同名同字的章节或另一部作品', () => {
  const run = {
    role: 'observer',
    state: 'completed',
    finalMessage: '读到这里',
    scope: ['a'],
    startedAt: '01',
    observation: 'selection',
    snapshotHash: 'h',
    workId: 'book',
  };
  const retired = { ...run, removedFiles: ['a'] };
  const book = {
    manifest: { activeWorkId: 'book' },
    files: [{ path: 'a', category: 'manuscript', hash: 'h' }],
    agentTasks: [run, retired, { ...run, workId: 'other' }],
  } as ProjectState;
  expect(passageReadings(book, false)).toEqual([run]);
  expect(passageReadings(book, true)).toEqual([retired]);
});
