import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm, readdir, readFile, writeFile, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImportService, splitChapters } from '../electron/main/import.js';
import { ProjectService } from '../electron/main/project.js';
import type { ImportPreview, ProjectCreateInput } from '../src/shared/types.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-import-'));
  roots.push(root);
  const folder = path.join(root, '旧稿');
  await mkdir(folder);
  const importer = new ImportService();
  const project = new ProjectService('import');
  const input = (preview: ImportPreview, split = false): ProjectCreateInput => ({
    root: path.join(root, '新作品'),
    title: '稿件',
    kind: 'novel',
    import: { id: preview.id, names: preview.files.map((file) => file.name), split },
  });
  return { root, folder, project, input, importer };
}
describe('导入旧稿', () => {
  it('跨卷自然章序，保留原稿和目录，继续位置落在最后有正文的一章', async () => {
    const { folder, project, input, importer } = await setup();
    const names = ['第二卷/第十章.TXT', '第一卷/第九章.md', '第二卷/第十一章.md'];
    for (const dir of ['第一卷', '第二卷']) await mkdir(path.join(folder, dir));
    for (const [i, name] of names.entries())
      await writeFile(
        path.join(folder, name),
        i === 2 ? '# 第十一章' : '# 标题\r\n\r\n第' + i + '个样本。\r\n'
      );
    await writeFile(path.join(folder, 'AGENTS.md'), '无关资料');
    const before = await readdir(folder, { recursive: true });
    const preview = await importer.inspect([folder]);
    expect(preview.files.map((f) => f.name)).toEqual([names[1], '第二卷/第十章.txt', names[2]]);
    const state = await project.create(input(preview), await importer.prepare(input(preview)));
    expect(state.continueCard.lastFile).toEqual('manuscript/第二卷/第十章.txt');
    expect(state.manuscriptStats.draftedChapterCount).toBe(2);
    expect(await readdir(folder, { recursive: true })).toEqual(before);
    expect((await project.readFile(state.continueCard.lastFile!)).content).toBe(
      await readFile(path.join(folder, names[0]), 'utf8')
    );
  });
  it('单文件拆章后按顺序拼接得到完全相同的字节，包括序及 CRLF', async () => {
    const { folder, project, input, importer } = await setup();
    const content = '前言\r\n第一章 来信\r\nA\r\n\r\n第2章 复信\r\nB。';
    const file = path.join(folder, '旧稿.txt');
    await writeFile(file, content);
    const preview = await importer.inspect([file]);
    expect(preview.parts).toHaveLength(2);
    const options = input(preview, true);
    const state = await project.create(options, await importer.prepare(options));
    const contents = await Promise.all(
      state.files.filter((file) => file.category === 'manuscript').map((file) => project.readFile(file.path))
    );
    expect(contents.map((file) => file.content).join('')).toBe(content);
    expect(splitChapters('第三章不是结尾。\n第四章也没写。')).toHaveLength(0);
  });
  it('忽略链接，列出错误编码，拒绝嵌套目的地、改动后的原件及伪造文件', async () => {
    const { folder, importer, input, root } = await setup();
    const original = path.join(folder, '原本.md');
    await writeFile(original, '一段文字。');
    await symlink(original, path.join(folder, '伪造.md'));
    await writeFile(path.join(folder, '乱码.txt'), Buffer.from([255, 255, 0]));
    const preview = await importer.inspect([folder]);
    expect(preview.files.length).toBe(1);
    expect(preview.warnings[0]).toContain('乱码');
    const options = input(preview);
    await symlink(folder, path.join(root, '别名'));
    await expect(importer.prepare({ ...options, root: path.join(root, '别名', '作品') })).rejects.toThrow(
      '原目录'
    );
    await expect(
      importer.prepare({ ...options, import: { ...options.import!, names: ['../别的.md'] } })
    ).rejects.toThrow();
    await writeFile(original, '变更。');
    await expect(importer.prepare(options)).rejects.toThrow('变化');
  });
});

