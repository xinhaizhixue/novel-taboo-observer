import { describe, expect, it } from 'vitest';
import { prepareTaskAction } from '../src/lib/agent-task';
import { defaultRole } from '../src/shared/creative-actions';
import { authorInstruction, taskDetails, taskProgress } from '../src/shared/task-progress';
import { attemptIndex } from '../src/shared/attempts';
import { EventChanges } from '../electron/main/events';
import { recordTask } from '../electron/main/decisions';
import { followupPlan } from '../src/lib/agent-followup';
import type { AgentTaskRecord, CreativeTask, ProjectState } from '../src/shared/types';

const first = 'manuscript/第一章.md',
  second = 'manuscript/第二章.md',
  third = 'manuscript/第三章.md',
  plan = 'planning/走向.md';
const base = {
  id: 'task',
  title: '把结尾往前收',
  description: '把结尾往前收\n\n在进门前停笔。',
  kind: 'revision',
  assignee: 'writer',
  status: 'now',
  level: 'chapter',
  authorDecision: '保留两次停顿。',
  completionCriteria: ['称呼不变'],
  links: [first, second],
  readPaths: [first],
  writePaths: [second],
  updatedAt: '2026-12-14T09:00:00.000Z',
} as CreativeTask;
const failed = {
  id: 'a1',
  creativeTaskId: 'task',
  role: 'writer',
  objective: base.description,
  state: 'failed',
  scope: [second],
  startHashes: {},
  writePaths: [second],
  startedAt: '1',
} as AgentTaskRecord;
it('同稿另起委托并修订验收后，不再提示重试空手而归的那一轮，旧失败仍可读',()=>{
  const prior = { ...failed, state:'failed', mode:'continue',writerFormat:'append',workId:'book',
    startedAt:'2026-01-01T00:00:00Z',endedAt:'2026-01-01T00:02:00Z',
    changedFiles:[],startHashes:{[second]:'blank'},completionCriteria:['正文'] } as AgentTaskRecord;
  const task={...base,latestRunId:prior.id,status:'blocked' as const};
  const book=project(task);
  const retry={...prior,id:'retry',creativeTaskId:'new',state:'completed',startedAt:'2026-01-01T00:05:00Z',
    endedAt:'2026-01-01T00:08:00Z', changedFiles:[second],deliveryHashes:{[second]:'first'}} as AgentTaskRecord;
  const finish={...retry,id:'finish',parentRunId:'retry',mode:'revise',writerFormat:'edits',
    startHashes:{[second]:'first'},deliveryHashes:{[second]:'last'}} as AgentTaskRecord;
  book.agentTasks=[finish,prior,retry];
  book.tasks.push({...base,id:'new',latestRunId:'finish',status:'completed',
    authorAcceptedAt:'2026-01-01T00:10:00Z',authorAcceptedHashes:{[second]:'last'}});
  Object.assign(book.files[1],{bodyCharacters:500,hash:'last'});
  const snapshot=structuredClone(book);
  expect(taskProgress(book,task)).toMatchObject({action:'history',group:'closed',run:prior});
  const lookup=attemptIndex(book.agentTasks,book.tasks,book.files);
  expect(lookup.current(prior)).toBe(false);
  expect(lookup.current(finish)).toBe(true);
  expect(book).toEqual(snapshot);
  for (const change of [
    {objective:'另写一次'}, {workId:'other'}, {startHashes:{[second]:'other'}}, {readPaths:[third]},
    {changedFiles:[second]}, {writerFormat:'passage'}, {writePaths:[first,second]}, {role:'editor'},
    {endedAt:'2026-01-01T10:00:00Z'}, {openingSaved:{han:3,hash:'partial',promptHash:'query'}},
  ]){
    const changed=structuredClone(book);
    Object.assign(changed.agentTasks[1],change);
    expect(taskProgress(changed,changed.tasks[0]).action).toBe('retry');
  }
  const broken=structuredClone(book);
  broken.agentTasks[0].startHashes[second]='intervening';
  expect(taskProgress(broken,broken.tasks[0]).action).toBe('retry');
  book.files[1].hash='changed';
  expect(taskProgress(book,task).action).toBe('retry');
  book.files[1].hash='last';
  delete book.tasks[1].authorAcceptedAt;
  expect(taskProgress(book,task).action).toBe('retry');
});

