import { mkdir, mkdtemp, rm, writeFile, readFile, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectService } from '../electron/main/project.js';
import { ProjectTrashStore } from '../electron/main/trash.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('作者内容可恢复删除', () => {
  it('删除章节前给出影响，移到仓库外回收站并可恢复原位置', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-repo-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-data-'));
    roots.push(root, appData);
    const project = new ProjectService('trash-session');
    await project.create({ root, title: '可恢复删除测试', kind: 'novel', idea: '测试' });
    await project.moveFile('manuscript/第一章.md', 'manuscript/第一卷/第001章.md');
    const sourcePath = 'manuscript/第一卷/第001章.md';
    const original = '# 第一章\n\n海风把信吹到了栏杆外。';
    await project.writeFile(sourcePath,original);
    const timestamp = new Date().toISOString();
    await project.eventStore.append('fact.upsert', { id: 'fact-linked', category: 'character', subject: '主角', statement: '第一章明确出现。', status: 'author-confirmed', evidence: [{ filePath: sourcePath, quote: '海风' }], updatedAt: timestamp }, 'author');
    await project.eventStore.append('task.upsert', { id: 'task-linked', title: '复核第一章', description: '', level: 'chapter', status: 'next', kind: 'review', assignee: 'author', source: 'author', priority: 'normal', whyNow: '第一章待复核', known: [], missingDecisions: [], aiPreAnalysis: '', authorDecision: '', agentWork: '', completionCriteria: [], links: [sourcePath], dependencies: [], createdAt: timestamp, updatedAt: timestamp }, 'author');
    await project.eventStore.append('comment.created', { id: 'comment-linked', issueType: '测试', severity: 'warning', summary: '测试评论', evidence: '测试', suggestedAction: '复核', anchor: { filePath: sourcePath, start: 0, end: 1, quote: '#', prefix: '', suffix: '', snapshotId: 'snapshot', snapshotHash: 'hash' }, status: 'open', reviewCount: 0, messages: [], createdAt: timestamp, updatedAt: timestamp }, 'observer');
    const trash = new ProjectTrashStore(appData, project);
    const impact = await trash.analyze('chapter', sourcePath);
    expect(impact).toMatchObject({ files: ['manuscript/第一卷/第001章.md'], title: '第001章' });
    await expect(trash.trash('chapter', impact.path, '错误确认')).rejects.toThrow('请输入');
    const result = await trash.trash('chapter', impact.path, impact.title);
    expect(result.entry.trashPath.startsWith(root)).toBe(false);
    await expect(project.readFile(impact.path)).rejects.toThrow();
    expect(await trash.list()).toHaveLength(1);
    const afterTrash = await project.state();
    expect(afterTrash.facts.find((fact) => fact.id === 'fact-linked')?.status).toBe('conflict');
    expect(afterTrash.tasks.find((task) => task.id === 'task-linked')?.status).toBe('blocked');
    expect(afterTrash.comments.find((comment) => comment.id === 'comment-linked')).toBeUndefined();
    expect(afterTrash.archivedComments?.find((comment) => comment.id === 'comment-linked')?.status).toBe('stale');
    const restored = await trash.restore(result.entry.id);
    expect(restored.files.some((file) => file.path === impact.path)).toBe(true);
    expect((await project.readFile(impact.path)).content).toBe(original);
    expect(restored.facts.find((fact) => fact.id === 'fact-linked')?.status).toBe('author-confirmed');
    expect(restored.tasks.find((task) => task.id === 'task-linked')?.status).toBe('next');
    expect(restored.comments.find((comment) => comment.id === 'comment-linked')?.status).toBe('open');
  });

  it('分卷删除一次覆盖卷内全部章节，但不允许把正文根目录当成分卷', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-volume-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-volume-data-'));
    roots.push(root, appData);
    const project = new ProjectService('trash-volume-session');
    await project.create({ root, title: '分卷测试', kind: 'novel' });
    await project.moveFile('manuscript/第一章.md', 'manuscript/第一卷/第001章.md');
    await project.writeFile('manuscript/第一卷/第002章.md', '# 第002章\n\n第二章正文', undefined, true);
    const trash = new ProjectTrashStore(appData, project);
    await expect(trash.analyze('volume', 'manuscript')).rejects.toThrow('正文根目录');
    const impact = await trash.analyze('volume', 'manuscript/第一卷');
    expect(impact.files).toHaveLength(2);
    const result = await trash.trash('volume', impact.path, impact.title);
    expect(result.state.files.filter((file) => file.category === 'manuscript')).toHaveLength(0);
    const restored = await trash.restore(result.entry.id);
    expect(restored.files.filter((file) => file.category === 'manuscript')).toHaveLength(2);
  });

  it('大纲、研究、人物与世界和决定文件都使用同一个影响预览与可恢复回收站', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-all-content-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-all-content-data-'));
    roots.push(root, appData);
    const project = new ProjectService('trash-all-content-session');
    await project.create({ root, title: '全部内容删除测试', kind: 'novel' });
    const targets = [
      ['planning/第二卷章纲.md', 'planning'],
      ['research/服饰考据.md', 'research'],
      ['canon/人物档案.md', 'canon'],
      ['decisions/主角不杀人.md', 'decision']
    ] as const;
    for (const [filePath] of targets) await project.writeFile(filePath, `# ${path.basename(filePath, '.md')}\n\n可恢复内容`, undefined, true);
    const trash = new ProjectTrashStore(appData, project);
    for (const [filePath, category] of targets) {
      const impact = await trash.analyze('file', filePath);
      expect(impact).toMatchObject({ category, files: [filePath], linkedAgents: 0 });
      const result = await trash.trash('file', filePath, impact.title);
      expect(result.entry.category).toBe(category);
      await expect(project.readFile(filePath)).rejects.toThrow();
      await trash.restore(result.entry.id);
      expect((await project.readFile(filePath)).content).toContain('可恢复内容');
    }
  });

  it('所有内容区的嵌套目录可整体删除恢复，但区域根目录受保护', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-content-folder-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-content-folder-data-'));
    roots.push(root, appData);
    const project = new ProjectService('trash-content-folder-session');
    await project.create({ root, title: '资料目录测试', kind: 'novel' });
    const directories = [
      ['planning/第二卷', 'planning'],
      ['research/城市交通', 'research'],
      ['canon/北塔人物', 'canon'],
      ['decisions/第一卷决定', 'decision']
    ] as const;
    for (const [directory] of directories) {
      await project.writeFile(`${directory}/一.md`, '# 一', undefined, true);
      await project.writeFile(`${directory}/二.md`, '# 二', undefined, true);
    }
    const trash = new ProjectTrashStore(appData, project);
    for (const rootDirectory of ['planning', 'research', 'canon', 'decisions']) await expect(trash.analyze('directory', rootDirectory)).rejects.toThrow('根目录不能删除');
    for (const [directory, category] of directories) {
      const impact = await trash.analyze('directory', directory);
      expect(impact).toMatchObject({ category, title: path.basename(directory) });
      expect(impact.files).toHaveLength(2);
      const result = await trash.trash('directory', impact.path, impact.title);
      expect((await project.files()).some((file) => file.path.startsWith(`${directory}/`))).toBe(false);
      await trash.restore(result.entry.id);
      expect((await project.files()).filter((file) => file.path.startsWith(`${directory}/`))).toHaveLength(2);
    }
  });

  it('系列作品可整部解除关联并恢复，最后一部作品受保护', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-series-work-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-trash-series-work-data-'));
    roots.push(root, appData);
    const project = new ProjectService('trash-series-work-session');
    await project.create({ root, title: '雾城系列', kind: 'series' });
    const withSecond = await project.addWork('第二部 · 雨港');
    const second = withSecond.manifest.works.find((work) => work.title.includes('雨港'))!;
    const trash = new ProjectTrashStore(appData, project);
    const impact = await trash.analyze('work', second.manuscriptRoot);
    expect(impact).toMatchObject({ kind: 'work', title: second.title, category: 'manuscript' });
    const result = await trash.trash('work', impact.path, impact.title);
    expect(result.state.manifest.works.map((work) => work.id)).not.toContain(second.id);
    expect(result.entry.work?.item.id).toBe(second.id);
    const restored = await trash.restore(result.entry.id);
    expect(restored.manifest.works.map((work) => work.id)).toContain(second.id);
    expect(restored.manifest.activeWorkId).toBe(second.id);
    const first = restored.manifest.works.find((work) => work.id !== second.id)!;
    await trash.trash('work', second.manuscriptRoot, second.title);
    await expect(trash.analyze('work', first.manuscriptRoot)).rejects.toThrow('至少保留一部作品');
  });
});

