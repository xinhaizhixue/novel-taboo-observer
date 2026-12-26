import { afterEach, it, expect } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Notebooks } from '../electron/main/study/notebooks';
import { studyCopy } from '../electron/main/study/copies';
import { hashText } from '../electron/main/utils';

const roots: string[] = [];
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'writing-study-'));
  roots.push(root);
  const store = new Notebooks(root);
  const book = await store.create(
    '试验',
    '【试写】01 隔离\n【要求】测试\n【资料】仅参考\n【前文】上文\n【原稿】原稿'
  );
  return { root, store, book, file: path.join(root, book.id + '.json') };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});

it('隔离副本独立建书、显式限于各自原稿', async () => {
  const { root, book } = await setup();
  const first = await studyCopy(root, book.items[0].brief);
  const second = await studyCopy(root, book.items[0].brief);
  expect(first.project.activeManifest.projectId).not.toBe(second.project.activeManifest.projectId);
  expect(first.project.activeRoot).not.toBe(second.project.activeRoot);
  expect(first.target.hash).toBe(second.target.hash);
  expect(first.readPaths).toEqual(['manuscript/第1章.md', 'canon/本次作品资料.md']);
  expect((await second.project.readFile(first.readPaths[0])).content).toBe('上文');
  expect((await readdir(root)).length).toBe(2);
});

it('中断保留回执和原件，不隐式重新发起，不把旧页写回新结果', async () => {
  const { store, book, file } = await setup();
  const stale = await store.get(book.id);
  book.items[0].attempts.push({
    id: 'run',
    method: 'C',
    model: 'test',
    effort: 'medium',
    briefHash: book.items[0].hash,
    steps: [],
    stage: 'writing',
    started: 'T',
    state: 'running',
  });
  await store.save(book);
  const bytes = await readFile(file, 'utf8');
  expect((await store.get(book.id)).items[0].attempts[0].state).toBe('interrupted');
  await expect(store.save(stale)).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe(bytes);
  const data = JSON.parse(bytes);
  data.items[0].attempts[0].steps.push({
    task: { id: 'w', role: 'writer', state: 'completed', startedAt: 'T' },
    stage: 'demo',
    text: '已变',
    hash: hashText('未变'),
  });
  await writeFile(file, JSON.stringify(data));
  await expect(store.get(book.id)).rejects.toThrow();
});

it('资料错配、路径逃逸与链接都不进入模型', async () => {
  const { root, store, book, file } = await setup();
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.items[0].brief.references = '更改';
  await writeFile(file, JSON.stringify(data));
  await expect(store.get(book.id)).rejects.toThrow();
  await expect(store.get('../' + book.id)).rejects.toThrow();
  const other = 'set-00000000-0000-0000-0000-000000000000';
  await symlink(file, path.join(root, other + '.json'));
  await expect(store.get(other)).rejects.toThrow();
  expect((await store.list()).invalid).toBe(2);
});

it('由正式 AgentHub 在副本上执行，回读稿件、方法、用量和版本', async () => {
  const { runStudioWriter } = await import('../electron/main/study/copies');
  const { root, book, store } = await setup();
  const item = book.items[0];
  const attempt: import('../src/shared/writing-study').StudyAttempt = {
    id: 'run',
    method: 'D',
    state: 'running',
    started: 'T',
    steps: [],
    stage: '准备',
    briefHash: item.hash,
    model: 'test',
    effort: 'medium',
  };
  const adapter: import('../electron/main/agents/adapter').AgentAdapter = {
    id: 'codex',
    info: async () => ({
      id: 'codex',
      name: 'test',
      command: 'test',
      available: true,
      capabilities: {
        persistentSession: false,
        resumeSession: false,
        appendMessage: false,
        cancel: true,
        structuredOutput: true,
        fileModification: false,
        interAgentMessaging: false,
        approvalEvents: false,
        usage: true,
      },
    }),
    run(options) {
      expect(options.readOnly && options.isolateTools && options.ignoreUserConfig).toBe(true);
      expect(options.prompt).toContain('原稿');
      expect(options.prompt).not.toContain('replacement');
      expect(options.prompt).toContain('仅参考');
      expect(options.prompt).toContain('上文');
      return {
        process: {} as never,
        completed: Promise.resolve({
          exitCode: 0,
          raw: ['{"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":4}}'],
          finalMessage: JSON.stringify({ action: 'write', text: '用例追加' }),
        }),
      };
    },
  };
  const step = await runStudioWriter({
    base: root,
    item,
    attempt,
    adapter,
    signal: new AbortController().signal,
    update: async () => {},
  });
  expect(step.hash).toBe(hashText('# 第2章\n\n原稿\n\n用例追加'));
  expect(step.task).toMatchObject({ state: 'completed', usage: { inputTokens: 3, outputTokens: 4 } });
  expect(step.task.appliedSkills?.length).toBeGreaterThan(0);
  item.attempts.push(attempt);
  await store.save(book);
  expect((await store.get(book.id)).items[0].attempts[0].steps[0].text).toBe(step.text);
});