function project(task = base): ProjectState {
  return {
    manifest: { activeWorkId: 'book' },
    files: [first, second, third, plan].map((path) => ({
      path,
      category: path === plan ? 'planning' : 'manuscript',
    })),
    continueCard: { lastFile: first },
    tasks: [task],
    agentTasks: task.latestRunId ? [failed] : [],
    comments: [],
    reviews: [],
    proposals: [],
  } as unknown as ProjectState;
}
function prepare(task: CreativeTask, book = project(task)) {
  const result = prepareTaskAction(book, task);
  if (result.action !== 'assistant') throw Error('expected assistant');
  return result;
}
describe('只从作者选中的任务进入准备界面', () => {
  it('同名任务互不借用目标、完成条件、读写权限或版本', () => {
    const other = {
      ...base,
      id: 'later',
      description: '另一个场景',
      writePaths: [third],
      readPaths: [second],
      completionCriteria: ['落笔在窗前'],
    };
    const book = project();
    book.tasks.unshift(other);
    const { preset, path } = prepare(base, book);
    expect(path).toBe(second);
    expect(preset).toMatchObject({
      creativeTaskId: base.id,
      taskVersion: base.updatedAt,
      mode: 'revise',
      readPaths: [first],
      writePaths: [second],
    });
    expect(preset.objective).toBe('把结尾往前收\n在进门前停笔。\n保留两次停顿。');
    expect(preset.objective).not.toContain(other.description);
    expect(book.tasks.find((row) => row.id === preset.creativeTaskId)?.completionCriteria).toEqual([
      '称呼不变',
    ]);
  });
  it('描述中的重复标题只出现一次，作者决定与描述都保留', () => {
    expect(taskDetails(base)).toBe('在进门前停笔。');
    expect(authorInstruction({ ...base, description: base.title })).toBe(
      base.title + '\n' + base.authorDecision
    );
    expect(authorInstruction({ ...base, description: '保留两次停顿。' })).toBe(
      base.title + '\n' + base.authorDecision
    );
  });
  it('标题带章号、范围和关联文件也不会赋予可写权限', () => {
    const step = prepare({
      ...base,
      title: '重写第1—3章',
      writePaths: undefined,
      links: [first, second, third],
    });
    expect(step.preset.writePaths).toEqual([]);
    expect(step.preset.readPaths).toEqual([first]);
    expect(step.path).toBe(first);
  });
  it('三章目标和上一章参考分别带入，预选缺一章时整组授权清空', () => {
    const task = { ...base, writePaths: [first, second, third], readPaths: [plan] };
    const book = project(task);
    expect(prepare(task, book).preset).toMatchObject({ writePaths: [first, second, third], readPaths: [plan] });
    book.files[2].unreadable = true;
    expect(prepare(task, book).preset.writePaths).toEqual([]);
    expect(prepare(task, book).notice).toContain('重新核对');
  });
  it('原目标与只读用途冲突时不可提升权限，缺失资料也需要核对', () => {
    const overlap = prepare({ ...base, readPaths: [second] });
    expect(overlap.preset).toMatchObject({ writePaths: [], readPaths: [second] });
    expect(prepare({ ...base, readPaths: ['planning/已删除.md'] }).preset.writePaths).toEqual([]);
  });
  it('修订时规划文件只供参考，要求只改大纲时回到资料', () => {
    const task = { ...base, assignee: 'author' as const, links: [plan, second] };
    expect(prepare(task).path).toBe(second);
    expect(prepareTaskAction(project(), { ...task, writePaths: [], links: [plan] }).action).toBe('plan');
  });
  it('审阅直接定位关联章，交稿走本机清点', () => {
    expect(prepareTaskAction(project(), { ...base, assignee: 'observer', links: [plan, third] })).toEqual({
      action: 'review',
      path: third,
    });
    expect(prepareTaskAction(project(), { ...base, kind: 'release', assignee: 'author' })).toEqual({
      action: 'submission',
    });
  });
  it('切换文件时仅提供对应入口，不根据停笔提示推断上一次任务', () => {
    expect(defaultRole(second)).toBe('writer');
    expect(defaultRole('research/典故.md')).toBe('researcher');
    expect(defaultRole(plan)).toBe('navigator');
    expect(defaultRole('canon/人物.md')).toBe('canon-keeper');
  });
  it('编辑失败任务后，旧运行只作历史。新要求重新选章，不会误用旧材料', () => {
    const book = project({ ...base, latestRunId: failed.id });
    const task = recordTask(new EventChanges(), book, {
      id: base.id,
      title: '改写第三章',
      description: '保留对白',
      links: [third],
      expectedUpdatedAt: base.updatedAt,
    });
    book.tasks = [task];
    expect(task).toMatchObject({ revisedAfterRunId: failed.id, writePaths: [], readPaths: [] });
    expect(attemptIndex(book.agentTasks, book.tasks).current(failed)).toBe(false);
    expect(taskProgress(book, task).action).toBe('prepare');
    expect(() => followupPlan(book, failed, true)).toThrow(/重新准备/);
    expect(prepare(task, book)).toMatchObject({
      path: third,
      preset: { creativeTaskId: base.id, taskVersion: task.updatedAt, writePaths: [], readPaths: [] },
    });
    expect(() =>
      recordTask(new EventChanges(), book, {
        id: base.id,
        expectedUpdatedAt: base.updatedAt,
        status: 'cancelled',
      })
    ).toThrow(/变化/);
    const next = recordTask(
      new EventChanges(),
      book,
      { id: base.id, writePaths: [third] },
      { ...failed, id: 'a2' }
    );
    expect(next.latestRunId).toBe('a2');
    expect(next.revisedAfterRunId).toBeUndefined();
  });
  it('只改优先级不打断重试，删掉重复标题也不算作者改了写作计划', () => {
    const book = project({ ...base, latestRunId: failed.id });
    const task = recordTask(new EventChanges(), book, {
      id: base.id,
      description: taskDetails(base),
      priority: 'high',
    });
    expect(task.revisedAfterRunId).toBeUndefined();
    expect(taskProgress(book, task).action).toBe('retry');
    expect(followupPlan(book, failed, true).preset.parentRunId).toBe(failed.id);
  });
});

