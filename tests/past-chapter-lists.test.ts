import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ContextAssembler } from '../electron/main/context';
import { ProjectService } from '../electron/main/project';
import { addAuthorContextNote, setContextItemIncluded } from '../src/lib/context-pack';
import { catalogMaterials } from '../electron/main/material-catalogue';
import { allocateMaterials, materialPreview } from '../electron/main/material-budget';
import { listedChapters, materialSignals } from '../electron/main/materials';
import { hashText } from '../electron/main/utils';
import type { ContextRequest, ProjectFile } from '../src/shared/types';

const chapter = (n: number) => 'manuscript/第' + n + '章.md';
const reference = 'canon/核对.md';
const list = '先翻第二、六、八章。';

async function collect(options: {
  input?: Partial<ContextRequest>;
  reference?: string;
  approved?: boolean;
  note?: string;
  exclude?: string;
  duplicate?: boolean;
  budget?: number;
} = {}) {
  const text = new Map(Array.from({ length: 24 }, (_, i) => [
    chapter(i + 1), i === 20 ? '# 待续' : '样本' + (i + 1) + '。' + '甲乙丙丁'.repeat(476),
  ]));
  if (options.duplicate) text.set('manuscript/第6章 副本.md', '同号。');
  const input: ContextRequest = {
    task: '接下来。', filePath: chapter(21), content: text.get(chapter(21)),
    role: 'writer', mode: 'continue', ...options.input,
  };
  if (options.reference) text.set(reference, options.reference);
  const files = [...text].map(([path, content]) => ({
    path, category: path.split('/')[0], hash: hashText(content), bodyCharacters: content.length,
  })) as ProjectFile[];
  const manual = new Map<string, boolean>();
  if (options.exclude) manual.set(options.exclude.split('/')[0] + ':' + options.exclude, false);
  const { match, firstOccurrence } = materialSignals(input, [], input.content!);
  const inspected: string[] = [];
  const result = await catalogMaterials({
    project: { indexedText: async (file) => {
      inspected.push(file.path);
      return { hash: file.hash!, content: text.get(file.path)!, revision: 'test' };
    } },
    files, input, writes: new Set([chapter(21)]), reads: new Set(options.approved ? [reference] : []),
    manual, match, firstOccurrence, authorNotes: options.note ? [options.note] : [],
  });
  const candidates = result.documents;
  const budget = options.budget ?? 14_000;
  const { available, used } = allocateMaterials({ candidates, budget, manual, relevantFacts: [] });
  expect(used).toBeLessThanOrEqual(budget);
  const sent = materialPreview(candidates, available).filter((c) => c.included);
  const listed = sent.filter((c) => c.retrieval === 'named').map((c) => c.source);
  return { listed, inspected, sent };
}

it('续写能读懂本轮点名的分散章号，保留紧邻前章和材料上限', async () => {
  const byTask = await collect({ input: { task: '接下来。回看第２、６、８章。' } });
  const byNote = await collect({ note: list });
  for (const { sent, listed } of [byTask, byNote]) {
    expect(listed.sort()).toEqual([2, 6, 8].map(chapter));
    expect(sent.find((r) => r.source === chapter(20))?.retrieval).toBe('previous');
    expect(sent.find((r) => r.source === chapter(2))?.hash).toBe(hashText('样本2。' + '甲乙丙丁'.repeat(476)));
  }
});

it('只用本轮指定且装得下的参考里的章号，不靠原文、引语、否定、注释或未指定的资料', async () => {
  const yes = await collect({ reference: list, approved: true });
  expect(yes.listed.sort()).toEqual([2, 6, 8].map(chapter));
  expect(yes.sent.find((r) => r.source === chapter(6))?.reason).toContain('核对.md');
  for (const options of [
    { reference: list }, { reference: list, approved: true, exclude: reference },
    { reference: list + '丁'.repeat(16_000), approved: true },
    { input: { content: list } }, { note: '前文有人说“' + list + '”' },
    { note: '不要' + list }, { note: '<!--' + list + '-->' },
    { note: list, input: { role: 'observer' as const } },
    { note: list, input: { mode: 'polish' as const } },
    { note: list, input: { onlyChapter: true } },
  ]) expect((await collect(options)).listed).toEqual([]);
});

it('分散的章号不会解开排除、重号或后文', async () => {
  const a = await collect({ reference: list, approved: true, exclude: chapter(2), duplicate: true });
  expect(a.listed).toEqual([chapter(8)]);
  const b = await collect({ reference: '请查第六、二十二、二十三章。', approved: true });
  expect(b.listed).toEqual([chapter(6)]);
  expect(b.inspected).not.toContain(chapter(22));
  expect(b.inspected).not.toContain(chapter(23));
});

it('分开识别几处旧章，单章和范围仍走原来的识别，不从否定或引语截取', () => {
  expect([...listedChapters('分别对照第二十、三十和四十二回。')]).toEqual([20, 30, 42]);
  expect([...listedChapters('不要去查第二、第八章。请参考第３、12章。')]).toEqual([3, 12]);
  expect([...listedChapters('先读第二章再核对第五到第十章。')]).toEqual([]);
  expect([...listedChapters('“查第二、五章”不合适，别回看第2、4章。')]).toEqual([]);
  expect([...listedChapters('不用查第二、五章，不可以参考第三、七章。')]).toEqual([]);
  expect([...listedChapters('读第一、二章。回看第三、六回。')]).toEqual([1, 2, 3]);
});

it('补充开关、已看过的预览和本机文件版本与实际选材一致', async () => {
  const root = await mkdtemp(join(tmpdir(), 'previous-chapter-list-'));
  try {
    const project = new ProjectService('previous-lists');
    await project.create({ root, title: '章号测试', kind: 'novel' });
    for (let i = 1; i <= 16; i++) await project.writeFile(chapter(i), i === 16 ? '# 标题' : '编号' + i + '。甲'.repeat(760));
    const builder = new ContextAssembler(project);
    const request: ContextRequest = {
      role: 'writer', task: '接下来。', mode: 'continue', writePaths: [chapter(16)],
      content: '# 标题', filePath: chapter(16), budget: 16_000,
    };
    const empty = await builder.build(request);
    const withNote = addAuthorContextNote(empty, list, 'extra').pack;
    const enabled = await builder.build(request, withNote);
    const two = enabled.items.find((x) => x.source === chapter(2))!;
    expect(two).toMatchObject({ included: true, retrieval: 'named' });
    expect(two).not.toHaveProperty('listedBy');
    const disabled = setContextItemIncluded(withNote, 'extra', false).pack;
    expect((await builder.build(request, disabled)).items.some((x) => x.retrieval === 'named')).toBe(false);
    const frozen = await builder.build(request, { ...enabled, previewed: true });
    expect(frozen.inputHash).toBe(enabled.inputHash);
    const excluded = setContextItemIncluded(frozen, frozen.items.find((x) => x.source === chapter(2))!.id, false);
    expect(excluded.error).toBeUndefined();
    const reread = await builder.build(request, { ...excluded.pack, previewed: true });
    expect(reread.items.filter((x) => x.included).map((x) => x.source)).toEqual(
      frozen.items.filter((x) => x.included && x.source !== chapter(2)).map((x) => x.source)
    );
    await project.writeFile(chapter(2), '改过的测试内容。');
    const changed = await builder.build(request, withNote);
    expect(changed.inputHash).not.toEqual(enabled.inputHash);
    expect(changed.items.find((x) => x.source === chapter(2))?.hash).toBe(hashText('改过的测试内容。'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
