import { EventChanges } from '../electron/main/events.js';
import { editAuthorTask } from '../electron/main/decisions.js';
import { prepareFactCheck, placement, storyOrder } from '../src/shared/story-range.js';
import { checkedRechecks, pinRecheck, reviewTargets } from '../src/shared/recheck';
import { checkIntent } from '../electron/main/agents/intent';
import { prepareTaskAction } from '../src/lib/agent-task';
import { reviewRecords } from '../src/lib/report-window';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectTrashStore } from '../electron/main/trash.js';
import { storyNotes } from '../src/shared/story.js';
import { deliveryState } from '../src/shared/delivery-state.js';
import { goalsAt } from '../src/shared/creative-goals.js';
import { ProjectService } from '../electron/main/project.js';
import { locationGroup } from '../src/shared/work-scope.js';
import { moveDocument } from '../electron/main/relocation.js';
import { makeAnchor } from '../electron/main/observer.js';
import { hashText, now } from '../electron/main/utils.js';
import type { AgentTaskRecord, ReviewReport } from '../src/shared/types.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));
const file = 'manuscript/第一章.md',
  renamed = 'manuscript/上卷/一.md',
  last = 'manuscript/乙/开端.md';
async function create(kind: 'series' | 'novel' = 'novel') {
  const root = await mkdtemp(path.join(tmpdir(), 'xuzhou-move-'));
  roots.push(root);
  const service = new ProjectService('relocate');
  const state = await service.create({ root, kind, title: '移动回归' });
  return { root, service, state };
}