it('新计划不会复用尚未执行的旧选章，作者明确指定的新范围保留', () => {
  const task = recordTask(new EventChanges(), project(), { id: base.id, title: '写第三章', links: [third] });
  expect(prepare(task).preset).toMatchObject({ writePaths: [], readPaths: [] });
  const explicit = recordTask(new EventChanges(), project(), {
    id: base.id,
    title: '写第三章',
    writePaths: [third],
  });
  expect(prepare(explicit).preset.writePaths).toEqual([third]);
});
it('早期任务没有角色，或使用陌生角色，一律从只读建议开始。提炼偏好不带书稿', () => {
  for (const assignee of [undefined, '__proto__', 'retired'] as never[]) {
    expect(prepare({ ...base, assignee }).preset).toMatchObject({ role: 'navigator', writePaths: [] });
  }
  const memory = prepare({ ...base, assignee: 'memory-curator' });
  expect(memory.path).toBeUndefined();
  expect(memory.preset).toMatchObject({ role: 'memory-curator', readPaths: [], writePaths: [] });
});
it('重设失败任务后允许作者自行完成，旧错误不再阻塞', () => {
  const book = project({ ...base, status: 'blocked', latestRunId: failed.id });
  const task = recordTask(new EventChanges(), book, { id: base.id, title: '自己处理尾声' });
  expect(task.status).toBe('next');
  book.tasks = [task];
  const done = recordTask(new EventChanges(), book, { id: base.id, status: 'completed' });
  expect(taskProgress(book, done)).toMatchObject({ group: 'closed', label: '已完成' });
});
