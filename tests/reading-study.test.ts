import { describe, it, expect, vi } from 'vitest';
import { JSDOM, VirtualConsole } from 'jsdom';
import { comparable, metering, renderStudy, intervals, editSize, trialData } from '../scripts/reading-study.js';
import type { AgentTaskRecord } from '../src/shared/types.js';

const file = 'manuscript/一.md';
const run = {
  role: 'writer',
  adapterId: 'codex',
  model: 'test',
  reasoningEffort: 'medium',
  objective: '同一要求',
  mode: 'continue',
  state: 'completed',
  startHashes: { [file]: 'v1' },
  changedFiles: [file],
  startedAt: '2026-01-01T00:00:00Z',
  endedAt: '2026-01-01T00:00:01Z',
  calls: [{ phase: '写作' }],
  usage: { inputTokens: 10, outputTokens: 3, cachedTokens: 4 },
} as AgentTaskRecord;
const baseline = { ...run, mode: 'baseline' as const };

describe('可复用的离线读稿报告', () => {
  it('有一项起稿、意图、模型、档位或范围不同就不合并', () => {
    expect(comparable(baseline, run)).toBe(file);
    for (const patch of [
      { model: 'other' },
      { reasoningEffort: 'high' },
      { objective: '不同' },
      { promptVersion: '其他版本' },
      { completionCriteria: ['必须保留铜扣'] },
      { authorNotes: ['只交代结果'] },
      { parentRunId: 'another' },
      { readPaths: ['manuscript/额外资料.md'] },
      { writePaths: [file, 'manuscript/第二章.md'] },
      { materialChoices: [{ source: file, included: true }] },
      { authorReviewId: 'other' },
      { passage: {} },
      { keepPassages: [{ quote: '测试' }] },
      { omittedFactIds: ['x'] },
      { revisionNote: '暗示身世' },
      { commentIds: ['comment'] },
      { changedFiles: [file, 'manuscript/二.md'] },
      { startHashes: { [file]: 'v2' } },
      { state: 'failed' },
      { role: 'observer' },
      { mode: 'baseline' },
    ]) {
      expect(() => comparable(baseline, { ...run, ...patch } as AgentTaskRecord)).toThrow();
    }
  });
  it('计入停止和重试，未回传用量保持未知', () => {
    expect(metering([run, { ...run, state: 'cancelled' }])).toMatchObject({
      seconds: 2,
      calls: 2,
      attempts: 2,
      failed: 1,
      input: 20,
      output: 6,
      cached: 8,
    });
    expect(metering([run, { ...run, calls: undefined, usage: undefined }])).toMatchObject({
      calls: null,
      input: null,
      output: null,
      cached: null,
    });
  });
  it('来源揭示前可记录和切组，导出标明哪些选择发生在揭示后，不执行书稿里的页面标记', async () => {
    const attack = '</script><script>window.leaked=true</script> $&';
    const v = { text: attack, hash: 'hash', characters: 5 };
    const sample = {
      label: '测试',
      intent: '意图',
      seed: v,
      versions: [v, v, v],
      detail: [],
      intervals: [null, null, intervals([run])],
      edits: editSize([{ kind: 'add', value: '字' }], 5),
      issues: [{ quote: attack, summary: attack, decisions: ['deferred', 'open', 'accepted'] }],
      observations: [],
      instructions: [],
      changes: [{ kind: 'add', value: attack }],
      cost: [1, 2, 3].map(() => metering([run])),
      accepted: true,
      revisions: 1,
    };
    const html = await renderStudy([sample, { ...sample, label: '另外一组' }]);
    const log = new VirtualConsole(),
      errors: unknown[] = [];
    log.on('jsdomError', (e) => errors.push(e));
    let saved: Blob | undefined;
    const { window: w } = new JSDOM(html, {
      runScripts: 'dangerously',
      virtualConsole: log,
      beforeParse(w) {
        w.scrollTo = () => {};
        w.URL.createObjectURL = (file: Blob) => {
          saved = file;
          return 'blob:test';
        };
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = vi.fn();
        w.Blob = Blob;
      },
    });
    try {
      const d = w.document,
        press = (q: string) => d.querySelector<HTMLElement>(q)!.click();
      expect(errors).toEqual([]);
      expect(d.querySelectorAll('article')).toHaveLength(2);
      expect(d.querySelector('article')?.textContent).toContain(attack);
      expect(w.leaked).toBeUndefined();
      expect(d.querySelector('#evidence')).toBeNull();
      expect(d.querySelectorAll('nav button')).toHaveLength(6);
      const recall = d.querySelector<HTMLTextAreaElement>('[aria-label="甲稿复述"]')!;
      recall.value = '人物选择的后果';
      recall.dispatchEvent(new w.Event('input', { bubbles: true }));
      press('input[name=q0]');
      press('.buttons .primary');
      press('nav button');
      expect(d.querySelector<HTMLInputElement>('input[name=q0]')?.checked).toBe(true);
      expect(d.querySelector<HTMLTextAreaElement>('[aria-label="甲稿复述"]')?.value).toBe('人物选择的后果');
      press('#export');
      const firstExport = JSON.parse(await saved!.text());
      expect(firstExport.sourceRevealed).toBe(false);
      expect(firstExport.rows[0].order[0].source).toBeNull();
      expect(firstExport.rows[0].judgments[0].source).toBeNull();
      expect(firstExport.afterReveal).toBeUndefined();
      press('#reveal');
      expect(d.querySelector('#evidence')?.textContent).toContain('任务外间隔');
      expect(d.querySelector('#evidence')?.textContent).toContain('稍后处理 → 撤回决定 → 采纳');
      const appraisal = d.querySelector<HTMLSelectElement>('.issue select')!;
      appraisal.value = '误报';
      appraisal.dispatchEvent(new w.Event('change', { bubbles: true }));
      expect(d.querySelector('#evidence')?.textContent).toContain('任务累计');
      expect(d.querySelector('ins')?.textContent).toBe(attack);
      press('input[name=q1]');
      press('#export');
      const text = await saved!.text(),
        data = JSON.parse(text);
      expect(text).not.toContain(attack);
      expect(data.rows[0].recall[0]).toMatchObject({ text: '人物选择的后果', sourceVisible: false });
      expect(data.afterReveal[0].items[0].judgment).toBe('误报');
      expect(data.rows[0].judgments.map((item: { sourceVisible: boolean }) => item.sourceVisible)).toEqual([
        false,
        true,
      ]);
      expect(errors).toEqual([]);
    } finally {
      w.close();
    }
  });
});