async function trashFixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(),'xuzhou-bin-'));roots.push(dir);
  const root = path.join(dir,'book');
  const project = new ProjectService('bin');
  const state=await project.create({root,title:'稿件',kind:'novel'});
  const trash=new ProjectTrashStore(dir,project);
  return {dir,root,project,trash,index:path.join(dir,'project-trash',state.manifest.projectId,'index.json')};
}
it('回收站索引损坏时保留原文件，恢复时拒绝被换成链接的上级目录',async()=>{
  const {dir,root,project,trash,index}=await trashFixture();
  await mkdir(path.dirname(index),{recursive:true});
  const source='manuscript/第一章.md';
  await writeFile(index,'{');
  await expect(trash.trash('chapter',source,'第一章')).rejects.toThrow();
  expect((await project.readFile(source)).content).toContain('第一章');
  await writeFile(index,'[]');
  const {entry}=await trash.trash('chapter',source,'第一章');
  await rm(path.join(root,'manuscript'),{recursive:true});
  await symlink(dir,path.join(root,'manuscript'));
  await expect(trash.restore(entry.id)).rejects.toThrow('链接');
  await expect(readFile(path.join(dir,'第一章.md'))).rejects.toMatchObject({code:'ENOENT'});
  expect(await trash.list()).toHaveLength(1);
});
it('预览后新增正文不得随整卷隐式删除，非作品文件必须列出并保留',async()=>{
  const {root,project,trash}=await trashFixture();
  const folder='manuscript/卷一';
  await project.writeFile(folder+'/一.md','门开了。',undefined,true);
  const preview=await trash.analyze('volume',folder);
  await project.writeFile(folder+'/二.md','又关了。',undefined,true);
  await expect(trash.trash('volume',folder,preview.title,preview.token)).rejects.toThrow('变化');
  await writeFile(path.join(root,folder,'笔记.pdf'),'test');
  await expect(trash.analyze('volume',folder)).rejects.toThrow('笔记.pdf');
  expect((await project.readFile(folder+'/一.md')).content).toBe('门开了。');
});
it('并发移除不覆盖回收记录，恢复不覆盖同名新稿',async()=>{
  const {project,trash}=await trashFixture();
  const paths=Array.from({length:4},(_,i)=>'manuscript/'+i+'.md');
  for (const name of paths) await project.writeFile(name,'样本',undefined,true);
  const saved=await Promise.all(paths.map((name,i)=>trash.trash('file',name,String(i))));
  expect(await trash.list()).toHaveLength(4);
  await project.writeFile(paths[0],'新稿',undefined,true);
  await expect(trash.restore(saved[0].entry.id)).rejects.toThrow('已有新内容');
  expect((await project.readFile(paths[0])).content).toBe('新稿');
});