describe('章节更名后复原当前归属和当时授权', () => {
  it('跨两次改名、复用最初的文件名后，原句、审阅、任务和资料随原件移动，不可再沿用先前授权', async () => {
    const { service, root, state } = await create();
    const quote = '定位测试',
      text = quote + '\n' + file;
    const { hash } = await service.writeFile(file, text);
    const task = {
      ...state.tasks[0],
      links: [file],
      writePaths: [file],
      latestRunId: 'w',
      authorAcceptedHashes: { [file]: hash },
    };
    const run: AgentTaskRecord = {
      id: 'w',
      workId: state.manifest.activeWorkId,
      role: 'writer',
      state: 'completed',
      adapterId: 'codex',
      objective: file,
      creativeTaskId: task.id,
      scope: [file],
      writePaths: [file],
      completionCriteria: [],
      startedAt: now(),
      changedFiles: [file],
      startHashes: { [file]: hashText('v0') },
      deliveryHashes: { [file]: hash },
      notes: [{ path: file, quote, observation: '移动测试' }],
    };
    const anchor = makeAnchor(file, text, 'x', hash, { quote, start: 0, end: quote.length })!;
    const evidence = [{ filePath: file, quote }];
    const report: ReviewReport = {
      id: 'r',
      taskId: 'o',
      protocolVersion: 4,
      sourceWriterTaskId: 'w',
      scope: 'chapter',
      status: 'findings',
      primaryFile: file,
      createdAt: now(),
      summary: file,
      sources: [{ filePath: file, hash }],
      omittedPaths: [],
      gaps: [],
      commentIds: ['c'],
      assessments: [],
      unanchored: [],
      coldReading: { readings: [{ ...evidence[0], understanding: '一致', frictions: [] }] },
      chapterReadings: [{ filePath: file, change: file, evidence }],
    };
    await service.eventStore.appendBatch([
      { type: 'agent.task', payload: run },
      { type: 'task.upsert', payload: task },
      {
        type: 'fact.upsert',
        payload: {
          id: 'f',
          subject: file,
          category: 'knowledge',
          statement: file,
          status: 'text-explicit',
          evidence,
          updatedAt: now(),
        },
      },
      { type: 'review.report', payload: report },
      { type: 'review.report', payload: { ...report, id: 'multi', taskId: 'multi', scope: 'sequence' } },
      {
        type: 'comment.created',
        payload: {
          id: 'c',
          taskId: 'o',
          anchor,
          summary: file,
          status: 'open',
          messages: [],
          issueType: '位置',
          reviewCount: 0,
        },
      },
      { type: 'project.position', payload: { filePath: file } },
    ]);
    await service.moveFile(file, renamed, hash);
    await service.writeFile(file, '新建测试文件', undefined, true);
    await service.eventStore.append('fact.upsert', {
      id: 'other',
      category: 'character',
      subject: '测试',
      statement: file,
      status: 'text-explicit',
      updatedAt: now(),
      evidence: [{ filePath: file, quote: '新建' }],
    });
    await service.moveFile(renamed, last, hash);
    const reopened = new ProjectService('reopened');
    const data = await reopened.open(root);
    expect(data.continueCard.lastFile).toBe(last);
    expect(data.agentTasks[0]).toMatchObject({
      retiredScope: { scope: [file], writePaths: [file] },
      writePaths: [],
      scope: [last],
      objective: file,
      changedFiles: [last],
      notes: [{ path: last }],
      startHashes: { [last]: hashText('v0') },
      deliveryHashes: { [last]: hash },
    });
    expect(data.agentTasks[0].deliveryHashes?.[file]).toBeUndefined();
    expect(data.tasks[0]).toMatchObject({ links: [last], authorAcceptedHashes: { [last]: hash } });
    expect(data.facts).toMatchObject([
      { statement: file, evidence: [{ filePath: last }] },
      { evidence: [{ filePath: file }] },
    ]);
    expect(data.facts.every((f) => !f.needsCheck)).toBe(true);
    expect(data.comments[0]).toMatchObject({
      version: 'current',
      summary: file,
      anchor: { filePath: last, quote },
    });
    expect(data.reviews).toMatchObject([
      {
        primaryFile: last,
        summary: file,
        stale: false,
        coldReading: { readings: [{ filePath: last }] },
        chapterReadings: [{ change: file, evidence: [{ filePath: last }] }],
      },
      { stale: true, orderChanged: true },
    ]);
    expect((await reopened.eventStore.view()).find((e) => e.type === 'agent.task')?.payload).toMatchObject({
      scope: [file],
      writePaths: [file],
    });
    expect((await reopened.readFile(file)).content).toBe('新建测试文件');
  });

  it('版本不符、越类移动、同名覆盖、记录失败均保留原件和所有字节', async () => {
    const { root, service, state } = await create();
    const { content, hash } = await service.readFile(file);
    await expect(service.moveFile(file, renamed, hashText('另一稿'))).rejects.toThrow('改变');
    await expect(service.moveFile(file, 'canon/稿子.md', hash)).rejects.toThrow('同一类');
    await service.writeFile('manuscript/占用.md', '已有', undefined, true);
    await expect(service.moveFile(file, 'manuscript/占用.md', hash)).rejects.toThrow('存在');
    const error = vi.fn(async () => {
      throw Error('模拟记录不可写');
    });
    await expect(moveDocument(root, state.manifest, file, renamed, hash, error)).rejects.toThrow(
      '模拟记录不可写'
    );
    expect(error).toHaveBeenCalledOnce();
    expect(await readFile(path.join(root, file), 'utf8')).toBe(content);
    expect(await readdir(path.join(root, 'manuscript', '上卷'))).toEqual([]);
    expect((await readdir(path.join(root, 'manuscript'))).some((p) => p.endsWith('.tmp'))).toBe(false);
  });
  it('系列资料共享范围不随重命名改变', async () => {
    const { service, state } = await create('series');
    expect(locationGroup(state.manifest, 'canon/人物.md')).toBe('canon');
    expect(locationGroup(state.manifest, 'canon/work-1/人物.md')).toBe('canon/work-1');
    await service.writeFile('canon/work-1/人物.md', '隔离', undefined, true);
    await expect(service.moveFile('canon/work-1/人物.md', 'canon/公开.md')).rejects.toThrow('共享');
    await expect(service.moveFile('manuscript/work-1/第一章.md', 'manuscript/work-2/同名.md')).rejects.toThrow(
      '共享'
    );
  });
});