it('计时去除重叠且不把暂停、读稿和调试算成操作工时。缺少调用起止时不猜', () => {
  const stamp = (n: number) => new Date(n * 1000).toISOString();
  const turn = (a: number, b: number) => ({
    ...run,
    startedAt: stamp(a),
    endedAt: stamp(b),
    calls: [{ phase: '阅读', promptCharacters: 100, startedAt: stamp(a + 1), endedAt: stamp(b - 1) }],
  });
  const runs = [turn(2, 6), turn(4, 9), turn(12, 18)];
  expect(intervals(runs, stamp(21))).toEqual({ wall: 19, busy: 13, inCalls: 9, outside: 6, untilDecision: 3 });
  expect(intervals(runs, stamp(11))).toBeNull();
  expect(intervals([run])?.inCalls).toBeNull();
  expect(
    editSize(
      [
        { kind: 'remove', value: '下 ' },
        { kind: 'add', value: '板上' },
        { kind: 'same', value: '的' },
        { kind: 'add', value: '一' },
      ],
      100
    )
  ).toEqual({ places: 2, added: 3, removed: 1, perThousand: 40 });
  expect(editSize(undefined, 6)).toBeNull();
});

it('对照脚本只接受指定隔离目录里的直接子目录，不能跟随到其他作品的链接', async () => {
  const { mkdtemp, rm, symlink, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const base = await mkdtemp(join(tmpdir(), 'study-'));
  try {
    await mkdir(join(base, 'other'));
    await symlink(join(base, 'other'), join(base, 'sample'));
    await expect(
      trialData(base, base, { label: '测试', baseline: 'sample', studio: 'second' })
    ).rejects.toThrow('不接受链接');
    await expect(
      trialData(base, base, { label: '测试', baseline: '../other', studio: 'second' })
    ).rejects.toThrow('隔离目录');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

import { verifyStudyBasis } from '../scripts/study-basis.js';
import { factBasis, goalBasis } from '../electron/main/fact-basis.js';
import { hashText } from '../electron/main/utils.js';
import type { ProjectManifest, StoryFact } from '../src/shared/types.js';

it('重放实写评测时按所用版本核对设定，过期、缺失与当时没有逐条记录分别计数', async () => {
  const { mkdtemp, rm, mkdir, writeFile, symlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'reading-basis-'));
  try {
    await mkdir(join(root, 'canon'));
    await mkdir(join(root, 'manuscript'));
    const quote = '甲的手记。';
    const chapter = 'manuscript/第一章.md';
    const canon = 'canon/规则.md';
    const linked = 'canon/不能跟随.md';
    await writeFile(join(root, chapter), quote);
    await writeFile(join(root, canon), '旧约定');
    await symlink(join(root, canon), join(root, linked));
    const manifest = {
      kind: 'novel',
      activeWorkId: 'one',
      works: [{ id: 'one', manuscriptRoot: 'manuscript' }],
    } as ProjectManifest;
    const fact: StoryFact = {
      id: 'one',
      status: 'author-confirmed',
      subject: '甲',
      statement: '只有甲知情',
      category: 'knowledge',
      evidence: [{ filePath: chapter, hash: hashText(quote), quote, start: 0, end: quote.length }],
      updatedAt: 'now',
    };
    const primary = 'manuscript/第二章.md';
    const hash = factBasis(
      fact,
      new Map([
        [chapter, 0],
        [primary, 1],
      ]),
      primary
    );
    const reader = {
      ...baseline,
      factBasis: [{ id: 'one', hash }],
      materialSummary: [{ title: '约定', source: canon, hash: hashText('旧约定'), characters: 3 }],
    };
    const reading = {
      primary,
      texts: new Map([[primary, '原稿']]),
      hashes: { [primary]: hashText('原稿') },
      reader,
    };
    const book = { root, manifest, facts: new Map([[fact.id, fact]]) };
    expect((await verifyStudyBasis(book, reading)).summary).toEqual({
      total: 2,
      matched: 2,
      story: 1,
      changed: 0,
      unknown: 0,
    });
    const goal = {
      id: 'direction',
      level: 'chapter' as const,
      filePath: primary,
      authority: 'author-pinned' as const,
      title: '她还没有听说',
      description: '',
      status: 'active' as const,
      updatedAt: '1',
    };
    const withGoal = { ...reading, reader: { ...reader, goalBasis: [goalBasis(goal)] } };
    const compare = (data: typeof goal) =>
      verifyStudyBasis({ ...book, goals: new Map([[data.id, data]]) }, withGoal);
    expect((await compare(goal)).summary).toMatchObject({ total: 3, matched: 3, directions: 1 });
    expect((await compare({ ...goal, updatedAt: '2', title: '她已经知道' })).summary.changed).toBe(1);
    expect((await verifyStudyBasis(book, withGoal)).summary.unknown).toBe(1);
    // The same evidence placed after the primary chapter has a different meaning.
    const reversed = {
      ...reader,
      factBasis: [
        {
          id: 'one',
          hash: factBasis(
            fact,
            new Map([
              [chapter, 1],
              [primary, 0],
            ]),
            primary
          ),
        },
      ],
    };
    expect((await verifyStudyBasis(book, { ...reading, reader: reversed })).summary.changed).toBe(1);
    expect(reading.texts.size).toBe(1);
    expect(Object.keys(reading.hashes)).toEqual([primary]);
    await writeFile(join(root, chapter), '甲没来。');
    await writeFile(join(root, canon), '新约定');
    expect((await verifyStudyBasis(book, reading)).summary).toMatchObject({
      matched: 0,
      changed: 2,
      unknown: 0,
    });
    await rm(join(root, chapter));
    reader.materialSummary[0].source = linked;
    expect((await verifyStudyBasis(book, reading)).summary).toMatchObject({
      matched: 0,
      changed: 0,
      unknown: 2,
    });
    expect((await verifyStudyBasis(book, { ...reading, reader: undefined })).summary.total).toBe(0);
    reader.materialSummary[0].source = 'canon/../私人.md';
    await expect(verifyStudyBasis(book, reading)).rejects.toThrow('超出测试作品');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('每篇初见的一对稿子独立计数。换组、熟稿和揭晓后的判断不算新证据。按稿件校正甲乙顺序和重复导出', async () => {
  const versions = ['a', 'b', 'c'].map((hash) => ({
    text: '数据' + hash,
    hash: hash.repeat(64),
    characters: 3,
  }));
  const sample = {
    intent: '测试意图',
    prior: [{ title: '第1章.md', text: '工程夹具01', included: true, truncated: true, used: 3, characters: 6 }],
    seed: versions[0],
    versions,
    detail: [],
    issues: [],
    observations: [],
    instructions: [],
    cost: versions.map(() => metering([run])),
    accepted: true,
    revisions: 1,
  };
  const html = await renderStudy([
    { ...sample, label: '第一题' },
    { ...sample, label: '第二题' },
  ]);
  let saved!: Blob;
  const log = new VirtualConsole(),
    errors: unknown[] = [];
  log.on('jsdomError', (err) => errors.push(err));
  const { window: w } = new JSDOM(html, {
    runScripts: 'dangerously',
    virtualConsole: log,
    beforeParse(win) {
      win.scrollTo = () => {};
      win.URL.createObjectURL = (file) => {
        saved = file;
        return 'blob:test';
      };
      win.URL.revokeObjectURL = () => {};
      win.HTMLAnchorElement.prototype.click = vi.fn();
      win.Blob = Blob;
    },
  });
  try {
    const d = w.document,
      el = (query: string) => d.querySelector<HTMLElement>(query)!,
      press = (query: string) => el(query).click();
    const nav = (n: number) => d.querySelectorAll<HTMLButtonElement>('nav button')[n].click();
    const download = async () => {
      press('#export');
      return JSON.parse(await saved.text());
    };
    const load = async (items: unknown[]) => {
      const picker = d.getElementById('files') as HTMLInputElement;
      Object.defineProperty(picker, 'files', {
        configurable: true,
        value: items.map((value) => ({ size: 1200, text: async () => JSON.stringify(value) })),
      });
      await picker.onchange!.call(picker, { currentTarget: picker } as unknown as Event);
    };
    expect(el('#content').textContent).toContain('核对共同前文');
    expect(el('#content').textContent).not.toContain('初稿有没有取到');
    expect(el('#responses').hidden).toBe(true);
    expect(el('#steps').textContent).not.toMatch(/修订|全程|初读/);
    press('[name=q0][value="0"]');
    press('[name=q2][value="2"]');
    const before = await download();
    expect(before.rows[0].trial).not.toMatch(/修订|全程|初读/);
    press('[name=q3][value="3"]');
    nav(1);
    press('[name=q0][value="1"]');
    press('.known input');
    nav(2);
    press('[name=q1][value="1"]');
    nav(0);
    press('[name=q0][value="1"]');
    press('#reveal');
    expect(el('#evidence').textContent).toContain('节选 3 字符');
    expect(el('#responses').hidden).toBe(false);
    press('[name=q1][value="1"]');
    const result = await download();
    expect(result.session).toBe(before.session);
    expect(result.exportNumber).toBeGreaterThan(before.exportNumber);
    expect(result.rows[0].firstPass).toEqual([0, null, 2, 3, null, null]);
    expect(result.rows[0].judgments[0].selected).toBe('乙稿');
    expect(result.rows[0].judgments[1].sourceVisible).toBe(true);
    expect(result.rows[2].firstPass.every((item: unknown) => item === null)).toBe(true);
    const other = structuredClone(result);
    other.session = 'd'.repeat(32);
    other.rows[0].order.reverse();
    other.rows[0].firstPass[0] = 1;
    other.rows[0].notes = '不要展示的读者原话';
    const altered = structuredClone(result);
    altered.session = 'e'.repeat(32);
    altered.rows[0].order[0].sha256 = 'no';
    await load([result, before, other, altered, { ...result, study: 'wrong' }, { ...result, format: 2 }]);
    const info = el('#summary-status').textContent!;
    expect(info).toContain('计入 2 组初读');
    expect(info).toContain('重复导出 1 份');
    expect(info).toContain('先前读过 2 组');
    expect(info).toContain('跳过 3 份');
    expect(el('#counts').textContent).not.toMatch(/第二题|读者原话/);
    const source = result.rows[0].order[0].source;
    const column = [...d.querySelectorAll('#counts th')].findIndex((node) => node.textContent === source);
    const values = (n: number) =>
      [...d.querySelectorAll('#counts tbody tr')[n].querySelectorAll('td')].map((node) => node.textContent);
    expect(values(0)[column]).toBe('2');
    expect(values(1).at(-1)).toBe('2');
    expect(values(2)[3]).toBe('2');
    expect(values(3)[4]).toBe('2');
    await load([before]);
    expect(el('#summary-status').textContent).toContain('计入 1 组初读');
    expect(values(0)[column]).toBe('1');
    await load([]);
    expect(el('#counts').childElementCount).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    w.close();
  }
});
