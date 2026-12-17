import { ProjectService } from '../electron/main/project.js';
import { mkdtemp, rm, readFile, writeFile, symlink, rename, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthorProfileStore } from '../electron/main/profile.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('独立作者档案', () => {
  it('候选需显式确认，并可导出后在另一台实例导入', async () => {
    const firstRoot = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-profile-a-'));
    const secondRoot = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-profile-b-'));
    roots.push(firstRoot, secondRoot);
    const first = new AuthorProfileStore(firstRoot);
    let profile = await first.upsert({ category: 'voice', text: '紧张场景减少解释性独白', status: 'candidate', evidence: ['反馈 A', '反馈 B'] });
    expect(profile.rules[0].status).toBe('candidate');
    profile = await first.upsert({ id: profile.rules[0].id, status: 'confirmed' });
    const exported = path.join(firstRoot, 'export.json');
    await first.exportFile(exported);
    const imported = await new AuthorProfileStore(secondRoot).importFile(exported);
    expect(imported.id).toBe(profile.id);
    expect(imported.rules[0]).toMatchObject({ status: 'confirmed', text: '紧张场景减少解释性独白' });
  });

  it('空白本机档案会恢复仓库快照，并支持编辑后删除', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-profile-snapshot-'));
    roots.push(root);
    const store = new AuthorProfileStore(root);
    await store.get();
    const snapshot = JSON.stringify({ schemaVersion: 1, id: 'author-from-repo', name: '仓库作者', updatedAt: '2026-08-24T00:00:00.000Z', rules: [{ id: 'style-repo', category: 'voice', text: '规则通过动作呈现', status: 'confirmed', evidence: ['第一章', '第二章'], createdAt: '2026-08-24T00:00:00.000Z', updatedAt: '2026-08-24T00:00:00.000Z' }] });
    let profile = await store.importSnapshot(snapshot);
    expect(profile.rules).toHaveLength(1);
    profile = await store.upsert({ id: 'style-repo', text: '规则通过动作、代价与选择呈现' });
    expect(profile.rules[0].text).toContain('代价');
    profile = await store.remove('style-repo');
    expect(profile.rules).toHaveLength(0);
  });

  it('记忆整理员复用完全相同规则时保留ID和作者状态，并合并新旧证据', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-profile-dedupe-'));
    roots.push(root);
    const store = new AuthorProfileStore(root);
    let profile = await store.upsert({ category: 'voice', text: '规则通过动作与代价呈现', status: 'confirmed', evidence: ['第一章证据', '第二章证据'] });
    const id = profile.rules[0].id;
    profile = await store.upsert({ category: 'voice', text: '规则通过动作与代价呈现', status: 'candidate', evidence: ['第三章证据', '第二章证据'] });
    expect(profile.rules).toHaveLength(1);
    expect(profile.rules[0]).toMatchObject({ id, status: 'confirmed', evidence: ['第一章证据', '第二章证据', '第三章证据'] });
  });

  it('导入旧快照时只归并类别和文本完全相同且无作者状态冲突的重复项', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-profile-migration-'));
    roots.push(root);
    const store = new AuthorProfileStore(root);
    const shared = { category: 'improvement' as const, text: '关键数字必须可复算', createdAt: '2026-08-20T00:00:00.000Z' };
    const snapshot = JSON.stringify({ schemaVersion: 1, id: 'author-duplicate', name: '仓库作者', updatedAt: '2026-08-29T00:00:00.000Z', rules: [
      { ...shared, id: 'style-confirmed', status: 'confirmed', evidence: ['旧证据'], updatedAt: '2026-08-20T00:00:00.000Z' },
      { ...shared, id: 'style-candidate', status: 'candidate', evidence: ['新证据'], updatedAt: '2026-08-29T00:00:00.000Z' }
    ] });
    const profile = await store.importSnapshot(snapshot);
    expect(profile.rules).toHaveLength(1);
    expect(profile.rules[0]).toMatchObject({ id: 'style-confirmed', status: 'confirmed', evidence: ['旧证据', '新证据'] });
  });
});

