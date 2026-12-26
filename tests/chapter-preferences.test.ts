import { afterEach, beforeEach, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile, truncate } from 'node:fs/promises';
import { ProjectService } from '../electron/main/project';
import { ProjectTrashStore } from '../electron/main/trash';
import { AuthorProfileStore } from '../electron/main/profile';
import { ContextAssembler } from '../electron/main/context';
import { prepareAuthorMaterials } from '../electron/main/agents/author-materials';
import type { ContextPack } from '../src/shared/types';
import { readingFixture } from './reading-fixture';
import { authorGuidance } from '../electron/main/author-guidance';

const one = 'manuscript/第一章.md',
  two = 'manuscript/第二章.md',
  moved = 'manuscript/卷一/开门.md';
const local = '徒弟只用手语',
  common = '叙事用过去时';
let project: ProjectService, profile: AuthorProfileStore, dir: string, trash: ProjectTrashStore;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'chapter-rule-'));
  project = new ProjectService('chapter-test');
  await project.create({ root: path.join(dir, 'book'), kind: 'novel', title: '偏好范围' });
  await project.writeFile(one, '测试第一段。');
  await project.writeFile(two, '测试第二段。', undefined, true);
  profile = new AuthorProfileStore(dir, project);
  trash = new ProjectTrashStore(dir, project);
});
afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});
const setLocal = (chapterKey: string = one) =>
  profile.upsert({ category: 'voice', status: 'confirmed', chapterKey, text: local });