it('选择上级时跳过独立作品、版本库和工作树，单独选择具体原稿仍能导入', async () => {
  const { folder, importer, input } = await setup();
  await writeFile(path.join(folder, '主稿.txt'), '本书的内容');
  for (const [index, marker] of ['.novel', '.git', '.git'].entries()) {
    const nested = path.join(folder, '独立' + index);
    await mkdir(path.join(nested, '深处'), { recursive: true });
    if (index === 2) await writeFile(path.join(nested, marker), 'gitdir: ignored');
    else await mkdir(path.join(nested, marker));
    await writeFile(path.join(nested, '深处', '正文.md'), '另一份独立书稿');
  }
  const preview = await importer.inspect([folder]);
  expect(preview.files.map((row) => row.name)).toEqual(['主稿.txt']);
  expect(preview.warnings.filter((row) => row.includes('独立作品'))).toHaveLength(3);
  expect((await importer.prepare(input(preview))).map((row) => row.content)).toEqual(['本书的内容']);
  const direct = await importer.inspect([path.join(folder, '独立0')]);
  expect(direct.files.map((row) => row.name)).toEqual(['深处/正文.md']);
});
it('目录在预览后变成独立作品，即使文字没变也不沿用上次选择', async () => {
  const { folder, importer, input } = await setup();
  const part = path.join(folder, '卷一');
  await mkdir(part);
  await writeFile(path.join(part, '甲.md'), '第一章');
  const preview = await importer.inspect([folder]);
  await mkdir(path.join(part, '.novel'));
  await expect(importer.prepare(input(preview))).rejects.toThrow('另一部作品');
});
it('只有子作品或非文本文件时不在上级目录初始化新书，也不允许在已有作品内部另建新书', async () => {
  const { folder, project, importer } = await setup();
  await writeFile(path.join(folder, '资料.dat'), '非稿件');
  await expect(project.open(folder)).rejects.toThrow('没有找到');
  const child = path.join(folder, '书');
  await project.create({ root: child, kind: 'novel', title: '子作品' });
  await expect(importer.inspectLooseDirectory(folder)).rejects.toThrow('子目录');
  expect((await readdir(folder)).sort()).toEqual(['书', '资料.dat'].sort());
  const target = path.join(child, 'manuscript', '新分卷', '书');
  await expect(project.create({ root: target, kind: 'novel', title: '不能嵌套' })).rejects.toThrow('已有作品');
  expect(await readdir(path.join(child, 'manuscript'))).not.toContain('新分卷');
});
it('项目内部新增独立作品的内容不会进入索引、搜索、修改范围或模型变化归因', async () => {
  const { folder, project } = await setup();
  await project.create({ root: folder, title: '测试', kind: 'novel' });
  const nested = path.join(folder, 'manuscript', '独立材料');
  await mkdir(path.join(nested, '.novel'), { recursive: true });
  const file = 'manuscript/独立材料/第一章.md';
  await writeFile(path.join(folder, file), '不应暴露的独立数据');
  const view = await project.state();
  expect(view.files.some((row) => row.path === file)).toBe(false);
  expect(view.dataWarnings.join('')).toContain('已跳过');
  expect(await project.search('不应暴露')).toEqual([]);
  expect(await project.changeSnapshot()).not.toHaveProperty(file);
  await expect(project.readFile(file)).rejects.toThrow('另一部作品');
  await expect(project.writeFile(file, '改动')).rejects.toThrow('另一部作品');
  expect(await readFile(path.join(folder, file), 'utf8')).toBe('不应暴露的独立数据');
});

it('旧稿必须按预览显式选定读法，不能凭可解码就导入，校验原始字节', async () => {
  const { folder, importer, input, project } = await setup();
  const file = path.join(folder, '旧稿.txt');
  const original = Buffer.from(
    'b5dad2bbd5c220d6d0cec40d0ad6d0cec40d0ab5dab6fed5c220d6d0cec40d0ad6d0cec4',
    'hex'
  );
  await writeFile(file, original);
  const preview = await importer.inspect([file]);
  const readings = preview.files[0].readings!;
  expect(readings).toHaveLength(2);
  expect(readings[0]).toMatchObject({ encoding: 'gb18030', sample: '第一章 中文 中文 第二章 中文 中文' });
  expect(readings[0].parts).toHaveLength(2);
  expect(readings[1].parts).toHaveLength(0);
  const options = input(preview, true);
  await expect(importer.prepare(options)).rejects.toThrow('核对旧稿');
  options.import!.conversions = { '旧稿.txt': 'utf-16be' };
  await expect(importer.prepare(options)).rejects.toThrow('核对旧稿');
  options.import!.conversions = { '旧稿.txt': 'big5' };
  await expect(importer.prepare(options)).rejects.toThrow('无法拆章');
  options.import!.conversions = { '旧稿.txt': 'gb18030' };
  const state = await project.create(options, await importer.prepare(options));
  expect(state.manuscriptStats.draftedChapterCount).toBe(2);
  const chapters = await Promise.all(
    state.files.filter((f) => f.category === 'manuscript').map((f) => project.readFile(f.path))
  );
  expect(chapters.map((f) => f.content).join('')).toBe('第一章 中文\r\n中文\r\n第二章 中文\r\n中文');
  expect(await readFile(file)).toEqual(original);
  await writeFile(file, Buffer.from('d6d0cec4', 'hex'));
  await expect(importer.prepare(options)).rejects.toThrow('变化');
});

it('Big5 和带标记的 UTF-16 可混合复制，首行章题、换行和标记留在原书，原生 UTF-8 不能指定其他读法', async () => {
  const { folder, importer, input } = await setup();
  const names = ['甲.txt', '乙.txt', '丙.txt', '丁.txt'];
  const content = '\ufeff第一章 晚饭\r\n字。\r\n第二章 以后\r\n夜。';
  const original = [
    Buffer.from('b2c4a440b3b920a4a4a4e5', 'hex'),
    Buffer.from(content, 'utf16le'),
    Buffer.from(content, 'utf16le').swap16(),
    Buffer.from('原件。'),
  ];
  for (const [i, name] of names.entries()) await writeFile(path.join(folder, name), original[i]);
  const preview = await importer.inspect([folder]);
  const readings = preview.files.find(file=>file.name==='甲.txt')!.readings!;
  expect(readings[0]).toMatchObject({encoding:'big5',sample:'第一章 中文'});
  expect(readings.map(row=>row.encoding)).toContain('gb18030');
  const options = input(preview);
  options.import!.conversions = { '甲.txt': 'big5', '乙.txt': 'utf-16le', '丙.txt': 'utf-16be' };
  const files = await importer.prepare(options);
  for (const [i, name] of names.entries()) {
    expect(files.find((item) => item.path === name)?.content).toBe(
      ['第一章 中文', content, content, '原件。'][i]
    );
    expect(await readFile(path.join(folder, name))).toEqual(original[i]);
  }
  options.import!.conversions['丁.txt'] = 'gb18030';
  await expect(importer.prepare(options)).rejects.toThrow('核对旧稿');
  expect(splitChapters(content)).toHaveLength(2);
  expect(
    splitChapters(content)
      .map((row) => row.content)
      .join('')
  ).toBe(content);
});
