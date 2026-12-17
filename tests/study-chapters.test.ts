import { describe, it, beforeEach, afterEach, expect } from 'vitest';
import { mkdtemp, writeFile, mkdir, rm, link, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hashText } from '../electron/main/utils.js';
import type { AgentTaskRecord } from '../src/shared/types.js';
import { pairedChapters, studyChapter } from '../scripts/study-chapters.js';

const target = 'manuscript/第2章.md',
  prior = 'manuscript/第1章.md',
  text = '编号测试01'.repeat(20);
const seed = { source: target, hash: 'start', characters: 8 };
const excerpt = { source: prior, hash: hashText(text), characters: text.length };

describe('前文对照时核实输入的区别', () => {
  let root: string;
  const entry = (
    name: string,
    rows: Partial<typeof seed & { truncated: boolean }>[] = [],
    extras: string[] = []
  ) => ({
    root: join(root, name),
    run: {
      startHashes: { [target]: 'start' },
      materialSummary: [seed, ...rows],
      contextSources: [target, ...rows.map((row) => row.source), ...extras],
    } as unknown as AgentTaskRecord,
  });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'study-chapters-'));
    for (const name of ['a', 'b']) {
      await mkdir(join(root, name, 'manuscript'), { recursive: true });
      await writeFile(join(root, name, prior), text);
    }
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  it('清楚区分全文、节选和没有取到，不能把取材差异算成同一提示的贡献', async () => {
    const pair = (rows: Parameters<typeof entry>[1]) =>
      pairedChapters(entry('a'), entry('b', rows), target, [prior]);
    await expect(pair([excerpt])).resolves.toMatchObject([
      { title: '第1章.md', text, included: true, truncated: false, used: text.length },
    ]);
    await expect(pair([{ ...excerpt, truncated: true, characters: 12 }])).resolves.toMatchObject([
      { text, included: true, truncated: true, used: 12 },
    ]);
    await expect(pair([])).resolves.toMatchObject([{ text, included: false, truncated: false, used: 0 }]);
  });
  it('只允许清单明确列出的前文，同名正文也要逐本核实', async () => {
    const plain = entry('a'),
      studio = entry('b', [excerpt]);
    for (const files of [
      [target],
      [prior, prior],
      ['manuscript/../第1章.md'],
      ['manuscript/第10章.md'],
      ['research/一.md'],
    ])
      await expect(pairedChapters(plain, studio, target, files)).rejects.toThrow('前文章节');
    await expect(pairedChapters(plain, studio, target)).rejects.toThrow('清单外');
    await expect(pairedChapters(entry('a', [excerpt]), studio, target, [prior])).rejects.toThrow('通用组');
    await writeFile(join(root, 'a', prior), '另一个编号');
    await expect(pairedChapters(plain, studio, target, [prior])).rejects.toThrow('前文不同');
  });
  it('缺失或矛盾的材料记录不能证明输入可比', async () => {
    for (const studio of [
      entry('b', [], [prior]),
      entry('b', [excerpt, excerpt]),
      entry('b', [{ ...excerpt, hash: 'old' }]),
      entry('b', [{ ...excerpt, characters: 2 }]),
      entry('b', [{ ...excerpt, truncated: true, characters: -1 }]),
    ]) {
      await expect(pairedChapters(entry('a'), studio, target, [prior])).rejects.toThrow('材料版本');
    }
    const invalid = entry('a');
    invalid.run.startHashes[target] = 'other';
    await expect(pairedChapters(invalid, entry('b'), target, [prior])).rejects.toThrow('完整材料记录');
  });
  it('不会读入非正文、越界路径和链接的内容', async () => {
    const base = join(root, 'a');
    await link(join(base, prior), join(base, target));
    await symlink(join(root, 'b', prior), join(base, 'manuscript/link.md'));
    for (const path of [prior, target, 'manuscript/link.md', 'research/一.md', 'manuscript/../../b/' + prior])
      await expect(studyChapter(base, path)).rejects.toThrow();
  });
});