it('同名字节相同的新稿不接手验收、章目标和助手的线索；从回收站恢复的是原稿才能取回', async () => {
  const { service, state } = await create();
  const base = await mkdtemp(path.join(tmpdir(), 'xuzhou-archive-'));
  roots.push(base);
  const trash = new ProjectTrashStore(base, service);
  const quote = '校对范围。';
  const { hash } = await service.writeFile(file, quote);
  const at = now(),
    goal = {
      id: 'goal',
      level: 'chapter',
      filePath: file,
      title: '只限原稿',
      description: '',
      authority: 'author-pinned',
      status: 'active',
      updatedAt: at,
    };
  await service.eventStore.appendBatch([
    { type: 'goal.upsert', payload: goal, source: 'author' },
    {
      type: 'task.upsert',
      payload: {
        ...state.tasks[0],
        status: 'completed',
        authorAcceptedHashes: { [file]: hash },
        authorAcceptedAt: at,
        latestRunId: 'old',
        links: [file],
        writePaths: [file],
      },
      source: 'author',
    },
    {
      type: 'agent.task',
      payload: {
        id: 'old',
        workId: state.manifest.activeWorkId,
        creativeTaskId: state.tasks[0].id,
        role: 'writer',
        state: 'completed',
        adapterId: 'codex',
        objective: '原稿',
        scope: [file],
        writePaths: [file],
        changedFiles: [file],
        startHashes: {},
        deliveryHashes: { [file]: hash },
        notes: [{ path: file, quote, observation: '仅原稿' }],
        completionCriteria: [],
        startedAt: at,
        endedAt: at,
      },
      source: 'agent',
    },
  ]);
  const check = async (target: string, original: boolean) => {
    const book = await service.state();
    expect(deliveryState(book, book.agentTasks[0]).accepted).toBe(original);
    expect(goalsAt(book.goals, target).chapter?.title).toBe(original ? '只限原稿' : undefined);
    expect(storyNotes(book).some((item) => item.current && item.path === target)).toBe(original);
  };
  await check(file, true);
  const { entry } = await trash.trash('chapter', file, '第一章');
  await service.writeFile(file, quote, undefined, true);
  await check(file, false);
  await service.moveFile(file, renamed);
  await check(renamed, false);
  await trash.restore(entry.id);
  await check(file, true);
  await service.moveFile(file, last);
  await check(last, true);
});