it('导入对话逐项核对两轮与材料摘要，不允许覆盖、换题、复用或落到作品中', async () => {
  const { WritingWorkshop } = await import('../electron/main/study/workshop');
  const { randomUUID } = await import('node:crypto');
  const { root, store, book, file } = await setup();
  const api = new WritingWorkshop(store);
  const turns = ['初稿', '交稿'].map((text) => ({
    id: randomUUID(),
    text,
    hash: hashText(text),
    model: 'demo',
    effort: 'medium',
  }));
  const source = { number: '01', thread: randomUUID(), briefHash: book.items[0].hash, turns };
  const old = await readFile(file, 'utf8');
  for (const wrong of [
    [source, { ...source, number: '02' }],
    [source, source],
    [{ ...source, briefHash: hashText('改') }],
    [{ ...source, turns: [turns[0], turns[0]] }],
    [{ ...source, turns: [turns[0], { ...turns[1], text: '已改' }] }],
    [{ ...source, turns: [turns[0], { ...turns[1], effort: 'high' }] }],
    [{ ...source, path: '../' }],
  ]) {
    await expect(api.attach(book.id, JSON.stringify(wrong))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(old);
  }
  await api.attach(book.id, JSON.stringify([source]));
  expect((await store.get(book.id)).items[0].native).toEqual(source);
  await expect(api.attach(book.id, JSON.stringify([source]))).rejects.toThrow('不能替换');
  expect(await readdir(root)).toEqual([book.id + '.json']);
});

it('查阅答复按可用前文逐章核验，不能冒充首次交稿，原件或运行条件变更时拒绝', async () => {
  const { WritingWorkshop } = await import('../electron/main/study/workshop');
  const { sampleOf, readingPasses } = await import('../src/shared/study-reading');
  const { randomUUID } = await import('node:crypto');
  const { store, book, file } = await setup();
  const api = new WritingWorkshop(store);
  const make = (text: string) => ({id: randomUUID(), model: 'demo', effort: 'high', text, hash: hashText(text)});
  const turns = [make('首稿'), make('定稿')];
  const turn = make('只读笔记');
  const source = {number: '01', thread: randomUUID(), briefHash: book.items[0].hash, turns};
  const lookup = { turn, history: [hashText('上文')] };
  const old = await readFile(file, 'utf8');
  for (const wrong of [
    { history: [hashText('假章')] }, { history: [hashText('上文'), hashText('多一章')] },
    { turn: { ...turn, text: '篡改' } }, { turn: turns[0] },
    { turn: { ...turn, model: 'other' } }, { turn: { ...turn, effort: 'medium' } },
  ]) {
    await expect(api.attach(book.id, JSON.stringify([{...source, lookup: {...lookup, ...wrong}}]))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(old);
  }
  await api.attach(book.id, JSON.stringify([{...source, lookup}]));
  const item = (await store.get(book.id)).items[0];
  expect(item.native?.lookup).toEqual(lookup);
  expect(sampleOf(item,'N0')?.text).toContain('首稿');
  expect(sampleOf(item,'N0')?.text).not.toContain(turn.text);
  expect(sampleOf(item,'N')?.text).toContain('定稿');
  expect(readingPasses('traceNative')).toBe(2);
});