async function bookProfile(){
  const base=await mkdtemp(path.join(os.tmpdir(),'author-rules-'));
  roots.push(base);
  const project=new ProjectService('rules');
  const root=path.join(base,'project');
  await project.create({title:'测试项目',root,kind:'series'});
  const profile=new AuthorProfileStore(base,project);
  const original=await profile.upsert({category:'voice',text:'本书称呼',status:'confirmed',evidence:['隐私原句']});
  const rule=original.rules[0];
  await profile.upsert({category:'improvement',text:'暂未采用',status:'candidate',evidence:['其他资料']});
  await profile.upsert({category:'boundary',text:'已停用规则',status:'rejected'});
  return {base,root,profile,project,rule};
}

it('作品导出默认只有已采用的偏好，证据需要明确选择。其他作品导入后须重新确认',async()=>{
  const {base,profile,project,rule}=await bookProfile();
  const target=path.join(base,'风格.json');
  await profile.exportFile(target);
  const raw=await readFile(target,'utf8');
  expect(raw).not.toMatch(/隐私原句|暂未采用|已停用规则|测试项目|其他资料/);
  expect(JSON.parse(raw).rules).toEqual([expect.objectContaining({text:'本书称呼',evidence:[]})]);
  const explicit=path.join(base,'带依据.json');
  await profile.exportFile(explicit,{selected:[{id:rule.id,updatedAt:rule.updatedAt}],includeEvidence:true});
  expect(await readFile(explicit,'utf8')).toContain('隐私原句');
  await project.addWork('另一部');
  const imported=await profile.importFile(explicit);
  expect(imported.rules).toHaveLength(1);
  expect(imported.rules[0].status).toBe('candidate');
  expect(JSON.stringify(imported)).not.toContain('隐私原句');
});

it('档案不能覆盖已有文件，不能绕过目录别名写入作品，也不能落入版本库和工作台元数据',async()=>{
  const {base,root,profile}=await bookProfile();
  const target=path.join(base,'已有记录.json');
  await writeFile(target,'原记录');
  await expect(profile.exportFile(target)).rejects.toThrow(/已存在/);
  expect(await readFile(target,'utf8')).toBe('原记录');
  const alias=path.join(base,'alias');
  await symlink(root,alias,'dir');
  await expect(profile.exportFile(path.join(alias,'偏好.json'))).rejects.toThrow(/作品目录/);
  for(const folder of ['.git','.novel']){
    await mkdir(path.join(base,folder));
    await expect(profile.exportFile(path.join(base,folder,'文件.json'))).rejects.toThrow(/管理目录/);
  }
  await expect(profile.exportFile(path.join(base,'不是档案.md'))).rejects.toThrow(/JSON/i);
});

it('导出选择要匹配当时的偏好版本，替换同路径作品后没有文件写出',async()=>{
  const {base,root,profile,rule}=await bookProfile();
  const dest=path.join(base,'不应存在.json');
  await profile.upsert({id:rule.id,updatedAt:rule.updatedAt,text:'新版内容',status:'confirmed'});
  await expect(profile.exportFile(dest,{selected:[rule],includeEvidence:true})).rejects.toThrow(/变化/);
  await expect(profile.exportFile(dest,{selected:[],includeEvidence:true})).rejects.toThrow(/选择/);
  await rename(root,path.join(base,'old'));
  await mkdir(root);
  await expect(profile.exportFile(dest)).rejects.toThrow(/目录|切换/);
  await expect(readFile(dest)).rejects.toMatchObject({code:'ENOENT'});
});

it('重复导入不会修改清单或覆盖作者决定，失效档案的解析信息不会带出原文',async()=>{
  const {base,profile,project}=await bookProfile();
  const target=path.join(base,'偏好.json');
  await profile.exportFile(target);
  const before=JSON.stringify(project.activeManifest);
  expect((await profile.importFile(target)).warning).toContain('没有新的偏好');
  expect(JSON.stringify(project.activeManifest)).toBe(before);
  const malformed=path.join(base,'坏档案.json');
  await writeFile(malformed,'未完成的原稿内容');
  await expect(profile.importFile(malformed)).rejects.toThrow(/^无法读取写作偏好，请检查档案是否完整。$/);
  expect(JSON.stringify(project.activeManifest)).toBe(before);
});