it.each([true, false])(
  '同名重建不会借用回收站里的意见、取舍、修改范围或阅读位置，文字完全相同=%s',
  async (same) => {
    const { root, service, state } = await create();
    const data = await mkdtemp(path.join(tmpdir(), 'xuzhou-removed-opinions-'));
    roots.push(data);
    const text = '原句仍在。',
      at = now();
    const { hash } = await service.writeFile(file, text);
    const task = {
      ...state.tasks[0],
      id: 'author-plan',
      title: '改一处',
      source: 'author',
      kind: 'writing',
      assignee: 'writer',
      status: 'next',
      links: [file],
      writePaths: [file],
    };
    const comment = {
      id: 'selected',
      status: 'accepted',
      issueType: '测试',
      severity: 'warning',
      summary: '早前的问题',
      evidence: text,
      suggestedAction: '核对',
      anchor: makeAnchor(file, text, 'first', hash, { quote: text, start: 0, end: text.length })!,
      reviewCount: 0,
      createdAt: at,
      updatedAt: at,
      messages: [{ id: 'decision', source: 'author', body: '保留旧稿的细节。', createdAt: at }],
    };
    const report = {
      id: 'old',
      taskId: 'reader',
      protocolVersion: 4,
      scope: 'chapter',
      status: 'findings',
      primaryFile: file,
      createdAt: at,
      summary: '旧的读法',
      sources: [{ filePath: file, hash }],
      omittedPaths: [],
      gaps: [],
      commentIds: [comment.id],
      assessments: [],
      unanchored: [],
    };
    const local = {
      id: 'passage',
      role: 'observer',
      state: 'completed',
      adapterId: 'codex',
      startedAt: at,
      scope: [file],
      primaryFile: file,
      objective: '读这一处',
      completionCriteria: [],
      changedFiles: [],
      startHashes: {},
      snapshotHash: hash,
      observation: 'selection',
      finalMessage: '旧读法',
    };
    await service.eventStore.appendBatch([
      { type: 'task.upsert', payload: task },
      { type: 'comment.created', payload: comment },
      { type: 'review.report', payload: report },
      { type: 'agent.task', payload: local },
    ]);
    const before = (await service.state()).comments[0];
    const trash = new ProjectTrashStore(data, service);
    const moved = await trash.trash('chapter', file, '第一章');
    await service.writeFile(file, same ? text : '完全不同。', undefined, true);
    const current = await service.state();
    expect(current.comments).toEqual([]);
    expect(current.archivedComments?.[0]).toMatchObject({
      id: 'selected',
      status: 'stale',
      version: 'historical',
    });
    expect(current.continueCard.importantComments).toEqual([]);
    expect(() =>
      checkedRechecks(
        { mode: 'review', snapshot: { filePath: file }, recheckPins: [pinRecheck(before)] } as never,
        current
      )
    ).toThrow('本次没有发起');
    expect(reviewTargets(current.comments, [{ filePath: file, hash }] as never, [comment.id])).toEqual([]);
    expect(current.reviews[0]).toMatchObject({ stale: true, sourceRemoved: true, removedSources: [file] });
    expect(reviewRecords(current.reviews, new Set(), true, file, current).entries).toHaveLength(0);
    expect(reviewRecords(current.reviews, new Set(), true, undefined, current).entries).toHaveLength(2);
    const detached = current.tasks.find((t) => t.id === task.id)!;
    expect(detached).toMatchObject({ links: [], writePaths: [], readPaths: [], removedLinks: [file] });
    expect(prepareTaskAction(current, detached)).toMatchObject({ action: 'relink' });
    expect(() => checkIntent(current, { creativeTaskId: task.id, role: 'writer' } as never, [file])).toThrow(
      /移走|关联/
    );
    expect((await trash.analyze('chapter', file)).linkedComments).toBe(0);
    await service.eventStore.append('comment.created', {
      ...comment,
      id: 'replacement',
      status: 'open',
      messages: [],
      anchor: { ...comment.anchor, snapshotHash: hashText(same ? text : '完全不同。') },
    });
    await service.moveFile(file, renamed);
    const reopened = new ProjectService('recovered');
    const interim = await reopened.open(root);
    expect(interim.archivedComments?.map((item) => item.id)).toEqual(['selected']);
    expect(interim.comments.map((c) => [c.id, c.anchor.filePath])).toEqual([['replacement', renamed]]);
    const restored = await new ProjectTrashStore(data, reopened).restore(moved.entry.id);
    expect(restored.archivedComments ?? []).toHaveLength(0);
    expect(restored.comments.find((c) => c.id === 'selected')).toMatchObject({
      anchor: { filePath: file },
      status: 'accepted',
    });
    expect(restored.comments.find((c) => c.id === 'replacement')?.anchor.filePath).toBe(renamed);
    const plan = restored.tasks.find((t) => t.id === task.id)!;
    expect(plan).toMatchObject({ links: [file], writePaths: [file], status: 'next' });
    expect(plan.removedLinks).toBeUndefined();
    expect(restored.reviews[0].sourceRemoved).toBeUndefined();
    expect(restored.reviews[0].removedSources).toBeUndefined();
  }
);