const target = (file: string) => ({
  filePath: file,
  role: 'writer' as const,
  task: '续写',
  writePaths: [file],
  readPaths: [file === one ? two : one],
});
it('同文可分给两个人。限定章节和人物要同时生效，停用后不借用另一个人的依据', async () => {
  const text = '跟生人生气，只说半句话。';
  const item = { focus: 'person' as const, text, category: 'voice' as const, status: 'confirmed' as const };
  await profile.upsert({ ...item, person: '甲', evidence: ['这项依据不用发给写手'] });
  const both = await profile.upsert({ ...item, person: '乙', chapterKey: one });
  expect(both.schemaVersion).toBe(3);
  expect(both.rules).toHaveLength(2);
  const joint = JSON.parse(await rules(one)).authorProfileSnapshot;
  expect(joint.voice).toContain('不必让这个人物出场');
  expect(joint.rules.map((r: { onlyFor: string }) => r.onlyFor)).toEqual(['甲', '乙']);
  expect(joint.rules[1].filePath).toBe(one);
  expect(await rules(two)).not.toContain('这项依据');
  expect(await rules(two)).not.toContain('乙');
  const first = both.rules.find((row) => row.person === '甲')!;
  const saved = await profile.upsert({ id: first.id, updatedAt: first.updatedAt, status: 'rejected' });
  expect(saved.rules.find((row) => row.id === first.id)?.person).toBe('甲');
  expect(await rules(two)).toBe('');
  expect(await rules(one)).toContain('乙');
  const next = saved.rules.find((row) => row.id === first.id)!;
  await profile.upsert({ id: next.id, updatedAt: next.updatedAt, status: 'confirmed' });
  expect(await rules(two)).toContain('甲');
  await expect(profile.upsert({ ...item, person: '甲' })).rejects.toThrow('已经有');
});
it('导出仅保留人物限定，导入待选原文不得自动用于另一部。长期审美也须本人确认', async () => {
  const saved = await profile.upsert({ focus: 'person', person: '留在原书的人', text: local, status: 'confirmed' });
  await profile.upsert({ focus: 'taste', text: common, status: 'confirmed' });
  expect(await rules(one)).toContain('authorTaste');
  const dest = path.join(dir, 'portable.json');
  await profile.exportFile(dest);
  const shared = await readFile(dest, 'utf8');
  expect(shared).not.toContain('留在原书的人');
  expect(shared).not.toContain(saved.rules[0].id);
  await project.create({ root: path.join(dir, 'another'), kind: 'novel', title: '另一部' });
  expect((await profile.get()).rules).toHaveLength(0);
  const imported = await profile.importFile(dest);
  expect(imported.rules.map((r) => r.status)).toEqual(['candidate','candidate']);
  expect(authorGuidance(project.activeManifest).content).toBe('');
  const actor = imported.rules.find((r) => r.focus === 'person')!;
  const use = { id: actor.id, updatedAt: actor.updatedAt, status: 'confirmed' as const };
  await expect(profile.upsert(use)).rejects.toThrow('指明');
  await profile.upsert({ ...use, person: '新人物' });
  const content = authorGuidance(project.activeManifest).content;
  expect(content).toContain('新人物');
  expect(content).not.toContain(common);
});
it('不把损坏的人物范围或单章偏好当成长期审美', async () => {
  const base = { text: common, status: 'confirmed' as const };
  for (const person of ['', ' ', '甲\n乙', '甲'.repeat(81), undefined]) {
    await expect(profile.upsert({ ...base, focus: 'person', person })).rejects.toThrow('指明');
  }
  await expect(profile.upsert({ ...base, person: '人' })).rejects.toThrow('对象');
  await expect(profile.upsert({ ...base, focus: 'taste', chapterKey: two })).rejects.toThrow(/单章|章节/);
  const saved = await profile.upsert({ ...base, focus: 'person', person: '姐姐' });
  const dest = path.join(dir, 'old.json');
  await writeFile(dest, JSON.stringify({ ...saved, schemaVersion: 2 }));
  await expect(profile.importFile(dest)).rejects.toThrow('规则');
  expect((await profile.get()).rules).toEqual(saved.rules);
});
it('角色范围随改名改变材料版本，复用同一句也不能合并不同人物', async () => {
  const item = { focus: 'person' as const, text: common, status: 'confirmed' as const };
  const first = await profile.upsert({ ...item, person: '掌柜' });
  const prepared = await prepareAuthorMaterials(project, { ...target(one), content: '测试第一段。' });
  const row = first.rules[0];
  const changed = await profile.upsert({ id: row.id, updatedAt: row.updatedAt, person: '伙计' });
  await expect(prepared.checkMaterials!()).rejects.toThrow(/发生变化|已有变化/);
  expect(changed.rules[0].focus).toBe('person');
  await profile.upsert({ ...item, person: '掌柜' });
  expect((await profile.get()).rules.map((rule) => rule.person).sort()).toEqual(['伙计', '掌柜'].sort());
  await expect(profile.upsert({ id: row.id, updatedAt: changed.rules[0].updatedAt, person: '掌柜' }))
    .rejects.toThrow('已经有');
});
function material(pack: ContextPack) {
  return pack.items.find((item) => item.kind === 'author-profile' && item.included);
}
async function rules(file: string) {
  return (
    material(
      await new ContextAssembler(project).build({
        ...target(file),
        content: (await project.readFile(file)).content,
      })
    )?.content ?? ''
  );
}
it('只在该章生效。参考不扩大范围，主读连审注明适用章。未指定章节时仅用整部规则', async () => {
  await profile.upsert({ category: 'voice', status: 'confirmed', text: common });
  await setLocal();
  expect(await rules(one)).toContain(local);
  expect(await rules(two)).not.toContain(local);
  expect(await rules(two)).toContain(common);
  expect(authorGuidance(project.activeManifest).content).not.toContain(local);
  const read = async (chapters: string[]) =>
    material(
      await new ContextAssembler(project, { chapters }).build({ filePath: two, role: 'observer', task: '精读' })
    )!.content;
  expect(await read([two])).not.toContain(local);
  const joint = await read([two, one]);
  expect(JSON.parse(joint).authorProfileSnapshot.rules).toContainEqual({
    category: 'voice',
    text: local,
    status: 'confirmed',
    filePath: one,
  });
  await expect(setLocal('canon/风格.md')).rejects.toThrow(/范围|章节/);
});
it('换名、旧名复用、移入回收站又移回，规则随原章走。新建同名章不能借用旧规则', async () => {
  await setLocal();
  await project.moveFile(one, moved);
  await project.writeFile(one, '旧名另作新稿。', undefined, true);
  expect(await rules(one)).not.toContain(local);
  expect(await rules(moved)).toContain(local);
  const removed = await trash.trash('chapter', moved, '开门');
  await project.writeFile(moved, '另一份稿。', undefined, true);
  expect(await rules(moved)).not.toContain(local);
  await project.moveFile(moved, 'manuscript/另一个开门.md');
  await trash.restore(removed.entry.id);
  await project.open(path.join(dir, 'book'));
  expect(await rules(moved)).toContain(local);
  expect(await rules(one)).not.toContain(local);
  expect(await rules('manuscript/另一个开门.md')).not.toContain(local);
});
it('正在写另一章时更改局部规则不打断它。本章增加、移除或改变规则时旧依据不能交付', async () => {
  const prepare = async (file: string) =>
    prepareAuthorMaterials(project, { ...target(file), content: (await project.readFile(file)).content });
  const a = await prepare(one),
    b = await prepare(two);
  const saved = await setLocal();
  await expect(a.checkMaterials!()).rejects.toThrow(/发生变化|已有变化/);
  await expect(b.checkMaterials!()).resolves.toBeUndefined();
  const later = await prepare(one);
  const row = saved.rules[0];
  await profile.upsert({ id: row.id, updatedAt: row.updatedAt, chapterKey: '' });
  await expect(later.checkMaterials!()).rejects.toThrow(/发生变化|已有变化/);
  expect(await rules(two)).toContain(local);
});
it('偏好导出不附来源章标识。另一部导入为待选项，原来只适用于单章的偏好须重新指定范围', async () => {
  const saved = await setLocal();
  const dest = path.join(dir, 'export.json');
  await profile.exportFile(dest);
  const shared = await readFile(dest, 'utf8');
  expect(shared).not.toContain(one);
  expect(shared).not.toContain(saved.rules[0].id);
  await project.create({ root: path.join(dir, 'another'), kind: 'novel', title: '另一部' });
  const next = await profile.importFile(dest);
  const item = next.rules[0];
  expect(item.status).toBe('candidate');
  expect(item.chapterKey).toBeTruthy();
  await expect(profile.upsert({ id: item.id, updatedAt: item.updatedAt, status: 'confirmed' })).rejects.toThrow(
    /范围|章节/
  );
  expect(authorGuidance(project.activeManifest).content).not.toContain(local);
});

