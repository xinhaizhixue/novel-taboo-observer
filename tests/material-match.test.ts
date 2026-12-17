import { expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { asksToReadAhead, materialSignals } from '../electron/main/materials.js';
import { materialMatcher } from '../electron/main/material-match.js';
import { ContextAssembler } from '../electron/main/context.js';
import { ProjectService } from '../electron/main/project.js';
import type { ContextItem, ContextRequest } from '../src/shared/types.js';

it('前缀查找和逐词检查在重叠词、大小写和扩展汉字上分数相同，且命中不重复计数', () => {
  const query = new Set([
    '雪青',
    '雪青石',
    '石印',
    '𠀀甲',
    '𠀀𠀁',
    '𠀁乙',
    'alpha',
    ...Array.from({ length: 140 }, (_, i) => '甲' + String.fromCharCode(0x5f00 + i)),
  ]);
  const match = materialMatcher(query, '“雪青石”');
  for (const t of ['雪青石印𠀀甲ALPHA𠀀𠀁乙。', '甲弐𠀁乙。', '𠀀。𠀁。', '甲开甲弁甲异']) {
    for (const text of [t, t.repeat(35)]) {
      const raw = [...query].reduce(
        (sum, word) => sum + (text.toLowerCase().includes(word) ? (word.length > 2 ? 3 : 1) : 0),
        0
      );
      const got = match(text);
      expect(got.score).toBe(raw);
      expect(Boolean(got.focus)).toBe(t.includes('雪青石'));
    }
  }
});

async function withBook(
  test: (
    build: (params?: Partial<ContextRequest>, manual?: ContextItem[]) => ReturnType<ContextAssembler['build']>
  ) => Promise<void>,
  prepare?: (files: Array<{ path: string; content: string }>) => void
) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-focus-'));
  try {
    const project = new ProjectService('recall-test');
    const files = Array.from({ length: 14 }, (_, index) => ({
      path: '第' + (index + 1) + '章.md',
      content: '公共片段。' + '背景'.repeat(1370),
    }));
    files[0].content = '公共片段。' + '甲'.repeat(5500) + '𠀀甲、雪青石印，起点。' + '乙'.repeat(4500);
    files[3].content += '雪青石印，最近。';
    files[7].content += '外文编号ZXQ-57在此。';
    files[12].content += '后续事件只存在于这份夹具。';
    prepare?.(files);
    await project.create({ root, title: '检索夹具', kind: 'novel' }, files);
    const assembler = new ContextAssembler(project);
    const filePath = 'manuscript/第12章.md';
    const build = async (params: Partial<ContextRequest> = {}, manual: ContextItem[] = []) => {
      const request = {
        task: '公共片段，核对“雪青石印”。',
        role: 'writer' as const,
        mode: 'continue' as const,
        filePath,
        content: files[11].content,
        writePaths: [filePath],
        budget: 12500,
        ...params,
      };
      const pack = await assembler.build(request);
      if (!manual.length) return pack;
      return assembler.build(request, {
        ...pack,
        items: [...pack.items.filter((item) => !manual.some((m) => m.source === item.source)), ...manual],
      });
    };
    await test(build);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}
const present = (row: ContextItem) => row.included && row.kind === 'manuscript';
it('原词取材只提升已发生的相关出处。默认就近，指定首次则取更早原文，常见短语不占先', () =>
  withBook(async (build) => {
    const last = await build();
    const chosen = last.items.filter(present);
    expect(chosen.find((row) => row.retrieval === 'previous')?.source).toContain('第11章');
    expect(chosen.find((row) => row.retrieval === 'named')?.source).toContain('第4章');
    const earlier = await build({ task: '公共片段，回看雪青石印最初出现的位置。' });
    const source = earlier.items.filter(present).find((row) => row.retrieval === 'named');
    expect(source?.source).toContain('第1章');
    expect(source?.content).toContain('雪青石印，起点');
    expect(source?.truncated).toBe(true);
    expect(earlier.characters).toBeLessThanOrEqual(earlier.budget);
    expect(source?.reason).toContain('雪青石印');
    const excluded = await build({}, [
      { ...chosen.find((row) => row.retrieval === 'named')!, manual: true, included: false },
    ]);
    expect(excluded.items.filter(present).some((row) => row.source.includes('第4章'))).toBe(false);
  }));
it('显式参考与随口提到后文章号分开，不能因为作者说不要提前写就把后文放进材料', () =>
  withBook(async (build) => {
    const name = 'manuscript/第13章.md';
    const task = '暂时不要写出第13章的“后续事件”。';
    const automatic = await build({ task });
    expect(
      automatic.items
        .filter((row) => row.included)
        .map((row) => row.content)
        .join('')
    ).not.toContain('后续事件只存在');
    expect(automatic.gaps.join('')).toContain('指定参考章节');
    const selected = await build({ task, readPaths: [name] });
    expect(selected.items.filter(present).find((row) => row.source === name)?.title).toContain('后文参考');
    expect(selected.gaps.join('')).not.toContain('指定参考章节');
  }));
it('只按启用的本轮补充定位远处原词，小写编号可找到大写原文', () =>
  withBook(async (build) => {
    const note: ContextItem = {
      kind: 'author-note',
      source: 'author://task-context',
      content: '请看“zxq-57”',
      title: '补充',
      reason: '补充',
      id: 'author',
      included: true,
      manual: true,
      characters: 10,
    };
    const enabled = await build({ task: '核对。' }, [note]);
    expect(
      enabled.items.filter(present).some((row) => row.retrieval === 'named' && row.content.includes('ZXQ-57'))
    ).toBe(true);
    const muted = await build({ task: '核对。' }, [{ ...note, included: false }]);
    expect(muted.items.filter(present).some((row) => row.retrieval === 'named')).toBe(false);
  }));

it.each([
  ['先读第二至第四章，接上停笔处', true],
  ['参考第四章再接写', true],
  ['请参考第二章，别透露第四章的线索', false],
  ['可以参考第二章，不要读第四章', false],
  ['暂不参考第四章', false],
  ['请保留原话“先看第四章”', false],
  ['第四章不用读，侧重第三章的动作', false],
  ['只提第四章', false],
  ['先读第二至第四章，但排除第四章', false],
  ['对照第３－５章', true],
])('是否明确要求参考当前章之后的第四章 · %s', (task, expected) => {
  expect(asksToReadAhead(task, 'manuscript/第四章.md')).toBe(expected);
});

it('短资料换用大词典时保留原先的顺序、上限和点名优先级', () => {
  const phrase = Array.from({ length: 48 }, (_, i) => String.fromCharCode(0x5c00 + i)).join('');
  const query = new Set(Array.from({ length: 45 }, (_, i) => phrase.slice(44 - i, 48 - i)));
  const direct = materialMatcher(query, '“明确点名”' + phrase);
  const indexed = materialMatcher(
    new Set([...query, ...Array.from({ length: 100 }, (_, i) => '旁项' + i)]),
    '“明确点名”' + phrase
  );
  for (const text of [
    phrase + '明确点名',
    phrase.slice(1) + '明确点名',
    '明确点名' + phrase,
    phrase.repeat(3),
  ]) {
    const small = direct(text);
    expect(small.mentions.length).toBeGreaterThanOrEqual(24);
    expect(indexed(text)).toEqual(small);
  }
});
it('明确点名可在记录、原句或兑现处出现，不能把多条证据拼成新词', () => {
  const direction = '核对“明确点名”、“第二处”、“第一处”、“中文ABC”、“跨条”。';
  for (const buffer of ['', Array.from({ length: 600 }, (_, i) => String.fromCharCode(0x5c00 + i)).join('')]) {
    const { factRank } = materialSignals({ role: 'writer', task: direction, content: buffer }, [], buffer);
    const row = factRank({
      id: 'q',
      subject: '中文abc',
      statement: '明确点名',
      status: 'text-explicit',
      category: 'promise',
      thread: 'resolved',
      updatedAt: 'old',
      evidence: [
        { filePath: 'a', quote: '第一处跨' },
        { filePath: 'a', quote: '条第二处', purpose: 'payoff' },
      ],
    });
    expect(row.phrases).toEqual(['明确点名', '第二处', '第一处', '中文abc']);
    expect(row.named).toBe(2);
  }
});

it('前十章中的两字线索有单独出处。排除、后文和只改选段时都不能旁路取回', () =>
  withBook(async (build) => {
    const task = '核对石印最初出现时的反应';
    const pack = await build({ task });
    const picked = pack.items.find((row) => row.included && row.retrieval === 'history');
    expect(picked?.source).toContain('第1章');
    expect(picked?.historySpan?.term).toContain('石印');
    expect(picked?.content).toContain('起点');
    expect(picked?.characters).toBeLessThanOrEqual(1200);
    const muted = await build({ task }, [{ ...picked!, manual: true, included: false }]);
    expect(muted.items.filter(present).some((row) => row.source === picked!.source)).toBe(false);
    const future = await build({ task: '后续事件' });
    expect(future.items.filter(present).some((row) => row.source.endsWith('第13章.md'))).toBe(false);
    const current = pack.items.find((row) => row.kind === 'current-buffer')!;
    const local = await build({
      task,
      mode: 'polish',
      passage: {
        filePath: current.source,
        quote: '公共片段',
        hash: current.hash!,
        start: 0,
        end: 4,
      },
    });
    expect(local.items.filter(present)).toEqual([]);
  }));

it('只有新章题时，紧邻前章的两个线索能指回更早的同一段，不放大偶然重复', () =>
  withBook(async (build) => {
    const req = { task: '顺着上一章写下去。', content: '# 第12章\n\n<!--准备-->' };
    const pack = await build(req);
    const supplied = pack.items.filter(present);
    const target = supplied.find((row) => row.retrieval === 'history');
    expect(target?.source).toBe('manuscript/第2章.md');
    expect(target?.content).toContain('字样甲');
    expect(target?.characters).toBeLessThanOrEqual(1200);
    expect(supplied.some((row) => row.source.endsWith('第6章.md'))).toBe(false);
    const lead = supplied.find((row) => row.retrieval === 'previous');
    expect(lead?.source).toBe('manuscript/第11章.md');
    for (const ignore of [lead!, target!]) {
      const muted = await build(req, [{ ...ignore, included: false, manual: true }]);
      expect(muted.items.filter(present).some((row) => row.source === target!.source)).toBe(false);
    }
    const written = await build({ ...req, content: '# 第12章\n\n换了地方。' });
    expect(written.items.filter(present).some((row) => row.source === target!.source)).toBe(false);
  }, (files) => {
    files[1].content += '鹊尾，字样甲，铜盏。';
    files[5].content += '伸出手来。';
    files[10].content += '伸出手来。鹊尾和铜盏。';
    files[12].content += '鹊尾，铜盏。';
  }));