it('只移走参考章，任务也须重新授权。引用过的资料不能因碰巧同名同文而自动重认', async () => {
  const { service, state } = await create();
  const data = await mkdtemp(path.join(tmpdir(), 'xuzhou-detached-reference-'));
  roots.push(data);
  const second = 'manuscript/第二章.md',
    copy = 'manuscript/复用.md',
    quote = '出处';
  const { hash } = await service.writeFile(file, quote);
  await service.writeFile(second, '参考资料', undefined, true);
  const original = {
    ...state.tasks[0],
    source: 'author',
    assignee: 'writer',
    kind: 'revision',
    title: '核对出处',
    status: 'next',
    links: [file, second],
    readPaths: [file],
    writePaths: [second],
  };
  const fact = {
    id: 'setup',
    category: 'knowledge',
    subject: '姓名',
    statement: quote,
    status: 'author-confirmed',
    evidence: [{ filePath: file, quote, start: 0, end: quote.length, hash }],
    updatedAt: now(),
  };
  await service.eventStore.appendBatch([
    {
      type: 'agent.task',
      payload: {
        id: 'w2',
        state: 'completed',
        role: 'writer',
        scope: [second, file],
        materialSummary: [{ title: '出处', source: file }],
        readPaths: [file],
        writePaths: [second],
        changedFiles: [second],
        startedAt: now(),
      },
    },
    { type: 'task.upsert', payload: { ...original, id: 'keep' } },
    { type: 'task.upsert', payload: { ...original, id: 'edit' } },
    { type: 'fact.upsert', payload: fact },
  ]);
  const trash = new ProjectTrashStore(data, service);
  const removed = await trash.trash('chapter', file, '第一章');
  await service.writeFile(file, quote, undefined, true);
  const book = await service.state(),
    old = book.tasks.find((row) => row.id === 'edit')!,
    before = book.facts.find((row) => row.id === 'setup')!;
  expect(old).toMatchObject({
    status: 'blocked',
    links: [second],
    readPaths: [],
    writePaths: [],
    removedLinks: [file],
  });
  expect(before).toMatchObject({
    status: 'conflict',
    needsCheck: true,
    evidence: [{ filePath: file, quote, sourceRemoved: true }],
  });
  expect(prepareFactCheck(before, second, book.files).readPaths).toEqual([]);
  expect(placement(before.evidence, storyOrder(book.files).positions, second)).toBe('unplaced');
  expect(await trash.analyze('chapter', file)).toMatchObject({
    linkedFacts: 0,
    linkedComments: 0,
    linkedTasks: 0,
    linkedAgents: 0,
  });
  const writer = book.agentTasks.find((row) => row.id === 'w2')!;
  expect(writer).toMatchObject({ changedFiles: [second], retiredScope: { removedInputs: [file] } });
  expect(writer.removedFiles).toBeUndefined();
  const assign = new EventChanges();
  const updated = editAuthorTask(assign, book, {
    id: old.id,
    expectedUpdatedAt: old.updatedAt,
    links: [file],
    status: 'next',
  });
  expect(updated.removedLinks).toBeUndefined();
  expect(updated).toMatchObject({ links: [file], readPaths: [], writePaths: [] });
  await assign.commit(service.eventStore);
  await service.moveFile(file, copy);
  const restored = await trash.restore(removed.entry.id);
  expect(restored.tasks.find((row) => row.id === 'keep')).toMatchObject({
    status: 'next',
    links: [file, second],
    readPaths: [file],
    writePaths: [second],
  });
  expect(restored.tasks.find((row) => row.id === 'edit')).toMatchObject({
    status: 'next',
    links: [copy],
    readPaths: [],
    writePaths: [],
  });
  const after = restored.facts.find((row) => row.id === 'setup')!;
  expect(after).toMatchObject({ status: 'author-confirmed', evidence: [{ filePath: file, quote }] });
  expect(after.evidence[0].sourceRemoved).toBeUndefined();
  expect(after.needsCheck).toBeFalsy();
});