it('已读报告只核对主读章用过的偏好，作参考的另一章换规则不导致误报', async () => {
  await profile.upsert({ category: 'voice', text: common, status: 'confirmed' });
  const first = await setLocal();
  const original = first.rules.find((row) => row.chapterKey === one)!;
  const source = await project.readFile(one),
    ref = await project.readFile(two);
  const pack = await new ContextAssembler(project, { chapters: [one] }).build({
    filePath: one,
    role: 'observer',
    task: '精读',
  });
  const used = material(pack)!;
  expect(used.content).toContain(local);
  const report = readingFixture([one], source.hash, '测试第一段。');
  report.createdAt = report.completedAt = new Date().toISOString();
  report.sources.push({ filePath: two, hash: ref.hash, referenceOnly: true });
  await project.eventStore.append(
    'agent.task',
    {
      id: 'reader',
      role: 'observer',
      state: 'completed',
      adapterId: 'codex',
      objective: '精读',
      materialSummary: [
        { title: used.title, source: used.source, hash: used.hash, characters: used.content.length },
      ],
      startedAt: report.createdAt,
      endedAt: report.completedAt,
      workId: 'work-1',
      changedFiles: [],
      scope: [one, two],
      startHashes: {},
      completionCriteria: [],
    },
    'agent'
  );
  await project.eventStore.append('review.report', { ...report }, 'observer');
  const current = async () => (await project.state()).reviews![0];
  expect(await current()).toMatchObject({ status: 'clear', stale: false });
  expect((await current()).changedMaterials).toBeUndefined();
  await setLocal(two);
  expect((await current()).changedMaterials).toBeUndefined();
  await profile.upsert({ id: original.id, updatedAt: original.updatedAt, text: '改为写在纸上。' });
  expect((await current()).changedMaterials).toEqual(['.novel/manifest.json']);
  await project.open(path.join(dir, 'book'));
  expect((await current()).changedMaterials).toEqual(['.novel/manifest.json']);
});
it('损坏的字节不能悄悄改成替代字符后导入为另一条偏好', async () => {
  const saved = await setLocal();
  const dest = path.join(dir, 'damaged.json');
  const bytes = Buffer.from(JSON.stringify(saved));
  bytes[bytes.indexOf(local)] = 0xff;
  await writeFile(dest, bytes);
  await expect(profile.importFile(dest)).rejects.toThrow(/编码|UTF-8|完整/);
  expect((await profile.get()).rules).toEqual(saved.rules);
});
it('无法识别的档案版本和异常大的导入都保留当前偏好', async () => {
  const saved = await setLocal();
  const dest = path.join(dir, 'unknown.json');
  await writeFile(dest, JSON.stringify({ ...saved, schemaVersion: 'next' }));
  await expect(profile.importFile(dest)).rejects.toThrow(/版本/);
  await truncate(dest, 32 * 1024 * 1024);
  await expect(profile.importFile(dest)).rejects.toThrow(/过大/);
  expect((await profile.get()).rules).toEqual(saved.rules);
});
