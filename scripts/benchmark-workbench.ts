/**
 * Temporary synthetic fixture only. No prose generation, user data or model calls.
 * Run with node --import tsx scripts/benchmark-workbench.ts [chapters] [comments] [past tasks] [story records].
 */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectUpdates, applyProjectUpdate } from '../src/shared/project-sync.js';
import { performance } from 'node:perf_hooks';
import { ContextAssembler } from '../electron/main/context.js';
import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';
import { taskProgress } from '../src/shared/task-progress.js';
import { deliveryIndex } from '../src/shared/delivery-state.js';
import { planReview } from '../src/shared/review-plan.js';
import { DATA_VERSION } from '../src/shared/constants.js';

const count = Math.max(12, Math.min(2000, Number(process.argv[2]) || 340));
const comments = Math.max(0, Math.min(50000, Number(process.argv[3] ?? 3000)));
const tasks = Math.max(0, Math.min(20000, Number(process.argv[4]) || 0));
const facts = Math.floor(Math.max(0, Math.min(50000, Number(process.argv[5]) || 0)));
const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-benchmark-'));
const stamp = '2026-01-03T00:00:00.000Z';
function ms(start: number) {
  return Math.round((performance.now() - start) * 10) / 10;
}
const fixtures = Array.from({ length: count }, (_, i) => ({
  path: '第' + (i + 1) + '章.md',
  content:
    '# 第' +
    (i + 1) +
    '章\n\n' +
    (i === 4 ? '天青编号底稿。' : '') +
    '数据样本连续性测试。'.repeat(300) +
    '条目' +
    i,
}));
try {
  const setup = new ProjectService('temporary');
  await setup.create({ root, title: '负载夹具', kind: 'novel' }, fixtures);
  const directory = path.join(root, '.novel', 'events', '2026-01');
  await mkdir(directory, { recursive: true });
  const hashes = fixtures.map((row) => hashText(row.content));
  const rows = Array.from({ length: comments }, (_, i) => {
    const j = i % count;
    const file = 'manuscript/' + fixtures[j].path;
    const start = fixtures[j].content.indexOf('数据样本');
    const payload = {
      id: 'item' + i,
      createdAt: stamp,
      updatedAt: stamp,
      reviewCount: 0,
      messages: [],
      status: i % 8 ? 'resolved' : 'open',
      severity: 'suggestion',
      issueType: '占位',
      summary: '反馈' + i,
      anchor: {
        start,
        end: start + 4,
        quote: '数据样本',
        prefix: '',
        suffix: '',
        snapshotId: 's',
        snapshotHash: hashes[j],
        filePath: file,
      },
    };
    return JSON.stringify({
      id: 'record' + i,
      type: 'comment.created',
      source: 'observer',
      sessionId: 'bench',
      schemaVersion: DATA_VERSION,
      createdAt: stamp,
      payload,
    });
  });
  for (let i = 0; i < facts; i++) {
    const first = i === 0,
      current = i === facts - 1;
    const j = current ? count - 2 : i % count;
    const filePath = 'manuscript/' + fixtures[j].path;
    const quote = '数据样本连续性测试。';
    const start = fixtures[j].content.indexOf(quote) + (Math.floor(i / count) % 300) * quote.length;
    const subject = first || current || (i % 4 === 0 && j < count - 2) ? '索引甲' : '标记' + (i % 53);
    const payload = {
      id: 'entry' + i,
      subject,
      category: first ? 'promise' : i % 3 ? 'knowledge' : 'character',
      thread: first ? 'open' : undefined,
      statement: '样本记录 ' + i + ' · ' + subject + ' · 版本校对',
      status: 'author-confirmed',
      updatedAt: stamp,
      evidence: [{ filePath, quote, hash: hashes[j], start, end: start + quote.length }],
    };
    rows.push(
      JSON.stringify({
        id: 'fact-event-' + i,
        type: 'fact.upsert',
        sessionId: 'bench',
        source: 'author',
        schemaVersion: DATA_VERSION,
        createdAt: stamp,
        payload,
      })
    );
  }
  for (let i = 0; i < tasks; i++) {
    const j = i % count;
    const file = 'manuscript/' + fixtures[j].path;
    const createdAt = new Date(Date.parse(stamp) + i * 1000).toISOString();
    const event = (type: string, payload: object) =>
      rows.push(
        JSON.stringify({
          id: 'event-' + type + i,
          source: 'agent',
          sessionId: 'bench',
          type,
          schemaVersion: DATA_VERSION,
          createdAt,
          payload,
        })
      );
    const key = 'past-' + i;
    const id = 'generated-' + i;
    const hash = 'pastHash-' + i;
    const objective = '历史记录占位 ' + i;
    event('task.upsert', {
      id: key,
      source: 'author',
      title: objective,
      description: objective,
      status: 'completed',
      kind: 'writing',
      assignee: 'writer',
      level: 'chapter',
      updatedAt: createdAt,
      latestRunId: id,
      links: [file],
      whyNow: '',
      known: [],
      completionCriteria: [],
      authorAcceptedAt: createdAt,
      authorAcceptedHashes: { [file]: hash },
    });
    event('agent.task', {
      id,
      role: 'writer',
      objective,
      creativeTaskId: key,
      scope: [file],
      writePaths: [file],
      state: 'completed',
      mode: 'continue',
      adapterId: 'codex',
      startedAt: createdAt,
      endedAt: createdAt,
      changedFiles: [file],
      completionCriteria: [],
      startHashes: { [file]: 'before' },
      deliveryHashes: { [file]: hash },
      finalMessage: '交付夹具',
      materialSummary: [{ source: file, title: '输入样本', characters: 3000 }],
      appliedSkills: ['接着写'],
    });
    event('review.report', {
      id: 'reading-' + i,
      taskId: 'reader-' + i,
      protocolVersion: 4,
      sourceWriterTaskId: id,
      status: 'clear',
      primaryFile: file,
      scope: 'chapter',
      sources: [{ filePath: file, hash }],
      createdAt,
      completedAt: createdAt,
      summary: '历史报告',
      commentIds: [],
      coldReading: { readings: [] },
      gaps: [],
      assessments: [],
      omittedPaths: [],
      unanchored: [],
    });
  }
  await writeFile(path.join(directory, 'session-bench.jsonl'), rows.join('\n') + '\n');
  const service = new ProjectService('measure');
  const startOpen = performance.now();
  const cold = await service.open(root);
  const coldMs = ms(startOpen);
  let reads = 0;
  const original = service.readFile.bind(service);
  service.readFile = async (file: string) => {
    reads++;
    return original(file);
  };
  const assembler = new ContextAssembler(service);
  const target = fixtures.at(-1)!;
  const filePath = 'manuscript/' + target.path;
  const request = {
    task: '沿用天青编号，核对第5章和前章的样本记录。' + (facts ? '对照“索引甲”的近期变化与旧承诺。' : ''),
    role: 'writer' as const,
    mode: 'continue' as const,
    filePath,
    writePaths: [filePath],
    content: target.content,
  };
  const channel = new ProjectUpdates('benchmark');
  let receiver = applyProjectUpdate(undefined, structuredClone(channel.next(cold)));
  const durations = [];
  const counters = () => ('indexStats' in service ? service.indexStats : null);
  for (let i = 0; i < 5; i++) {
    if (i === 2)
      await writeFile(path.join(root, 'manuscript', fixtures[4].path), fixtures[4].content + '更新信号');
    const before = counters();
    const started = performance.now();
    const state = await service.state();
    const refresh = ms(started);
    const syncStart = performance.now();
    const patch = channel.next(state, receiver.version);
    const payload = structuredClone(patch);
    receiver = applyProjectUpdate(receiver, payload);
    const syncMs = ms(syncStart);
    const updateBytes = Buffer.byteLength(JSON.stringify(payload));
    if (
      receiver.state.manuscriptStats.version !== state.manuscriptStats.version ||
      receiver.state.tasks.length !== state.tasks.length
    )
      throw new Error('Incremental projection lost data');
    const projecting = performance.now();
    const index = deliveryIndex(state);
    const finished = state.tasks.filter((item) => taskProgress(state, item, index).group === 'closed').length;
    const plan = planReview(state.files, state.reviews ?? [], 3);
    if (finished < tasks || plan.chapters !== count || (state.reviews ?? []).length !== tasks)
      throw new Error('History projection failed');
    const projectViews = ms(projecting);
    const middle = performance.now();
    reads = 0;
    const pack = await assembler.build(request);
    const context = ms(middle);
    const used = pack.items.filter((item) => item.included);
    const recalled = used.some(
      (item) => item.source === 'manuscript/第5章.md' && item.content.includes(i < 2 ? '天青编号' : '更新信号')
    );
    if (!recalled || state.comments.length !== comments || pack.characters > pack.budget)
      throw new Error('Recall or data integrity failed');
    const choiceIds = new Set(pack.storyChoices?.map((row) => row.id));
    if (
      state.facts.length !== facts ||
      receiver.state.facts.length !== facts ||
      (facts && (!choiceIds.has('entry0') || !choiceIds.has('entry' + (facts - 1))))
    )
      throw new Error('Story projection or recall failed');
    const expectedStale =
      i < 2
        ? 0
        : state.facts.filter((row) => row.evidence[0]?.filePath === 'manuscript/' + fixtures[4].path).length;
    if (
      state.facts.filter((row) => row.needsCheck).length !== expectedStale ||
      receiver.state.facts.filter((row) => row.needsCheck).length !== expectedStale
    )
      throw new Error('Ambiguous evidence not rechecked');
    const after = counters();
    const delta =
      after && before
        ? Object.fromEntries(
            Object.entries(after).map(([key, value]) => [
              key,
              Number(value) - Number((before as Record<string, number>)[key]),
            ])
          )
        : null;
    durations.push({
      phase: i === 2 ? 'edited' : 'warm',
      refresh,
      syncMs,
      updateBytes,
      projectViews,
      context,
      reads,
      delta,
      used: used.length,
      characters: pack.characters,
      bytes: Buffer.byteLength(JSON.stringify(pack)),
      recalled,
      ...(facts ? { stale: expectedStale, includedFacts: choiceIds.size } : {}),
    });
  }
  // Measure the production guarded file write separately. The edit above is
  // an external file change for index invalidation, not an editor save.
  const saves: number[] = [];
  let expected = hashText(target.content);
  for (let i = 0; i < 20; i++) {
    const after = target.content + '临时保存标记' + i;
    const start = performance.now();
    const result = await service.writeFile(filePath, after, expected);
    saves.push(ms(start));
    if ('conflict' in result || result.hash !== hashText(after))
      throw new Error('Guarded save changed its payload');
    expected = result.hash;
  }
  const failed = await service.writeFile(filePath, '不应覆盖', hashText(target.content));
  if (!('conflict' in failed) || (await original(filePath)).hash !== expected)
    throw new Error('Stale save did not preserve the newer fixture');
  const afterSave = performance.now();
  const final = await service.state();
  const refreshAfterSave = ms(afterSave);
  if (final.files.find((f) => f.path === filePath)?.hash !== expected)
    throw new Error('Saved version missing from projection');
  const searchStart = performance.now();
  const found = await service.search('临时保存标记19');
  const searchMs = ms(searchStart);
  if (found.length !== 1 || found[0].path !== filePath) throw new Error('Search did not see the latest edit');
  saves.sort((a, b) => a - b);
  const save = {
    count: saves.length,
    medianMs: (saves[9] + saves[10]) / 2,
    p95Ms: saves[18],
    maxMs: saves[19],
    refreshAfterSave,
    searchMs,
  };
  console.log(
    JSON.stringify({
      count,
      comments,
      tasks,
      facts,
      characters: cold.manuscriptStats.totalCharacters,
      coldMs,
      stateBytes: Buffer.byteLength(JSON.stringify(cold)),
      durations,
      save,
    })
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