it('恢复整卷时校验原有路径和文件字节，不把额外的文件或链接带回作品',async()=>{
  const {root,project,trash}=await trashFixture();
  const folder='manuscript/待恢复';
  const file=folder+'/第一章.md';
  await project.writeFile(file,'核对甲',undefined,true);
  const {entry}=await trash.trash('volume',folder,'待恢复');
  const target=path.join(entry.trashPath,'第一章.md');
  await writeFile(target,'核对乙');
  await expect(trash.restore(entry.id)).rejects.toThrow(/变化|校验/);
  expect(await readFile(target,'utf8')).toBe('核对乙');
  await writeFile(target,'核对甲');
  await writeFile(path.join(entry.trashPath,'第二章.md'),'不在预览中');
  await expect(trash.restore(entry.id)).rejects.toThrow(/变化|预览|校验/);
  await rm(path.join(entry.trashPath,'第二章.md'));
  await symlink(root,path.join(entry.trashPath,'链接'));
  await expect(trash.restore(entry.id)).rejects.toThrow('链接');
  await rm(path.join(entry.trashPath,'链接'));
  expect(await trash.list()).toHaveLength(1);
  await trash.restore(entry.id);
  expect((await project.readFile(file)).content).toBe('核对甲');
});
it('移除和恢复的关联标记各自一次写入，恢复时跳过已独立调整的任务和事实',async()=>{
 const {project,trash}=await trashFixture(),file='manuscript/第一章.md';
 const store=project.eventStore;
 const task={id:'task',title:'待办',links:[file],status:'next',whyNow:'最初'};
 const fact={id:'fact',category:'character',subject:'甲',statement:'乙',status:'author-confirmed',evidence:[{filePath:file,quote:'#'}]};
 await store.append('task.upsert',task,'author');
 await store.append('fact.upsert',fact,'author');
 const previous=(await store.all()).length;
 const {entry}=await trash.trash('chapter',file,'第一章');
 const batch=(await store.all()).slice(previous);
 expect(batch.map(item=>item.type)).toEqual(expect.arrayContaining(['file.trashed','task.upsert','fact.upsert']));
 expect(batch[0].transaction?.id).toBeTruthy();
 expect(new Set(batch.map(item=>item.transaction?.id)).size).toBe(1);
 expect(JSON.stringify(batch)).not.toContain(entry.trashPath);
 const hidden=await project.state();
 const changedAt='2026-12-16T09:00:00.000Z';
 await store.append('task.upsert',{...hidden.tasks.find(row=>row.id==='task'),updatedAt:changedAt,whyNow:'保留新决定'},'author');
 await store.append('fact.upsert',{...hidden.facts.find(row=>row.id==='fact'),updatedAt:changedAt,statement:'另有疑问'},'author');
 const restored=await trash.restore(entry.id);
 expect(restored.tasks.find(item=>item.id==='task')).toMatchObject({whyNow:'保留新决定',status:'blocked'});
 expect(restored.facts.find(item=>item.id==='fact')).toMatchObject({statement:'另有疑问',status:'conflict'});
});
it('移除记录写失败，原章和引用仍在。恢复记录写失败，可再次恢复，不覆盖新稿',async()=>{
 const {project,trash}=await trashFixture(),file='manuscript/第一章.md';
 const before=await project.readFile(file);
 const store=project.eventStore;
 const spy=vi.spyOn(store,'appendBatch').mockRejectedValueOnce(new Error('记录盘已满'));
 await expect(trash.trash('chapter',file,'第一章')).rejects.toThrow('记录盘已满');
 expect((await project.readFile(file)).hash).toBe(before.hash);
 expect(await trash.list()).toEqual([]);
 const saved=await trash.trash('chapter',file,'第一章');
 spy.mockRejectedValueOnce(new Error('恢复记录中断'));
 await expect(trash.restore(saved.entry.id)).rejects.toThrow('恢复记录中断');
 expect(await trash.list()).toHaveLength(1);
 await expect(project.readFile(file)).rejects.toThrow();
 await trash.restore(saved.entry.id);
 expect((await project.readFile(file)).hash).toBe(before.hash);
});
it('作品目录没有任何正文时仍可识别预览后旧编码字节的变动',async()=>{
 const {root,trash}=await trashFixture(),file='manuscript/第一章.md';
 await writeFile(path.join(root,file),Buffer.from([0xff,0x42]));
 const impact=await trash.analyze('chapter',file);
 await writeFile(path.join(root,file),Buffer.from([0xfe,0x42]));
 await expect(trash.trash('chapter',file,impact.title,impact.token)).rejects.toThrow(/变化/);
 expect(await readFile(path.join(root,file))).toEqual(Buffer.from([0xfe,0x42]));
});

