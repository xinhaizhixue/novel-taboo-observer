import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectService } from '../electron/main/project.js';
import { ProjectTrashStore } from '../electron/main/trash.js';
import { RecoveryStore } from '../electron/main/recovery.js';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup() {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-safety-'));
  roots.push(temp);
  const root = path.join(temp, 'book');
  const project = new ProjectService('safety');
  await project.create({ root, title: '回归测试', kind: 'series' });
  return { root, temp, project, trash: new ProjectTrashStore(temp, project) };
}

describe('作品与原稿边界', () => {
  it('移走中间部后添加、恢复、再移走末部，都不复用原目录', async () => {
    const { project, trash, root } = await setup();
    const second = (await project.addWork('乙')).manifest.works[1];
    const third = (await project.addWork('丙')).manifest.works[2];
    const file = third.manuscriptRoot + '/第一章.md';
    await project.writeFile(file, '必须保留的内容');
    const removed = await trash.trash('work', second.manuscriptRoot, second.title);
    const fourth = (await project.addWork('丁')).manifest.works.at(-1)!;
    await expect(project.readFile(file)).rejects.toThrow(/当前作品/);
    expect(await readFile(path.join(root,file),'utf8')).toBe('必须保留的内容');
    expect(fourth.manuscriptRoot).not.toBe(third.manuscriptRoot);
    await trash.restore(removed.entry.id);
    const removedAgain = await trash.trash('work', fourth.manuscriptRoot, fourth.title);
    await project.open(root);
    const fifth = (await project.addWork('戊')).manifest.works.at(-1)!;
    expect(fifth.manuscriptRoot).not.toBe(fourth.manuscriptRoot);
    await trash.restore(removedAgain.entry.id);
    expect(new Set(project.activeManifest.works.map((w) => w.manuscriptRoot)).size).toBe(5);
  });

  it('并发添加不碰清单外的目录，重开保留两个新增条目', async () => {
    const { project, root } = await setup();
    const stray = 'manuscript/work-2/第一章.md';
    await mkdir(path.dirname(path.join(root, stray)), {recursive:true});
    await writeFile(path.join(root, stray), '保留');
    await expect(project.readFile(stray)).rejects.toThrow(/当前作品/);
    await expect(project.writeFile(stray,'意外覆盖')).rejects.toThrow(/当前作品/);
    await expect(project.hashFiles([stray])).rejects.toThrow(/当前作品/);
    await Promise.all([project.addWork('乙'), project.addWork('丙')]);
    expect(await readFile(path.join(root, stray),'utf8')).toBe('保留');
    const state = await new ProjectService('other').open(root);
    expect(state.manifest.works.map((w) => w.title)).toEqual(['回归测试', '乙', '丙']);
    expect(new Set(state.manifest.works.map((w) => w.manuscriptRoot)).size).toBe(3);
  });

  it('打开清单拒绝冲突目录和路径型项目编号，避免写入恢复目录以外', async () => {
    const { project, root } = await setup();
    const file = path.join(root, '.novel/manifest.json');
    const m = project.activeManifest;
    for (const extra of [{ projectId: '../bad' }, { works: [...m.works, { ...m.works[0], id: 'second' }] }]) {
      await writeFile(file, JSON.stringify({ ...m, ...extra }));
      await expect(new ProjectService('other').open(root)).rejects.toThrow(/清单/);
    }
  });

  it('链接不会出现在搜索中，也不能间接读写到作品以外', async () => {
    const { project, root, temp } = await setup();
    const outside = path.join(temp, 'elsewhere');
    await mkdir(outside);
    await writeFile(path.join(outside, '稿.md'), '外部文件');
    await symlink(outside, path.join(root, 'planning/link'), 'dir');
    await expect(project.readFile('planning/link/稿.md')).rejects.toThrow(/链接/);
    await expect(project.writeFile('planning/link/稿.md', '覆盖')).rejects.toThrow(/链接/);
    expect(await project.search('外部文件')).toHaveLength(0);
    expect(await readFile(path.join(outside, '稿.md'), 'utf8')).toBe('外部文件');
  });

  it('同一基础版本并发保存，只有一份成功。外部删除不会被定时保存静默复活', async () => {
    const { project, root } = await setup();
    const file = 'manuscript/work-1/第一章.md';
    const before = await project.readFile(file);
    const results = await Promise.all(['一','二'].map(value => project.writeFile(file, value, before.hash)));
    expect(results.filter((r) => 'conflict' in r && r.conflict)).toHaveLength(1);
    const latest = await project.readFile(file);
    await rm(path.join(root, file));
    expect(await project.writeFile(file, '三', latest.hash)).toMatchObject({ conflict: { actualHash: 'missing' } });
    await expect(project.readFile(file)).rejects.toThrow();
  });

  it('同名并发建章不覆盖', async () => {
    const { project } = await setup();
    const file = 'manuscript/work-1/新章.md';
    const settled = await Promise.allSettled(['一','二'].map(value => project.writeFile(file, value, undefined, true)));
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('多个恢复点同时落盘，索引与内容都完整', async () => {
    const { temp } = await setup();
    const recovery = new RecoveryStore(temp, async () => DEFAULT_SETTINGS);
    await Promise.all(Array.from({length: 6}, (_,i) => recovery.create('demo',i+'.md','版本'+i,'before-writer')));
    const list = await recovery.list('demo');
    expect(list).toHaveLength(6);
    for (const point of list) expect((await recovery.restore('demo', point.id)).content).toBe('版本'+point.path.split('.')[0]);
  });
});

it.each(['开\0头','字\ud800后','文\udc00尾'])('不能回读的字符必须在替换原文件前拦下。保留原字节、时间和可读状态 %#',async bad=>{
  const {project,root}=await setup();
  const file='manuscript/work-1/第一章.md';
  const original='\ufeff# 𠮷\r\n\r\n　写作🕊️\n';
  await project.writeFile(file,original);
  const before=await project.readFile(file);
  await expect(project.writeFile(file,bad,before.hash)).rejects.toThrow(/异常字符/);
  expect(await readFile(path.join(root,file),'utf8')).toBe(original);
  expect(await project.readFile(file)).toEqual(before);
  await expect(project.writeFile('planning/临时.md',bad,undefined,true)).rejects.toThrow(/异常字符/);
  await expect(project.readFile('planning/临时.md')).rejects.toMatchObject({code:'ENOENT'});
});
it('备份不能把半个字改成替代字符后提示已保留。正确的扩展字可完整恢复',async ()=>{
  const {temp}=await setup();
  const recovery=new RecoveryStore(temp,async()=>DEFAULT_SETTINGS);
  await recovery.create('demo','a.md','𠮷字','merge-interrupted');
  const [before]=await recovery.list('demo');
  await expect(recovery.create('demo','a.md','\ud800字','merge-interrupted')).rejects.toThrow(/异常字符/);
  expect(await recovery.list('demo')).toHaveLength(1);
  expect((await recovery.restore('demo',before.id)).content).toBe('𠮷字');
});
it('批量落稿开始前验证每份文字。不让后章的坏字符导致先写后退或一章无法重开',async()=>{
  const {project}=await setup();
  const a=await project.readFile('manuscript/work-1/第一章.md');
  const second='manuscript/work-1/第二章.md';
  await project.writeFile(second,'第二',undefined,true);
  const b=await project.readFile(second);
  const edits=[a,b].map(({path,hash,content},i)=>({path,hash,before:content,after:i?'坏\0稿':'好稿'}));
  await expect(project.publishDelivery('cn',edits,()=>{})).rejects.toThrow(/异常字符/);
  expect(await project.readFile(a.path)).toEqual(a);
  expect(await project.readFile(b.path)).toEqual(b);
});