it('整部移除或恢复的日志失败会撤回系列清单修改，不切换活跃作品',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'xuzhou-bin-series-'));roots.push(dir);
 const root=path.join(dir,'book'),project=new ProjectService('bin-series');
 await project.create({root,title:'系列',kind:'series'});
 const before=await project.addWork('第二部'),work=before.manifest.works[1];
 const trash=new ProjectTrashStore(dir,project);
 const spy=vi.spyOn(project.eventStore,'appendBatch').mockRejectedValueOnce(new Error('移除记录中断'));
 await expect(trash.trash('work',work.manuscriptRoot,work.title)).rejects.toThrow('移除记录中断');
 expect(project.activeManifest).toEqual(before.manifest);
 expect(JSON.parse(await readFile(path.join(root,'.novel/manifest.json'),'utf8'))).toEqual(before.manifest);
 expect(await trash.list()).toHaveLength(0);
 const removed=await trash.trash('work',work.manuscriptRoot,work.title);
 spy.mockRejectedValueOnce(new Error('恢复记录中断'));
 await expect(trash.restore(removed.entry.id)).rejects.toThrow('恢复记录中断');
 expect(project.activeManifest).toEqual(removed.state.manifest);
 expect(await trash.list()).toHaveLength(1);
 const restored=await trash.restore(removed.entry.id);
 expect(restored.manifest.activeWorkId).toBe(work.id);
});
it('早期回收记录没有校验值也能恢复，先验证条目结构与原位置',async()=>{
 const {project,trash,index}=await trashFixture(),file='manuscript/第一章.md';
 const before=await project.readFile(file);
 const {entry}=await trash.trash('chapter',file,'第一章');
 const data=JSON.parse(await readFile(index,'utf8'));
 delete data[0].digest;delete data[0].localCopyId;
 await writeFile(index,JSON.stringify(data));
 expect((await trash.list())[0].legacy).toBe(true);
 await trash.restore(entry.id);
 expect((await project.readFile(file)).hash).toBe(before.hash);
});

it('仅在指定参考章出现的历史任务也进入预览，恢复显示原决定，列表只带摘要',async()=>{
 const {trash,project}=await trashFixture(),file='manuscript/第一章.md';
 const initial=await trash.analyze('chapter',file);
 const task={id:'reader',title:'只读比较',links:[],readPaths:[file],whyNow:'回看原稿',status:'next'};
 await project.eventStore.append('task.upsert',task,'author');
 await project.eventStore.append('agent.task',{role:'editor',id:'attempt',state:'completed',scope:[],readPaths:[file],changedFiles:[],objective:'比较'},'agent');
 const impact=await trash.analyze('chapter',file);
 expect(impact).toMatchObject({linkedTasks:initial.linkedTasks+1,linkedAgents:initial.linkedAgents+1});
 const {entry}=await trash.trash('chapter',file,'第一章',impact.token);
 expect((await project.state()).tasks.find(row=>row.id==='reader')?.status).toBe('blocked');
 const [summary]=await trash.list();
 expect(summary.id).toBe(entry.id);
 for(const key of ['references','trashPath','localCopyId','digest','filePaths'])expect(summary).not.toHaveProperty(key);
 await trash.restore(summary.id);
 expect((await project.state()).tasks.find(row=>row.id==='reader')).toMatchObject({status:'next',whyNow:'回看原稿'});
});
it('预览之后换成另一条任务引用同一章，即使总数相同也应重新预览',async()=>{
 const {project,trash}=await trashFixture(),file='manuscript/第一章.md';
 await project.eventStore.append('task.upsert',{id:'one',links:[file]},'author');
 const preview=await trash.analyze('chapter',file);
 await project.eventStore.append('task.upsert',{id:'one',links:[]},'author');
 await project.eventStore.append('task.upsert',{id:'two',links:[file]},'author');
 await expect(trash.trash('chapter',file,'第一章',preview.token)).rejects.toThrow('重新检查');
 expect((await project.readFile(file)).path).toBe(file);
});
it('同名回收编号不允许覆盖恢复记录，先完整保留两份索引',async()=>{
 const {index,project,trash}=await trashFixture(),file='manuscript/第一章.md';
 await trash.trash('chapter',file,'第一章');
 const [entry]=JSON.parse(await readFile(index,'utf8'));
 await writeFile(index,JSON.stringify([entry,entry]));
 await expect(trash.restore(entry.id)).rejects.toThrow('编号');
 await expect(project.readFile(file)).rejects.toThrow();
 expect(JSON.parse(await readFile(index,'utf8'))).toHaveLength(2);
});
