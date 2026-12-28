import { mkdtemp, rm, cp,rename, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const profileDialogs=vi.hoisted(()=>({showOpenDialog:vi.fn(),showSaveDialog:vi.fn()}));
const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>());
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) }, clipboard: {}, dialog: profileDialogs, shell: {trashItem:vi.fn(async(_root:string)=>{})} }));
import { hashText } from '../electron/main/utils.js';
import { WorkbenchController } from '../electron/main/controller.js';
import type { AgentTaskRecord, ReviewReport } from '../src/shared/types.js';
const roots: string[] = [];
afterEach(async () => { handlers.clear(); await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
function visible(controller:WorkbenchController){
 const {activeRoot:projectRoot,activeManifest:{projectId,activeWorkId:workId}}=controller.project;
 return {projectRoot,projectId,workId,localCopyId:controller.project.localCopyId};
}
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-close-')); roots.push(root);
  const controller = new WorkbenchController(path.join(root, 'data'));
  const project = await controller.project.create({ root: path.join(root, 'novel'), title: '退出测试', kind: 'novel' });
  controller.register();
  await handlers.get('workbench:updateBufferState')!({}, { ...visible(controller),path: 'manuscript/未保存.md', content: '尚未保存的最后一句', dirty: true, hash: 'missing' });
  return { controller, project };
}
describe('关闭时保护正文与释放资源', () => {
  it('停止 Agent 之前写恢复副本；Agent 失败仍关闭监听', async () => {
    const { controller, project } = await fixture();
    const cancel = vi.spyOn(controller.hub, 'cancelAll').mockImplementation(async () => {
      const entries = await controller.recovery.list(project.manifest.projectId);
      expect(entries).toHaveLength(1);
      expect((await controller.recovery.restore(project.manifest.projectId, entries[0].id)).content).toBe('尚未保存的最后一句');
      throw new Error('stuck agent');
    });
    const force = vi.spyOn(controller.hub, 'forceStopAll').mockImplementation(() => {});
    const close = vi.fn().mockResolvedValue(undefined);
    Object.assign(controller, { watcher: { close } });
    await controller.prepareToClose();
    expect(cancel).toHaveBeenCalledTimes(1); expect(force).toHaveBeenCalledTimes(1); expect(close).toHaveBeenCalledTimes(1);
  });
  it('副本失败不停止 Agent；仍接受保存并可重试关闭', async () => {
    const { controller } = await fixture();
    const create = vi.spyOn(controller.recovery, 'create').mockRejectedValueOnce(new Error('disk full'));
    const cancel = vi.spyOn(controller.hub, 'cancelAll').mockResolvedValue(undefined);
    await expect(controller.prepareToClose()).rejects.toThrow('disk full');
    expect(cancel).not.toHaveBeenCalled();
    await expect(handlers.get('workbench:updateBufferState')!({}, { ...visible(controller),path: 'manuscript/未保存.md', dirty: false, hash: 'saved' })).resolves.toBeUndefined();
    await controller.prepareToClose();
    expect(create).toHaveBeenCalledTimes(1); expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('Writer 完成后的后台审阅', () => {
  it('规划文件不会触发文学审阅，也不消耗自动观察预算', async () => {
    const { controller } = await fixture();
    const plan = await controller.project.readFile('planning/滚动规划.md');
    const run = vi.spyOn(controller.hub, 'runObserver');
    await handlers.get('workbench:observerSession')!({}, 'start',visible(controller));
    const snapshot = { id: 'plan-snapshot', filePath: plan.path, content: plan.content, hash: plan.hash, editorVersion: 1, createdAt: new Date().toISOString() };
    await expect(handlers.get('workbench:runObserver')!({}, { ...visible(controller),adapterId: 'codex', mode: 'automatic', snapshot })).rejects.toThrow('只接受正文文件');
    await expect(handlers.get('workbench:runObserver')!({}, { ...visible(controller),adapterId: 'codex', mode: 'manual', snapshot })).rejects.toThrow('只接受正文文件');
    expect(run).not.toHaveBeenCalled();
    expect((await handlers.get('workbench:observerSession')!({}, 'status',visible(controller))).count).toBe(0);
  });

  it.each(['clear', 'findings', 'incomplete', 'cancelled'] as const)('随编辑自动检查不会重复消费同一版本已有的 %s 报告，手动复查仍可执行', async (status) => {
    const { controller } = await fixture();
    const file = await controller.project.readFile('manuscript/第一章.md');
    const prior: AgentTaskRecord = { id: 'review-existing-task', adapterId: 'claude', role: 'observer', state: status === 'cancelled' ? 'cancelled' : 'completed', objective: '联合审阅', scope: [file.path], completionCriteria: [], startedAt: new Date().toISOString(), startHashes: {}, changedFiles: [] };
    const report: ReviewReport = { id: 'review-existing-report', taskId: prior.id, scope: 'sequence', protocolVersion: 4, status, primaryFile: file.path, createdAt: prior.startedAt, summary: '已有检查结果', sources: [{ filePath: file.path, hash: file.hash }], omittedPaths: [], gaps: status === 'incomplete' ? ['缺少一项证据'] : [], assessments: [], commentIds: [], unanchored: [] };
    await controller.project.eventStore.append('agent.task', prior as never, 'observer');
    await controller.project.eventStore.append('review.report', report as never, 'observer');
    const run = vi.spyOn(controller.hub, 'runObserver').mockResolvedValue({ ...prior, id: 'new-review-task', state: 'running' });
    await handlers.get('workbench:observerSession')!({}, 'start',visible(controller));
    const input = { ...visible(controller),adapterId: 'claude', mode: 'automatic', snapshot: { id: 'snapshot', filePath: file.path, content: file.content, hash: file.hash, editorVersion: 1, createdAt: prior.startedAt } };
    expect((await handlers.get('workbench:runObserver')!({}, input)).id).toBe(prior.id);
    expect(run).not.toHaveBeenCalled();
    expect((await handlers.get('workbench:observerSession')!({}, 'status',visible(controller))).count).toBe(0);
    expect((await handlers.get('workbench:runObserver')!({}, { ...input, mode: 'manual' })).id).toBe('new-review-task');
    expect(run).toHaveBeenCalledTimes(1);
    await controller.project.writeFile(file.path, file.content + '\n新的实际改稿。');
    const changed = await controller.project.readFile(file.path);
    const edited={ ...input, snapshot: { ...input.snapshot, content: changed.content, hash: changed.hash } };
    await expect(handlers.get('workbench:runObserver')!({},edited)).rejects.toThrow('自动片段检查');
    await controller.settings.update({observer:{...(await controller.settings.get()).observer,inline:'model',mode:'standard',adapter:'claude'}});
    await handlers.get('workbench:runObserver')!({},edited);
    expect(run).toHaveBeenCalledTimes(2);
    expect((await handlers.get('workbench:observerSession')!({}, 'status',visible(controller))).count).toBe(1);
  });

  it('按 Writer 实际改动文件发起，和当前编辑器及 Observer 开关无关', async () => {
    const { controller } = await fixture();
    await controller.project.writeFile('manuscript/第2章.md', '# 第2章\n新的动作。');
    const review = vi.spyOn(controller.hub, 'runObserver').mockResolvedValue({ id: 'auto-review' } as never);
    vi.spyOn(controller.hub, 'waitForTask').mockResolvedValue(undefined);
    controller.hub.onWriterCompleted?.({ id: 'writer-completed', role: 'writer', adapterId: 'codex', state: 'completed', changedFiles: ['manuscript/第2章.md'] } as never);
    await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
    expect(review.mock.calls[0][0].snapshot.filePath).toBe('manuscript/第2章.md');
    expect(review.mock.calls[0][0].snapshot.content).toContain('新的动作');
    expect(review.mock.calls[0][0].sourceWriterTaskId).toBe('writer-completed');
    expect(review.mock.calls[0][0].snapshot.content).not.toContain('尚未保存的最后一句');
  });
  it('关闭自动审阅设置后不会启动额外 Agent', async () => {
    const { controller } = await fixture();
    const settings = await controller.settings.get();
    await controller.settings.update({ review: { ...settings.review, afterWriter: false } });
    const review = vi.spyOn(controller.hub, 'runObserver');
    controller.hub.onWriterCompleted?.({ id: 'writer-disabled', role: 'writer', adapterId: 'codex', state: 'completed', changedFiles: ['manuscript/第一章.md'] } as never);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(review).not.toHaveBeenCalled();
  });
});

it('选定全书路线后建立作品级规划任务，不沿用 AI 的过期建议标题', async () => {
  const { controller } = await fixture();
  const route = { id: 'route-one', title: '把失去的街重新变成家', pitch: '救人并经营公共安全区。', effect: '逐卷有实际回报', causalChain: ['开灯', '修复街道'], tradeoffs: ['补给有限'], risks: ['救援重复'], followUpImpact: '连通街区', requiredSetup: ['第一盏灯'], firstChapterGoal: '救回第一位居民' };
  const sourceTask = await handlers.get('workbench:updateTask')!({}, { title: '提出全书路线候选', level: 'work', kind: 'revision', assignee: 'architect', status: 'blocked' },visible(controller));
  await controller.project.eventStore.append('agent.task', { id: 'architect', creativeTaskId: sourceTask.id, role: 'architect', state: 'completed' } as never, 'agent');
  await controller.project.eventStore.append('proposal.created', { id: 'outline-proposal', kind: 'routes', planningScope: 'work', status: 'pending', title: '全书路线候选', diagnosis: '尚未规划', highImpactQuestions: ['终局如何收束？'], recommendedGoal: '建议优先审议路线一，选定前不写入正典。', routes: [route, { ...route, id: 'route-two', title: '另一条路线' }], sourceTaskId: 'architect', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never, 'navigator');
  await handlers.get('workbench:decideProposal')!({}, { proposalId: 'outline-proposal', routeId: route.id, decision: 'confirm' },visible(controller));
  const state = await controller.project.state();
  expect(state.continueCard.goal).toMatchObject({ level: 'work', title: '全书路线：把失去的街重新变成家' });
  expect(state.continueCard.stage).toBe('全书路线与结局假设');
  expect(state.tasks.find((task) => task.status === 'now')).toMatchObject({ level: 'work', kind: 'revision', links: ['planning/全书路线.md'] });
  expect(state.tasks.find((task) => task.id === sourceTask.id)).toMatchObject({ status: 'completed', authorDecision: expect.stringContaining('已选择「把失去的街重新变成家」') });
});

it('选定章节路线时不会把当前研究文件误作 Writer 正文范围', async () => {
  const { controller } = await fixture();
  await controller.project.eventStore.append('project.position', { filePath: 'research/README.md', stage: '开篇和前三章', focus: '准备第一章' }, 'system');
  const route = { id: 'route-chapter', title: '先救人', pitch: '先救出一名具体居民。', effect: '当章小胜利', causalChain: ['进入夜域', '救人'], tradeoffs: [], risks: [], followUpImpact: '建立避难点', requiredSetup: [], firstChapterGoal: '完成第一次救援' };
  await controller.project.eventStore.append('proposal.created', { id: 'chapter-proposal', kind: 'routes', status: 'pending', title: '当前章路线', diagnosis: '', highImpactQuestions: [], recommendedGoal: '先看看方案', routes: [route, { ...route, id: 'other', title: '另一方案' }], sourceTaskId: 'architect', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never, 'navigator');
  await handlers.get('workbench:decideProposal')!({}, { proposalId: 'chapter-proposal', routeId: route.id, decision: 'confirm' },visible(controller));
  const state = await controller.project.state();
  expect(state.tasks.find((task) => task.status === 'now')?.links).toEqual(['manuscript/第一章.md']);
  expect(state.continueCard.lastFile).toBe('manuscript/第一章.md');
});

it('Writer 完成后的自动审阅等待已有审阅结束，不因范围重叠丢掉任务', async () => {
  const { controller } = await fixture();
  await controller.project.writeFile('manuscript/第2章.md', '第二章\n门响了两声。');
  let release!: () => void;
  const waiting = vi.spyOn(controller.hub, 'waitForReviews').mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
  const review = vi.spyOn(controller.hub, 'runObserver').mockResolvedValue({ id: 'queued-review' } as never);
  vi.spyOn(controller.hub, 'waitForTask').mockResolvedValue(undefined);
  controller.hub.onWriterCompleted?.({ id: 'writer', role: 'writer', state: 'completed', adapterId: 'codex', changedFiles: ['manuscript/第2章.md'] } as never);
  await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
  expect(review).not.toHaveBeenCalled();
  release();
  await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
});

describe('编辑会话的主进程边界', () => {
  it('保存 v1 期间继续输入 v2，关闭时保护 v2', async () => {
    const { controller, project } = await fixture();
    const initial = await controller.project.readFile('manuscript/第一章.md');
    const record = { ...visible(controller), path: initial.path, hash: initial.hash, dirty: true };
    const update = handlers.get('workbench:updateBufferState')!;
    await update({}, { ...record, content: 'v1' });
    const save = handlers.get('workbench:writeFile')!({}, { ...record, content: 'v1', expectedHash: initial.hash });
    await update({}, { ...record, content: 'v2' });
    await save;
    await controller.prepareToClose();
    const history = await controller.recovery.list(project.manifest.projectId, initial.path);
    expect(history).toHaveLength(1);
    expect((await controller.recovery.restore(project.manifest.projectId, history[0].id)).content).toBe('v2');
  });

  it('旧窗口写入不能落到同名文件；有未存稿时禁止换书', async () => {
    const { controller, project } = await fixture();
    const initial = await controller.project.readFile('manuscript/第一章.md');
    const input = { ...visible(controller), projectRoot: project.root + '-old', path: initial.path, expectedHash: initial.hash, content: '别的作品' };
    await expect(handlers.get('workbench:writeFile')!({}, input)).rejects.toThrow('切换');
    await expect(handlers.get('workbench:openProject')!({}, project.root)).rejects.toThrow('未保存');
    await expect(handlers.get('workbench:writeFile')!({}, { ...input, projectRoot: project.root, expectedHash: undefined })).rejects.toThrow('版本');
    expect((await controller.project.readFile(initial.path)).content).toBe(initial.content);
  });
});

describe('当前版本验收',()=>{
  it('普通任务按钮不得绕过验收，旧版、旧反馈不能关闭最新交付，自主顺读单独记录',async()=>{
    const {controller,project} = await fixture();
    const path = 'manuscript/第一章.md';
    const text = await controller.project.writeFile(path,'她合上了本子。');
    const task = {...project.tasks[0],source:'author',assignee:'writer',latestRunId:'run',requiresAuthorReadability:true};
    const record: AgentTaskRecord = {id:'run',adapterId:'codex',role:'writer',state:'completed',objective:'修订',creativeTaskId:task.id,
      scope:[path],changedFiles:[path],completionCriteria:[],startHashes:{},startedAt:new Date().toISOString()};
    await controller.project.eventStore.append('task.upsert',task as never,'author');
    await controller.project.eventStore.append('agent.task',record as never,'agent');
    const submit = handlers.get('workbench:acceptDelivery')!;
    const input = {...visible(controller),runId:'run',hashes:{[path]:text.hash},reportIds:[]};
    await expect(handlers.get('workbench:updateTask')!({},{id:task.id,status:'completed'},visible(controller))).rejects.toThrow('审改');
    await expect(submit({},input)).rejects.toThrow('完整审阅');
    await expect(submit({},{...input,authorOnly:true,reportIds:['no']})).rejects.toThrow('审阅结果');
    const changed = await controller.project.writeFile(path,'她合上了本子，没再打开。');
    await expect(submit({},{...input,authorOnly:true})).rejects.toThrow('任务已变化');
    const approved = await submit({},{...input,hashes:{[path]:changed.hash},authorOnly:true});
    expect(approved.status).toBe('completed');
    expect(approved.authorAcceptedHashes[path]).toBe(changed.hash);
    expect(approved.authorDecision).toContain('自行审稿');
  });
});

it('候选路线只能决定一次，拒绝动作夹带路线也不能新建任务',async()=>{
  const {controller}=await fixture();
  const route={id:'choice',title:'一次选择',pitch:'临时夹具',effect:'留白',causalChain:['一','二'],tradeoffs:[],risks:[],followUpImpact:'后续',requiredSetup:[],firstChapterGoal:'写完第一幕'};
  const proposal={id:'choice',kind:'routes',status:'pending',title:'下一步',diagnosis:'',highImpactQuestions:[],recommendedGoal:'',routes:[route],createdAt:new Date().toISOString()};
  await controller.project.eventStore.append('proposal.created',proposal as never,'navigator');
  const tasks=(await controller.project.state()).tasks;
  const decide=handlers.get('workbench:decideProposal')!;
  await decide({},{proposalId:'choice',routeId:'choice',decision:'reject'},visible(controller));
  expect((await controller.project.state()).tasks).toEqual(tasks);
  await expect(decide({},{proposalId:'choice',routeId:'choice',decision:'confirm'},visible(controller))).rejects.toThrow(/已经|已处理/);
});


describe('本轮审阅选择与交付绑定',()=>{
  it('本轮可选择单次改动检查，不受稍后改变的默认适配器影响',async()=>{
    const {controller}=await fixture();
    const name='manuscript/第一章.md';
    await controller.project.writeFile(name,'# 第一章\n\n她送还了那把钥匙。');
    const source=await controller.project.readFile(name);
    const check=vi.spyOn(controller.hub,'runObserver').mockResolvedValue({id:'spot'} as never);
    vi.spyOn(controller.hub,'waitForTask').mockResolvedValue(undefined);
    const defaults=await controller.settings.get();
    await controller.settings.update({review:{...defaults.review,afterWriter:false},observer:{...defaults.observer,adapter:'claude'}});
    controller.hub.onWriterCompleted?.({id:'typed',role:'writer',reviewAfter:{check:'changes',adapter:'codex',model:'expected',effort:'medium'},
      changedRange:{start:7,end:13},deliveryHashes:{[name]:source.hash},changedFiles:[name]} as never);
    await vi.waitFor(()=>expect(check).toHaveBeenCalledTimes(1));
    expect(check.mock.calls[0][0]).toMatchObject({mode:'selection',snapshot:{selection:{start:7,end:13}},adapterId:'codex',model:'expected',sourceWriterTaskId:'typed'});
  });
  it('排队时原稿发生变化或本次明确选自审，均不扣模型额度',async()=>{
    const {controller}=await fixture();
    const file='manuscript/第一章.md';
    await controller.project.writeFile(file,'# 第一章\n\n改好的新稿。');
    const check=vi.spyOn(controller.hub,'runObserver').mockResolvedValue({id:'r'} as never);
    vi.spyOn(controller.hub,'waitForTask').mockResolvedValue(undefined);
    controller.hub.onWriterCompleted?.({id:'a',role:'writer',changedFiles:[file],deliveryHashes:{[file]:'outdated'}} as never);
    controller.hub.onWriterCompleted?.({id:'b',role:'writer',changedFiles:[file],reviewAfter:{check:'manual'}} as never);
    controller.hub.onWriterCompleted?.({id:'last',role:'writer',changedFiles:[file]} as never);
    await vi.waitFor(()=>expect(check.mock.calls.some(([call])=>call.sourceWriterTaskId==='last')).toBe(true));
    const failure=(await controller.project.state()).reviews?.find(report=>report.sourceWriterTaskId==='a');
    expect(failure).toMatchObject({status:'failed',stale:true,attemptedCheck:'full',requestedHashes:{[file]:'outdated'},sources:[]});
    expect(check).toHaveBeenCalledTimes(1);
  });
});


describe('文件与历史只面向当前部的可见稿件',()=>{
  it('旧窗口、系统说明、隐藏目录和其他分部都不能当正文读写、移动或预览历史',async()=>{
    const root=await mkdtemp(path.join(os.tmpdir(),'xuzhou-files-'));roots.push(root);
    const controller=new WorkbenchController(path.join(root,'data'));
    await controller.project.create({root:path.join(root,'novel'),title:'系列',kind:'series'});
    const other='manuscript/work-1/第一章.md';
    const old=await controller.project.readFile(other);
    const state=await controller.project.addWork('第二部');
    controller.register();
    const scope=visible(controller);
    const call=(name:string,arg:unknown)=>handlers.get('workbench:'+name)!({},arg,...(['readFile','searchProject','listRecovery','restoreRecovery'].includes(name)?[scope]:[]));
    const file='manuscript/work-2/第一章.md';
    const here=handlers.get('workbench:previousMentions')!;
    await expect(here({},{path:other,term:'第一章'},scope)).rejects.toThrow('当前作品');
    expect((await here({},{path:file,term:'第一章'},scope)).hits).toEqual([]);
    const current=await call('readFile',file);
    for(const path of [other,'AGENTS.md','planning/WORK-1/伏笔.md','.novel/notes.md','manuscript/work-2/../work-1/第一章.md']){
      const input={...scope,path,expectedHash:old.hash,hash:old.hash,content:'不应出现',reason:'test',dirty:true};
      for(const [name,arg] of [['readFile',path],['writeFile',input],['createRecovery',input],['listRecovery',path],['updateBufferState',input],['moveFile',{...scope,from:file,to:path}]] as const)
        await expect(call(name,arg)).rejects.toThrow(/当前作品|当前分部/);
    }
    await controller.recovery.create(state.manifest.projectId,other,'另一部的记录','periodic');
    const [entry]=await controller.recovery.list(state.manifest.projectId,other);
    await expect(call('restoreRecovery',entry)).rejects.toThrow(/当前作品|当前分部/);
    expect(await call('listRecovery',undefined)).toHaveLength(0);
    await expect(call('moveFile',{...scope,workId:'work-1',from:file,to:'manuscript/work-2/别名.md'})).rejects.toThrow('切换');
    await expect(call('writeFile',{path:file,expectedHash:current.hash,content:'缺身份'})).rejects.toThrow(/作品/);
    expect((await call('readFile',file)).hash).toBe(current.hash);
    await expect(controller.project.readFile(other)).rejects.toThrow(/当前作品/);
    expect(hashText(await readFile(path.join(state.root,other)))).toBe(old.hash);
    expect(await call('searchProject','小说 Agent 协作规则')).toHaveLength(0);
  });
});


describe('界面重载保留会话',()=>{
  it('镜像留在主进程，副本可读，磁盘缺失也能找回，并且不会停止工作中的助手',async()=>{
    const {controller,project}=await fixture();
    const cancel=vi.spyOn(controller.hub,'cancelAll');
    await handlers.get('workbench:backupDrafts')!({});
    const snapshot=await handlers.get('workbench:resumeSession')!({});
    expect(snapshot.project.root).toBe(project.root);
    expect(snapshot.draft).toMatchObject({path:'manuscript/未保存.md',content:'尚未保存的最后一句'});
    expect(snapshot.draft.disk).toBeUndefined();
    const [item]=await controller.recovery.list(project.manifest.projectId);
    expect(item.reason).toBe('renderer-reload');
    expect((await controller.recovery.restore(project.manifest.projectId,item.id)).content).toBe(snapshot.draft.content);
    expect(cancel).not.toHaveBeenCalled();
    await expect(handlers.get('workbench:openProject')!({},project.root)).rejects.toThrow('未保存');
  });
});


it('改名前必须核对稿件版本，改名后恢复历史与两稿对照跟随新路径，旧授权失效',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'xuzhou-rename-'));roots.push(root);
  const controller=new WorkbenchController(path.join(root,'data'));
  const state=await controller.project.create({root:path.join(root,'novel'),title:'移动',kind:'novel'});
  controller.register();
  const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
  const file='manuscript/第一章.md',target='manuscript/一/开篇.md';
  const old=await controller.project.readFile(file);
  const scope=visible(controller);
  await call('createRecovery',{...scope,path:file,content:old.content,reason:'before-writer'});
  const current=await call('writeFile',{...scope,path:file,content:'测试改稿',expectedHash:old.hash});
  await call('updateBufferState',{...scope,path:file,content:current.content,hash:current.hash,dirty:false});
  const record:AgentTaskRecord={id:'test',adapterId:'codex',role:'writer',state:'completed',objective:'范围测试',scope:[file],writePaths:[file],
    completionCriteria:[],startedAt:new Date().toISOString(),startHashes:{[file]:old.hash},deliveryHashes:{[file]:current.hash},changedFiles:[file],workId:state.manifest.activeWorkId};
  await controller.project.eventStore.append('agent.task',record as never,'agent');
  expect((await controller.hub.record('test'))?.scope).toEqual([file]);
  const request={...scope,from:file,to:target};
  await expect(call('moveFile',request)).rejects.toThrow('刷新');
  await expect(call('moveFile',{...request,expectedHash:old.hash})).rejects.toThrow('改变');
  const observer=await call('observerSession','start',visible(controller));
  await call('moveFile',{...request,expectedHash:current.hash});
  expect(await call('observerSession','status',visible(controller))).toEqual(observer);
  expect(await call('listRecovery',file,scope)).toHaveLength(0);
  const entries=await call('listRecovery',target,scope);
  expect(entries).toHaveLength(2);
  const previous=entries.find((entry:{contentHash:string})=>entry.contentHash===old.hash);
  expect(await call('restoreRecovery',previous,scope)).toMatchObject({path:target,content:old.content});
  expect(await call('runVersions','test',target,scope)).toMatchObject({path:target,oldContent:old.content,newContent:current.content,current:true});
  await call('writeFile',{...scope,path:file,content:'重用旧名的另一稿',createOnly:true});
  await expect(call('sendAgentMessage','test','继续',scope)).rejects.toThrow('移动');
  await expect(controller.hub.runTask({projectRoot:state.root,workId:state.manifest.activeWorkId,adapterId:'codex',role:'writer',objective:'续一段',scope:[file],writePaths:[file],parentRunId:'test',completionCriteria:[]})).rejects.toThrow('移动');
  expect((await controller.project.readFile(file)).content).toBe('重用旧名的另一稿');
});

describe('主进程只接受当前作品和真实的稿件', () => {
  it('明确选择作品和分部才能准备材料、写作、审阅和续接', async () => {
    const {controller,project} = await fixture();
    const file = await controller.project.readFile('manuscript/第一章.md');
    const get = (key:string,...args:unknown[])=>handlers.get('workbench:'+key)!({},...args);
    const observer = vi.spyOn(controller.hub,'runObserver').mockResolvedValue({} as never);
    const assistant = vi.spyOn(controller.hub,'runTask').mockResolvedValue({} as never);
    for(const scope of [{},{projectRoot:project.root},{projectRoot:'/other',workId:'work-1'},{projectRoot:project.root,workId:'work-2'}]){
      await expect(get('runObserver',{...scope,mode:'manual',snapshot:{...file,filePath:file.path}})).rejects.toThrow(/作品|分部/);
      await expect(get('createContextPack',{...scope,task:'口吻',role:'editor',filePath:file.path,content:file.content})).rejects.toThrow(/作品|分部/);
      await expect(get('runAgent',{...scope,objective:'口吻',adapterId:'codex',role:'editor',scope:[file.path]})).rejects.toThrow(/作品|分部/);
      await expect(get('sendAgentMessage','abc','继续',scope)).rejects.toThrow(/作品|分部/);
    }
    expect(observer).not.toHaveBeenCalled();expect(assistant).not.toHaveBeenCalled();
  });
  it('核对磁盘和正在编辑的内容，过期快照不会变成当前稿意见或消耗次数', async () => {
    const {controller,project} = await fixture();
    const scope=visible(controller);
    const get = (key:string,...args:unknown[])=>handlers.get('workbench:'+key)!({},...args);
    const run = vi.spyOn(controller.hub,'runObserver').mockResolvedValue({} as never);
    const file = await controller.project.readFile('manuscript/第一章.md');
    const inspect = (content:string,hash=hashText(content))=>get('runObserver',{...scope,adapterId:'codex',mode:'manual',snapshot:{filePath:file.path,content,hash}});
    const read = (content:string)=>get('createContextPack',{...scope,task:'理解',role:'editor',filePath:file.path,content});
    const draft=file.content+'编辑中';
    await expect(inspect(draft)).rejects.toThrow('稿件');
    await expect(inspect(draft,file.hash)).rejects.toThrow('稿件');
    await expect(read(draft)).rejects.toThrow('稿件');
    await get('updateBufferState',{...scope,path:file.path,content:draft,hash:file.hash,dirty:true});
    await expect(inspect(file.content)).rejects.toThrow('稿件');
    await expect(read(file.content)).rejects.toThrow('稿件');
    expect(run).not.toHaveBeenCalled();
    const pack=await read(draft);
    expect(pack.items).toContainEqual(expect.objectContaining({kind:'current-buffer',content:draft}));
    await inspect(draft);
    expect(run).toHaveBeenCalledTimes(1);
    await get('updateBufferState',{...scope,path:file.path,content:file.content,hash:file.hash,dirty:false});
    await controller.project.writeFile(file.path,'外部刚更新');
    await expect(inspect(file.content)).rejects.toThrow('稿件');
    await expect(controller.hub.runTask({...scope,adapterId:'codex',role:'editor',objective:'理解',scope:[file.path],contextPack:pack,completionCriteria:[]})).rejects.toThrow(/变化|稿件/);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it('联合交付的前一章已变化或有未保存文字时，不得以末章仍匹配为由送出旧组', async()=>{
  const { controller } = await fixture();
  const a='manuscript/第一章.md', b='manuscript/第二章.md';
  await controller.project.writeFile(a,'甲章原文。');
  await controller.project.writeFile(b,'乙章原文。');
  const hashes=await controller.project.hashFiles([a,b]);
  const run=vi.spyOn(controller.hub,'runObserver').mockResolvedValue({id:'r'} as never);
  vi.spyOn(controller.hub,'waitForTask').mockResolvedValue(undefined);
  const send=(id:string,changedFiles:string[],deliveryHashes:Record<string,string>)=>
    controller.hub.onWriterCompleted?.({id,role:'writer',changedFiles,deliveryHashes,
      reviewAfter:{check:'full',adapter:'codex',interval:3,window:3}} as never);
  send('old',[a,b],{...hashes,[a]:'previous'});
  send('ok',[b],hashes);
  await vi.waitFor(()=>expect(run.mock.calls.some(([request])=>request.sourceWriterTaskId==='ok')).toBe(true),{timeout:8000});
  expect(run.mock.calls.map(([input])=>input.sourceWriterTaskId)).toEqual(['ok']);
  await handlers.get('workbench:updateBufferState')!({}, {...visible(controller),path:a,
    content:'还在写',hash:hashes[a],dirty:true});
  send('dirty',[a,b],hashes);send('last',[b],hashes);
  await vi.waitFor(()=>expect(run.mock.calls.some(([request])=>request.sourceWriterTaskId==='last')).toBe(true),{timeout:8000});
  expect(run.mock.calls.map(([input])=>input.sourceWriterTaskId)).toEqual(['ok','last']);
});
it('来自上一部旧弹窗的写入、偏好、提交和移入废纸篓一律不能落到后来打开的作品', async()=>{
 const {controller}=await fixture();
 const old=await controller.project.state();
 const scope={projectRoot:old.root,projectId:old.manifest.projectId,workId:old.manifest.activeWorkId,localCopyId:old.localCopyId};
 const before=(await controller.project.eventStore.view()).length;
 const bad=[{...scope,projectRoot:'different'},{...scope,projectId:'other'},{...scope,workId:'other'},undefined];
 for(const stale of bad){
  for(const [method,arg] of [
    ['updateTask',{title:'上一部的待办',status:'now'}],['updateGoal',{title:'过期目标'}],['upsertStyleRule',{category:'voice',text:'旧书规则'}],
    ['deleteStyleRule','style'],['activateWork','work-1'],['trashCurrentProject',{confirmation:'错误书名'}],
    ['trashProjectItem',{kind:'file',path:'manuscript/第一章.md'}],['restoreTrash','removed'],['gitCommit',{}],
    ['updateGitPolicy','local-only'],['observerSession','start'],['commentFeedback',{commentId:'old'}]
  ] as const)await expect(handlers.get('workbench:'+method)!({},arg,stale),method).rejects.toThrow('作品或分部');
  await expect(handlers.get('workbench:stopAllAgents')!({},stale)).rejects.toThrow('作品或分部');
 }
 expect((await controller.project.eventStore.view()).length).toBe(before);
 const saved=await handlers.get('workbench:upsertStyleRule')!({},{category:'voice',text:'本书规则'},scope);
 expect(saved.rules.map((rule:{text:string})=>rule.text)).toEqual(['本书规则']);
});

it('同一个作品的两个本机副本，草稿恢复点和回收内容各自独立，移走前者不删除备份',async()=>{
 const {controller,project}=await fixture();
 const file='manuscript/第一章.md';
 const {shell}=await import('electron');
 const trash=vi.mocked(shell.trashItem);trash.mockClear();
 const root=project.root,copy=root+'-copy';
 await cp(root,copy,{recursive:true});
 const handler=(key:string,...args:unknown[])=>handlers.get('workbench:'+key)!({},...args);
 const initial=visible(controller);
 await handler('updateBufferState',{...initial,path:'manuscript/未保存.md',content:'',dirty:false});
 await handler('createRecovery',{...initial,path:file,content:'原目录未保存的改动',reason:'test'});
 const [saved]=await handler('listRecovery',file,visible(controller));
 await controller.project.writeFile('manuscript/样本.txt','原稿里的样本。');
 const plan=await handler('analyzeTrash',{kind:'chapter',path:'manuscript/样本.txt'},initial);
 const {entry}=await handler('trashProjectItem',{kind:'chapter',path:plan.path,token:plan.token,confirmation:plan.title},initial);
 await controller.project.open(copy);
 const target=visible(controller);
 expect((await handler('listRecovery',file,visible(controller)))).toEqual([]);
 await expect(handler('restoreRecovery',saved,visible(controller))).rejects.toThrow('恢复点');
 expect(await handler('listTrash',visible(controller))).toEqual([]);
 await expect(handler('restoreTrash',entry.id,target)).rejects.toThrow('回收站');
 await handler('createRecovery',{...target,path:file,content:'副本的改动',reason:'test'});
 expect(await handler('listRecovery',file,visible(controller))).toHaveLength(1);
 await controller.project.open(root);
 expect((await handler('restoreRecovery',saved,visible(controller))).content).toBe('原目录未保存的改动');
 expect(await handler('listRecovery',file,visible(controller))).toHaveLength(1);
 expect(await handler('listTrash',visible(controller))).toHaveLength(1);
 await handler('trashCurrentProject',{confirmation:project.manifest.title},initial);
 expect(trash).toHaveBeenCalledTimes(1);
 expect(trash).toHaveBeenCalledWith(root);
 expect(controller.project.isActive).toBe(false);
 expect(await handler('resumeSession')).toBeNull();
});

it('原位置换成同名甚至同清单的目录后，旧的编辑窗口不能覆盖或移走新目录',async()=>{
 const {controller,project}=await fixture();
 const {shell}=await import('electron');
 const trash=vi.mocked(shell.trashItem);trash.mockClear();
 const root=project.root,copy=root+'-replacement';
 const scope=visible(controller);
 await handlers.get('workbench:updateBufferState')!({},{...scope,path:'manuscript/未保存.md',content:'',dirty:false});
 await cp(root,copy,{recursive:true});await rename(root,root+'-old');await rename(copy,root);
 await expect(controller.project.writeFile('manuscript/第一章.md','不应该被写入。')).rejects.toThrow('原作品目录');
 await expect(handlers.get('workbench:trashCurrentProject')!({},{confirmation:project.manifest.title},scope)).rejects.toThrow('原作品目录');
 expect(trash).not.toHaveBeenCalled();
});

it('文件已保存但写修改记录失败，回执仍保留新版本号，不让正常保存落入冲突',async()=>{
 const {controller,project}=await fixture();
 const file=await controller.project.readFile('manuscript/第一章.md');
 const save=handlers.get('workbench:writeFile')!;
 const append=vi.spyOn(controller.project.eventStore,'append').mockRejectedValueOnce(new Error('disk full'));
 const request={...visible(controller),path:file.path,content:'测试文本甲',expectedHash:file.hash};
 const receipt=await save({},request);
 expect(receipt.warning).toContain('已经保存');
 expect(receipt.hash).toBe(hashText(request.content));
 expect((await controller.project.readFile(file.path)).hash).toBe(receipt.hash);
 expect(await save({},{...request,content:'测试文本乙',expectedHash:receipt.hash})).toMatchObject({hash:hashText('测试文本乙')});
 expect(append).toHaveBeenCalledTimes(2);
});

it('作品盘断开，仍能停止助手、关闭随写检查并备份没有落盘的草稿',async()=>{
  const {controller, project}=await fixture();
  const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
  const scope=visible(controller);
  await call('observerSession','start',scope);
  const stop=vi.spyOn(controller.hub,'cancelAll');
  await rename(project.root,project.root+'-unplugged');
  await call('stopAllAgents',scope);
  expect(stop).toHaveBeenCalledOnce();
  expect((await call('observerSession','stop',scope)).active).toBe(false);
  expect((await call('observerSession','status',scope)).active).toBe(false);
  await expect(call('observerSession','start',scope)).rejects.toThrow('原作品目录');
  const path='manuscript/未保存.md';
  await call('createRecovery',{...scope,path,content:'最后一次手改',reason:'test'});
  const list=await controller.recovery.list(scope.projectId,path,scope.localCopyId);
  expect(list.some(entry=>entry.contentHash===hashText('最后一次手改'))).toBe(true);
});

it('同路径重开同一作品的另一份拷贝，不能续用上一个窗口的稿件、选材、审阅和导出授权',async()=>{
 const {controller,project}=await fixture();
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 const original=visible(controller),root=project.root;
 const file=await controller.project.readFile('manuscript/第一章.md');
 await call('updateBufferState',{...original,path:'manuscript/未保存.md',content:'',dirty:false});
 await cp(root,root+'-clone',{recursive:true});await rename(root,root+'-old');await rename(root+'-clone',root);
 await controller.project.open(root);
 const active=visible(controller);
 expect(active).toEqual({...original,localCopyId:expect.any(String)});
 expect(active.localCopyId).not.toEqual(original.localCopyId);
 const input={...original,path:file.path,expectedHash:file.hash,content:'不能带到复制件的稿子'};
 for(const name of ['writeFile','updateBufferState','createRecovery','moveFile','runAgent','runObserver','createContextPack','reviewBatch','acceptDelivery','acknowledgeChange','previewSubmission','exportSubmission','decideStory','updateWritingPlan']){
   await expect(call(name,input)).rejects.toThrow('已经切换');
 }
 await expect(call('sendAgentMessage','task','继续',original)).rejects.toThrow('已经切换');
 await expect(call('listRecovery',file.path,original)).rejects.toThrow('已经切换');
 expect((await controller.project.readFile(file.path)).hash).toBe(file.hash);
 const result=await call('writeFile',{...input,...active,content:'在新副本上主动修改'});
 expect(result.hash).toBe(hashText('在新副本上主动修改'));
});

it('手动连读保留作者预览的每一章版本，漏选、主章不符或混入其他章节时不能启动',async()=>{
 const {controller}=await fixture();
 const file='manuscript/第一章.md',next='manuscript/第二章.md';
 await controller.project.writeFile(file,'用于校验范围。');
 await controller.project.writeFile(next,'用于校验第二章。');
 const chapter=await controller.project.readFile(next);
 const hashes={[file]:(await controller.project.readFile(file)).hash,[next]:chapter.hash};
 const run=vi.spyOn(controller.hub,'runObserver').mockResolvedValue({id:'fake'} as never);
 const request={...visible(controller),adapterId:'codex',mode:'manual',reviewScope:'sequence',reviewPaths:[file,next],
   snapshot:{...chapter,filePath:next},expectedHashes:hashes,referenceHashes:{}};
 const call=(input:unknown)=>handlers.get('workbench:runObserver')!({},input);
 for(const expectedHashes of [undefined,{[next]:chapter.hash},{...hashes,[next]:hashes[file]},{...hashes,other:chapter.hash}])
    await expect(call({...request,expectedHashes})).rejects.toThrow('章节范围');
 await expect(call({...request,referenceHashes:hashes})).rejects.toThrow('章节范围');
 expect(run).not.toHaveBeenCalled();
 await call(request);
 expect(run.mock.calls[0][0]).toMatchObject({expectedHashes:hashes,referenceHashes:{},reviewPaths:[file,next]});
});

it('中断后保留当前稿与失败原因，用同一条日志结束委托，不记交付成功，拒绝旧稿、未保存与重复确认',async()=>{
  const {controller}=await fixture();
  const file='manuscript/第一章.md',scope=visible(controller);
  const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
  const book=controller.project;
  const before=await book.readFile(file);
  await book.writeFile(file,'验证中断后的检查版本。');
  const after=await book.readFile(file);
  const task=await call('updateTask',{title:'核对中断',status:'blocked',kind:'writing'},scope);
  const run={id:'pending-id',creativeTaskId:task.id,adapterId:'codex',role:'writer',state:'awaiting-author',objective:'测试任务',
    scope:[file],writePaths:[file],completionCriteria:[],startedAt:new Date().toISOString(),startHashes:{[file]:before.hash},
    deliveryHashes:{[file]:after.hash},changedFiles:[file],error:'完成后收尾失败'};
  await book.eventStore.append('agent.task',run as never,'agent');
  await book.eventStore.append('task.upsert',{...task,latestRunId:run.id},'agent');
  expect((await controller.hub.record(run.id))?.state).toBe('awaiting-author');
  const ack=(hashes:Record<string,string>)=>call('acknowledgeChange',{...scope,runId:run.id,hashes});
  await expect(ack({[file]:before.hash})).rejects.toThrow('重新检查');
  await call('updateBufferState',{...scope,path:file,content:'还有新的输入',dirty:true,hash:after.hash});
  await expect(ack(run.deliveryHashes)).rejects.toThrow('重新检查');
  await call('updateBufferState',{...scope,path:file,content:after.content,dirty:false,hash:after.hash});
  await expect(ack({...run.deliveryHashes,'../多余.md':before.hash})).rejects.toThrow('重新检查');
  const events=(await book.eventStore.view()).length;
  await ack(run.deliveryHashes);
  expect((await book.eventStore.view()).length).toBe(events+2);
  expect((await book.readFile(file)).content).toBe(after.content);
  const state=await book.state();
  const saved=state.tasks.find(x=>x.id===task.id)!;
  expect(saved.status).toBe('cancelled');
  expect(saved.authorAcceptedAt).toBeUndefined();
  expect(await controller.hub.record(run.id)).toMatchObject({state:'awaiting-author',error:run.error,
    inspectedAt:expect.any(String),inspectedVersions:run.deliveryHashes});
  await expect(ack(run.deliveryHashes)).rejects.toThrow('已处理');
});

it('多份前文只授权一章复核。同文改选另一章也必须重新预览', async () => {
  const {controller}=await fixture();
  const project=controller.project, scope=visible(controller);
  const first=await project.writeFile('manuscript/第一章.md','她曾带着两把伞。');
  const second=await project.writeFile('manuscript/第二章.md',first.content);
  await project.writeFile('manuscript/第三章.md','雨停了。');
  const last=await project.writeFile('manuscript/第四章.md','她去了哪里？');
  const probe=vi.fn(async()=>({available:false,reason:'已到测试连接'}));
  Object.assign(controller.hub,{adapters:new Map([['codex',{info:probe}]])});
  const task='接着写。';
  const intent={adapterId:'codex',completionCriteria:[],checkAfter:'full',reviewReferenceHash:second.hash,reviewReferencePath:second.path};
  const common={...scope,role:'writer',mode:'continue',writePaths:[last.path],readPaths:[first.path,second.path]};
  const prepare=(patch={})=>handlers.get('workbench:createContextPack')!({},{
    ...common,task,filePath:last.path,content:last.content,intent:{...intent,...patch},
  });
  const start=(contextPack:unknown,patch={})=>handlers.get('workbench:runAgent')!({},{
    ...common,...intent,scope:[last.path],objective:task,contextPack,...patch,
  });
  const pack={...await prepare(),previewed:true};
  expect(pack.plan.after).toMatchObject({referencePath:second.path,referenceHash:second.hash});
  expect(pack.plan.signature).not.toBe((await prepare({reviewReferencePath:first.path})).plan.signature);
  for(const change of [{reviewReferenceHash:undefined},{reviewReferencePath:undefined},
    {reviewReferencePath:last.path},{reviewReferencePath:''},{reviewReferenceHash:'old'}])
    await expect(prepare(change)).rejects.toThrow('对照章');
  await expect(start(pack,{reviewReferencePath:first.path})).rejects.toThrow('尚未调用模型');
  expect(probe).not.toHaveBeenCalled();
  await expect(start(pack)).rejects.toThrow('已到测试连接');
  expect(probe).toHaveBeenCalledTimes(1);
});

it('交稿对照跟随作者选中的那份原文，不能凭标题、邻章、排除项或旧预览扩大范围', async () => {
  const {controller}=await fixture();
  const project=controller.project;
  const scope=visible(controller);
  const ref=await project.writeFile('manuscript/第一章.md','# 第一章\n她在门口碰见了售票员。');
  const adjacent=await project.writeFile('manuscript/第二章.md','# 第二章\n大雨。');
  const primary=await project.writeFile('manuscript/第三章.md','# 第三章\n她回来时车已开了。');
  const probe=vi.fn(async()=>({available:false,reason:'已到测试连接'}));
  Object.assign(controller.hub,{adapters:new Map([['codex',{info:probe}]])});
  const task='续写下车后的事。';
  const intent={adapterId:'codex',completionCriteria:[],checkAfter:'full',reviewReferenceHash:ref.hash};
  const common={...scope,role:'writer',mode:'continue',writePaths:[primary.path],readPaths:[ref.path]};
  const prepare=(override={},request={})=>handlers.get('workbench:createContextPack')!({},{
    ...common,task,filePath:primary.path,content:primary.content,intent:{...intent,...override},...request,
  });
  const start=(contextPack:unknown,patch={})=>handlers.get('workbench:runAgent')!({},{
    ...common,...intent,scope:[primary.path],objective:task,contextPack,...patch,
  });
  const pack={...await prepare(),previewed:true};
  expect(pack.plan.after).toMatchObject({check:'full',referenceHash:ref.hash});
  expect(pack.plan.signature).not.toBe((await prepare({reviewReferenceHash:undefined})).plan.signature);
  for (const change of [{checkAfter:'manual'},{checkAfter:'reader'},{checkAfter:'changes'},{reviewReferenceHash:'旧版'}])
    await expect(prepare(change)).rejects.toThrow('对照章');
  await expect(start(pack,{reviewReferenceHash:undefined})).rejects.toThrow('尚未调用模型');
  const next=await prepare({reviewReferenceHash:adjacent.hash},{readPaths:[adjacent.path]});
  await expect(start(next,{reviewReferenceHash:adjacent.hash,readPaths:[adjacent.path]})).rejects.toThrow('对照章');
  const exclude=(changes:object)=>({...pack,items:pack.items.map((item:{source:string})=>
    item.source===ref.path?{...item,...changes}:item)});
  await expect(start(exclude({included:false}))).rejects.toThrow('对照章');
  await expect(start(exclude({truncated:true}))).rejects.toThrow('对照章');
  expect(probe).not.toHaveBeenCalled();
  await expect(start(pack)).rejects.toThrow('已到测试连接');
  await project.writeFile(ref.path,'# 第一章\n她已见过那个人。');
  await expect(start({...pack,previewed:false})).rejects.toThrow(/对照章|变动|变化|改变/);
  expect(probe).toHaveBeenCalledTimes(1);
});

it('本轮材料展示实际方法与模型。预览后切换模型、要求或交付策略在探测适配器前中止',async()=>{
  const {controller,project}=await fixture();
  const scope=visible(controller);
  const file=project.files.find(row=>row.category==='manuscript')!.path;
  const original=await controller.project.readFile(file);
  const launch=vi.fn(async()=>({available:false,reason:'已到测试连接'}));
  Object.assign(controller.hub,{adapters:new Map([['codex',{info:launch}]])});
  const initial=await controller.settings.get();
  const agents={...initial.agents,codexWriterModel:'test-writer',codexReviewModel:'test-review'};
  await controller.settings.update({agents,observer:{...initial.observer,adapter:'codex'}});
  const intent={adapterId:'codex',completionCriteria:['保留听觉细节'],checkAfter:'full'};
  const task='第一人称的市井轻喜剧';
  const common={...scope,role:'writer',mode:'continue',writePaths:[file],readPaths:[]};
  const prepare=(content=original.content)=>handlers.get('workbench:createContextPack')!({},{...common,task,filePath:file,content,intent});
  const updateBuffer=(content:string,dirty:boolean)=>handlers.get('workbench:updateBufferState')!({},{...scope,path:file,content,hash:original.hash,dirty});
  const draft=original.content+'\n我进门的时候，柜台后面那个人还在笑。';
  await updateBuffer(draft,true);
  const started=await prepare(draft);
  expect(started.plan.methods.map((item:{label:string})=>item.label)).toEqual(['接着写','视角限制','喜剧节奏']);
  await updateBuffer(original.content,false);
  const pack={...await prepare(),previewed:true};
  expect(pack.plan).toMatchObject({model:'test-writer',after:{check:'full',model:'test-review'},criteria:['保留听觉细节']});
  // Clearing the unsaved opening removes the continuation method. Only
  // the focus selected by this request is left in the preview.
  expect(pack.plan.methods.map((item:{label:string})=>item.label)).toEqual(['视角限制','喜剧节奏']);
  const start=(patch={})=>handlers.get('workbench:runAgent')!({},{...common,...intent,scope:[file],objective:task,contextPack:pack,...patch});
  await expect(start({checkAfter:'manual'})).rejects.toThrow('尚未调用模型');
  await expect(start({completionCriteria:['改掉声音']})).rejects.toThrow('尚未调用模型');
  await controller.settings.update({agents:{...agents,codexWriterModel:'test-next'}});
  await expect(start()).rejects.toThrow('尚未调用模型');
  expect(launch).not.toHaveBeenCalled();
  const latest={...await prepare(),previewed:true};
  expect(latest.plan.model).toBe('test-next');
  await expect(start({contextPack:latest})).rejects.toThrow('已到测试连接');
  expect(launch).toHaveBeenCalledOnce();
  expect((await controller.project.readFile(file)).hash).toBe(original.hash);
});

it('偏好另存按传入的选择导出，系统弹窗中取消后不生成文件',async()=>{
  const {controller}=await fixture();
  const scope=visible(controller);
  const profile=await handlers.get('workbench:upsertStyleRule')!({}, {text:'本部备忘',status:'candidate',evidence:['不要导出']},scope);
  const target=path.join(roots.at(-1)!,'偏好.json');
  const selection={selected:profile.rules.map(({id,updatedAt}:{id:string;updatedAt:string})=>({id,updatedAt})),includeEvidence:false};
  const handler=handlers.get('workbench:exportAuthorProfile')!;
  profileDialogs.showSaveDialog.mockResolvedValueOnce({canceled:true,filePath:target});
  expect(await handler({},{...scope,selection})).toBeNull();
  await expect(readFile(target)).rejects.toMatchObject({code:'ENOENT'});
  profileDialogs.showSaveDialog.mockResolvedValueOnce({canceled:false,filePath:target});
  expect(await handler({},{...scope,selection})).toBe(target);
  const text=await readFile(target,'utf8');
  expect(text).toContain('本部备忘');
  expect(text).not.toContain('不要导出');
});

it.each(['exportAuthorProfile','importAuthorProfile'])('系统选文件期间目录被相同路径的副本替换，%s 停止',async name=>{
  const {controller}=await fixture();
  const scope=visible(controller);
  const base=roots.at(-1)!;
  await handlers.get('workbench:upsertStyleRule')!({}, {text:'默认规则',status:'confirmed'},scope);
  const changed=path.join(base,'原件');
  const target=path.join(base,'档案.json');
  const replace=async()=>{
    await rename(scope.projectRoot,changed);
    await cp(changed,scope.projectRoot,{recursive:true});
    return {canceled:false,filePath:target,filePaths:[target]};
  };
  const dialog=name==='exportAuthorProfile'?profileDialogs.showSaveDialog:profileDialogs.showOpenDialog;
  dialog.mockImplementationOnce(replace);
  await expect(handlers.get('workbench:'+name)!({},scope)).rejects.toThrow(/已移动或被替换/);
  await expect(readFile(target)).rejects.toMatchObject({code:'ENOENT'});
  const manifest=path.join('.novel','manifest.json');
  expect(await readFile(path.join(scope.projectRoot,manifest),'utf8')).toBe(await readFile(path.join(changed,manifest),'utf8'));
});

it('材料准备期间任务被改，持久化前再次检查，运行、意见与旧范围都不落盘',async()=>{
 const {controller}=await fixture(),scope=visible(controller);
 const update=handlers.get('workbench:updateTask')!;
 const base=await update({},{title:'保留开头',status:'next',kind:'revision',assignee:'writer'},scope);
 const newer=await update({},{id:base.id,title:'撤掉开头',expectedUpdatedAt:base.updatedAt},scope);
 const record={id:'stale',workId:scope.workId,objective:base.title,role:'writer',state:'running',writePaths:['manuscript/一.md']} as AgentTaskRecord;
 await expect(controller.hub.beforeStart!(record,{...scope,creativeTaskId:base.id,taskVersion:base.updatedAt,
   role:'writer',adapterId:'codex',objective:base.title,scope:[],completionCriteria:[]})).rejects.toThrow('任务要求已变化');
 const state=await controller.project.state();
 expect(state.tasks.find(row=>row.id===base.id)).toMatchObject({title:newer.title,updatedAt:newer.updatedAt});
 expect(state.agentTasks.find(row=>row.id===record.id)).toBeUndefined();
});

it('回收和恢复同书的单章保留随写审阅会话，只有改换作品才重置',async()=>{
 const {controller}=await fixture(),scope=visible(controller);
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 await call('updateBufferState',{...scope,path:'manuscript/未保存.md',dirty:false,hash:'saved'});
 await call('observerSession','start',scope);
 const item={kind:'file',path:'manuscript/第一章.md'};
 const preview=await call('analyzeTrash',item,scope);
 const result=await call('trashProjectItem',{...item,token:preview.token,confirmation:preview.title},scope);
 for(const name of ['trashPath','references','filePaths','localCopyId','digest']){
   expect(result.entry).not.toHaveProperty(name);
   expect((await call('listTrash',scope))[0]).not.toHaveProperty(name);
 }
 expect((await call('observerSession','status',scope)).active).toBe(true);
 await call('restoreTrash',result.entry.id,scope);
 expect((await call('observerSession','status',scope)).active).toBe(true);
});

it.each(['copy','path','legacy'])('本轮版本查看拒绝旁支和无归属的旧备份 %s，仅匹配当前副本、本章及有效改名链',async mode=>{
 const {controller,project}=await fixture();
 const root=controller.project;
 const file='manuscript/第一章.md',source='旧的本机样本'+mode;
 const record:AgentTaskRecord={id:'copy-proof',role:'writer',adapterId:'codex',state:'completed',
   objective:'核实差异',scope:[file],writePaths:[file],changedFiles:[file],workId:project.manifest.activeWorkId,
   startedAt:new Date().toISOString(),startHashes:{[file]:hashText(source)},completionCriteria:[],deliveryHashes:{[file]:(await root.readFile(file)).hash}};
 await controller.recovery.create(project.manifest.projectId,mode==='path'?'manuscript/另章.md':file,source,'before-writer',false,
   mode==='legacy'?undefined:root.localCopyId);
 await root.eventStore.append('agent.task',record,'agent');
 if(mode==='copy'){
  const copied=project.root+'-copy';
  await cp(project.root,copied,{recursive:true});await root.open(copied);
 }
 const run=()=>handlers.get('workbench:runVersions')!({},record.id,file,visible(controller));
 await expect(run()).rejects.toThrow(/备份|快照/);
 await controller.recovery.create(project.manifest.projectId,file,source,'before-writer',false,root.localCopyId);
 expect((await run()).oldContent).toBe(source);
});

it('讨论里找章的桌面入口从本部各章找线索，不带入大纲、未保存章、批注或其他作品',async()=>{
 const {controller}=await fixture();
 const scope=visible(controller);
 const lookup=(view=scope)=>handlers.get('workbench:findDiscussionPages')!({},
   {text:'帆船到哪儿去了',order:'oldest',omit:'manuscript/第二章.md'},view);
 await controller.project.writeFile('manuscript/第一章.md','帆船到港。<!--没有系牢-->');
 await controller.project.writeFile('manuscript/第二章.md','帆船停靠。');
 await controller.project.writeFile('manuscript/第三章.md','帆船回来。');
 await controller.project.writeFile('planning/下一步.md','帆船搁浅。');
 const result=await lookup();
 expect(result.hits.map((hit:{path:string})=>hit.path)).toEqual(['manuscript/第一章.md','manuscript/第三章.md']);
 expect(JSON.stringify(result)).not.toMatch(/停靠|系牢|搁浅/);
 expect(result.hits[0].hash).toBe(hashText('帆船到港。<!--没有系牢-->'));
 await expect(lookup({...scope,workId:'expired'})).rejects.toThrow('已');
 await expect(lookup({...scope,localCopyId:'other'})).rejects.toThrow('已');
});

it('查前文的桌面入口只读取前章正文，过滤后文、规划和失效窗口',async()=>{
 const {controller}=await fixture();
 const scope=visible(controller);
 const lookup=(path:string,view=scope)=>handlers.get('workbench:previousMentions')!({},{path,term:'燕归'},view);
 await controller.project.writeFile('manuscript/第一章.md','燕归到家。');
 await controller.project.writeFile('manuscript/第二章.md','燕归开窗。');
 await controller.project.writeFile('manuscript/第三章.md','燕归在后文。');
 await controller.project.writeFile('planning/下一步.md','燕归在计划里。');
 const earlier=await lookup('manuscript/第二章.md');
 expect(earlier.hits.map((item:{path:string})=>item.path)).toEqual(['manuscript/第一章.md']);
 const phrases=(view=scope)=>handlers.get('workbench:previousMentions')!({},
   {path:'manuscript/第二章.md',term:'燕归来时，在后文。在计划里。',phrases:true},view);
 const evidence=await phrases();
 expect(evidence.hits.map((item:{path:string})=>item.path)).toEqual(['manuscript/第一章.md']);
 expect(evidence.hits[0]).toMatchObject({quote:'燕归',after:'到家。'});
 await expect(phrases({...scope,workId:'expired'})).rejects.toThrow('已');
 await expect(lookup('planning/下一步.md')).rejects.toThrow('正文');
 await expect(lookup('manuscript/第二章.md',{...scope,workId:'expired'})).rejects.toThrow('已');
});

import { readingFixture } from './reading-fixture';
import { checkAuthorRevision } from '../src/shared/author-revision';
it('按作者阅读意见准备改稿，登记前当前章已发生变化，旧审阅不能再开任务',async()=>{
 const {controller}=await fixture(),scope=visible(controller);
 const file='manuscript/第一章.md';
 const quote='她打开门，收了伞。';
 await controller.project.writeFile(file,quote);
 const report=readingFixture([file],hashText(quote),quote);
 await controller.project.eventStore.append('review.report',report as never,'observer');
 const incomplete=await controller.project.state();
 expect(incomplete.reviews?.[0].status).toBe('incomplete');
 const call={phase:'独立阅读',startedAt:'2',endedAt:'3',promptCharacters:120};
 await controller.project.eventStore.append('agent.task',{
   id:report.taskId,workId:scope.workId,scope:[file],role:'observer',state:'completed',snapshotHash:hashText(quote),endedAt:'3',
   calls:[call,{...call,phase:'依据复核'}],
 } as never,'observer');
 const current=await controller.project.state();
 expect(current.reviews?.[0].status).toBe('clear');
 const record={id:'draft-author',workId:scope.workId,role:'writer',objective:'只调整动作',state:'running',writePaths:[file],authorReviewId:report.id,mode:'revise'} as AgentTaskRecord;
 checkAuthorRevision(current,record,[file]);
 await controller.project.writeFile(file,quote+'临时测试变更');
 await expect(controller.hub.beforeStart!(record,{...scope,role:'writer',adapterId:'codex',mode:'revise',objective:record.objective,scope:[file],writePaths:[file],authorReviewId:report.id,completionCriteria:[]})).rejects.toThrow(/审阅|当前版本/);
 const after=await controller.project.state();
 expect(after.agentTasks.some(row=>row.id===record.id)).toBe(false);
 expect(after.tasks).toEqual(current.tasks);
});

it('任务表单只能关联当前作品里的文件，不能用定位操作暗中指定读写范围',async()=>{
 const {controller}=await fixture(),scope=visible(controller);
 const update=handlers.get('workbench:updateTask')!;
 const path='manuscript/第一章.md';
 for(const fields of [{readPaths:[path]},{writePaths:[path]},{links:['manuscript/未建章.md']},{links:['planning/../manuscript/第一章.md']}]){
   await expect(update({},{title:'改变范围',...fields},scope)).rejects.toThrow(/文件|关联/);
 }
 const task=await update({},{title:'对照开篇',links:[path,path]},scope);
 expect(task.links).toEqual([path]);
 expect(task.readPaths).toBeUndefined();
 expect(task.writePaths).toBeUndefined();
 expect((await controller.project.state()).tasks.some(row=>row.title==='改变范围')).toBe(false);
});

it('关闭时等已受理的正文落盘和事件操作收尾，不能在写入中间释放监听或丢掉后来的输入',async()=>{
  const {controller,project}=await fixture();
  const scope=visible(controller);
  const original=await controller.project.readFile(project.files.find(file=>file.category==='manuscript')!.path);
  const started=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const append=controller.project.eventStore.append.bind(controller.project.eventStore);
  vi.spyOn(controller.project.eventStore,'append').mockImplementationOnce(async(...args)=>{
    started.resolve();
    await resume.promise;
    return append(...args);
  });
  const close=vi.fn(async()=>{});
  Object.assign(controller,{watcher:{close}});
  const writing=handlers.get('workbench:writeFile')!({},{...scope,path:original.path,content:'这一行已经写入',expectedHash:original.hash});
  await started.promise;
  await handlers.get('workbench:updateBufferState')!({},{...scope,path:original.path,content:'这一行已经写入，另有一行',dirty:true,hash:original.hash});
  const create=vi.spyOn(controller.recovery,'create');
  const quitting=controller.prepareToClose();
  try{
    expect(create).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await expect(handlers.get('workbench:updateBufferState')!({},{...scope,path:original.path,dirty:false})).rejects.toThrow('退出');
  }finally{resume.resolve();await Promise.all([writing,quitting]);}
  expect(close).toHaveBeenCalledOnce();
  const entries=await controller.recovery.list(project.manifest.projectId,original.path,scope.localCopyId);
  const saved=await controller.recovery.restore(project.manifest.projectId,entries[0].id,scope.localCopyId);
  expect(saved.content).toBe('这一行已经写入，另有一行');
});
it('残缺的编辑状态不能覆盖可恢复的最后一句。读完的干净正文从缓存释放',async()=>{
 const {controller}=await fixture();
 const update=handlers.get('workbench:updateBufferState')!;
 const draft={...visible(controller),path:'manuscript/未保存.md',hash:'missing'};
 await expect(update({},{...draft,dirty:true})).rejects.toThrow(/缺少|不完整/);
 expect((await handlers.get('workbench:resumeSession')!({})).draft.content).toBe('尚未保存的最后一句');
 await update({},{...draft,content:'已保存',dirty:false});
 expect(Reflect.get(controller,'buffers').size).toBe(0);
 expect((await handlers.get('workbench:resumeSession')!({})).activePath).toBe(draft.path);
 await controller.prepareToClose();
});

it('即使原稿从磁盘消失仍可读备份，另存重新验证路径与内容且不能覆盖在场文件或创建作品内文件',async()=>{
 const {controller,project}=await fixture();
 const scope=visible(controller);
 const file=project.files.find(item=>item.category==='manuscript')!.path;
 const content='\ufeff恢复用字节\r\n\r\n含有换行 \r\n';
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 await call('createRecovery',{...scope,path:file,content,reason:'session-end',sessionEnd:true});
 const entry=(await call('listRecovery',undefined,scope))[0];
 expect(entry.path).toBe(file);
 const ref={id:entry.id,path:entry.path,contentHash:entry.contentHash};
 await expect(call('restoreRecovery',{...ref,contentHash:'replaced'},scope)).rejects.toThrow('变化');
 await expect(call('restoreRecovery',{...ref,legacy:true},scope)).rejects.toThrow('变化');
 await rm(path.join(scope.projectRoot,file));
 await expect(call('restoreRecovery',ref,scope)).rejects.toThrow();
 await expect(call('readBackup',ref,scope)).resolves.toBe(content);
 await expect(call('readBackup',{...ref,contentHash:'others'},scope)).rejects.toThrow('变化');
 await expect(call('readBackup',{...ref,path:'manuscript/另一章.md'},scope)).rejects.toThrow('变化');
 const target=path.join(path.dirname(scope.projectRoot),'备份.txt');
 profileDialogs.showSaveDialog.mockResolvedValueOnce({canceled:true});
 expect(await call('exportBackup',ref,scope)).toBeNull();
 profileDialogs.showSaveDialog.mockResolvedValueOnce({filePath:path.join(scope.projectRoot,file)});
 await expect(call('exportBackup',ref,scope)).rejects.toThrow('作品目录外');
 profileDialogs.showSaveDialog.mockResolvedValueOnce({filePath:target});
 expect(await call('exportBackup',ref,scope)).toBe(target);
 expect(await readFile(target,'utf8')).toBe(content);
 profileDialogs.showSaveDialog.mockResolvedValueOnce({filePath:target});
 await expect(call('exportBackup',ref,scope)).rejects.toThrow('未覆盖');
 await expect(readFile(path.join(scope.projectRoot,file),'utf8')).rejects.toMatchObject({code:'ENOENT'});
 await expect(call('readBackup',ref,{...scope,localCopyId:'other'})).rejects.toThrow('旧窗口');
 await controller.prepareToClose();
});
it('同一系列换部不能拿旧标识看稿或另存，旧稿后来移到新名必须重看', async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'xuzhou-library-'));roots.push(dir);
 const controller=new WorkbenchController(path.join(dir,'data'));controller.register();
 const state=await controller.project.create({root:path.join(dir,'series'),title:'复验',kind:'series'});
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 const file=state.files.find(item=>item.category==='manuscript')!.path,scope=visible(controller);
 const {hash}=await controller.project.readFile(file);
 await call('createRecovery',{...scope,path:file,content:'旧版样本',reason:'window-blur'});
 const ref=(await call('listRecovery',undefined,scope))[0];
 const to=path.posix.join(path.posix.dirname(file),'新章名.md');
 await call('moveFile',{...scope,from:file,to,expectedHash:hash});
 await expect(call('readBackup',ref,scope)).rejects.toThrow('变化');
 await expect(call('readBackup',{...ref,path:to},scope)).resolves.toBe('旧版样本');
 await call('addWork','下一部',scope);
 expect(await call('listRecovery',undefined,visible(controller))).toEqual([]);
 await expect(call('readBackup',{...ref,path:to},visible(controller))).rejects.toThrow();
 profileDialogs.showSaveDialog.mockClear();
 await expect(call('exportBackup',{...ref,path:to},visible(controller))).rejects.toThrow();
 expect(profileDialogs.showSaveDialog).not.toHaveBeenCalled();
 await controller.prepareToClose();
});

it('已有写入等待超时后仍接受新输入，可重试退出，第一次的迟到结果不会取消新操作', async()=>{
 const {controller,project}=await fixture();
 const scope=visible(controller);
 const resume=Promise.withResolvers<void>();
 const create=vi.spyOn(controller.recovery,'create').mockImplementationOnce(()=>resume.promise);
 const cancel=vi.spyOn(controller.hub,'cancelAll').mockResolvedValue(undefined);
 const close=vi.fn(async()=>{});
 Object.assign(controller,{watcher:{close}});
 const file='manuscript/未保存.md';
 const pending=handlers.get('workbench:createRecovery')!({},{...scope,path:file,content:'旧输入',reason:'window-blur'});
 expect(create).toHaveBeenCalledOnce();
 vi.useFakeTimers();
 try{
   const failure=expect(controller.prepareToClose()).rejects.toThrow('保存结束');
   await vi.advanceTimersByTimeAsync(8000);
   await failure;
   expect(create).toHaveBeenCalledOnce();
   expect(cancel).not.toHaveBeenCalled();
   expect(close).not.toHaveBeenCalled();
   await handlers.get('workbench:updateBufferState')!({},{...scope,path:file,dirty:true,hash:'missing',content:'超时之后的修改'});
   expect(vi.getTimerCount()).toBe(0);
 }finally{
   vi.useRealTimers();
   resume.resolve();
   await pending;
 }
 expect(cancel).not.toHaveBeenCalled();
 await controller.prepareToClose();
 expect(close).toHaveBeenCalledOnce();
 expect(cancel).toHaveBeenCalledOnce();
 const [last]=await controller.recovery.list(project.manifest.projectId,file,scope.localCopyId);
 expect(last.reason).toBe('session-end');
 expect((await controller.recovery.restore(project.manifest.projectId,last.id,scope.localCopyId)).content).toBe('超时之后的修改');
});
it('首页只返回本副本可能需要比较的编辑稿，完整历史仍保留旧版和助手稿',async()=>{
 const {controller,project}=await fixture();
 const scope=visible(controller),file='manuscript/第一章.md';
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 await controller.recovery.create(project.manifest.projectId,file,'未标副本','session-end',true);
 for(const [reason,content] of [['before-writer','原字句'],['save-failed','原字句'],['after-writer','助手稿']])
   await call('createRecovery',{...scope,path:file,reason,content});
 expect((await call('listRecovery',{kind:'drafts'},scope)).map((entry:{reason:string})=>entry.reason)).toEqual(['save-failed']);
 expect((await call('listRecovery',undefined,scope))).toHaveLength(4);
 await expect(call('listRecovery',{kind:'other'},scope)).rejects.toThrow();
 await controller.prepareToClose();
});

it('中断恢复只认哈希匹配的底稿。手动合并和编辑稿分别备份，遇到乱码文件也能返回两稿',async()=>{
 const {controller,project}=await fixture();
 const scope=visible(controller),file='manuscript/第一章.md';
 const disk=await controller.project.readFile(file);
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 await call('updateBufferState',{...scope,path:'manuscript/未保存.md',dirty:false,hash:'missing'});
 const typing={...scope,path:file,content:'原编辑稿',dirty:true,hash:disk.hash};
 await call('updateBufferState',{...typing,baseContent:'错误底稿'});
 expect((await call('resumeSession')).draft.baseContent).toBeUndefined();
 await call('updateBufferState',{...typing,baseContent:disk.content});
 const mergeDraft={content:'手动合并的那句',comparedHash:hashText('另一稿')};
 await call('updateBufferState',{...typing,mergeDraft});
 await controller.project.writeFile(file,'另一稿');
 expect((await call('resumeSession')).draft).toMatchObject({content:typing.content,hash:disk.hash,baseContent:disk.content,mergeDraft,disk:{content:'另一稿'}});
 const {writeFile}=await import('node:fs/promises');
 await writeFile(path.join(scope.projectRoot,file),Buffer.from([0xfe,0xff,1]));
 const restored=await call('resumeSession');
 expect(restored.draft).toMatchObject({content:typing.content,unreadable:true,mergeDraft,baseContent:disk.content});
 expect(restored.draft.disk).toBeUndefined();
 await controller.prepareToClose();
 const entries=await controller.recovery.list(project.manifest.projectId,file,scope.localCopyId);
 const data=await Promise.all(entries.map(entry=>controller.recovery.restore(project.manifest.projectId,entry.id,scope.localCopyId)));
 expect(data.map(({content})=>content).sort()).toEqual([typing.content,mergeDraft.content].sort());
 expect(await readFile(path.join(scope.projectRoot,file))).toEqual(Buffer.from([0xfe,0xff,1]));
});

it('原章在回收站时，同名新稿不能取用它的备份或旧授权；恢复后两条改名链各自可追溯',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'xuzhou-branch-'));roots.push(dir);
 const controller=new WorkbenchController(path.join(dir,'data'));controller.register();
 const book=controller.project;
 const state=await book.create({root:path.join(dir,'book'),title:'同名回归',kind:'novel'});
 const call=(name:string,...args:unknown[])=>handlers.get('workbench:'+name)!({},...args);
 const file=state.files.find(item=>item.category==='manuscript')!.path,scope=visible(controller);
 const {hash}=await book.writeFile(file,'原稿字节。');
 await book.eventStore.append('agent.task',{id:'old-run',role:'writer',state:'completed',workId:scope.workId,scope:[file],changedFiles:[file],writePaths:[file],startHashes:{[file]:hash},deliveryHashes:{[file]:hash},completionCriteria:[],startedAt:'1',endedAt:'2',objective:'旧授权',adapterId:'codex'},'agent');
 expect((await controller.hub.record('old-run'))?.writePaths).toEqual([file]);
 const backup=async(content:string)=>call('createRecovery',{...scope,path:file,content,reason:'window-blur'});
 const list=(name?:string)=>call('listRecovery',name,scope);
 await backup('给原稿的备份');
 const [old]=await list(file);
 const input={kind:'chapter',path:file};
 const impact=await call('analyzeTrash',input,scope);
 const {entry}=await call('trashProjectItem',{...input,confirmation:impact.title,token:impact.token},scope);
 await book.writeFile(file,'原稿字节。',undefined,true);
 expect((await controller.hub.record('old-run'))?.writePaths).toEqual([]);
 expect(await list(file)).toEqual([]);
 const [removed]=await list();
 expect(removed).toMatchObject({id:old.id,path:file,detached:true});
 await expect(call('readBackup',removed,scope)).resolves.toBe('给原稿的备份');
 await expect(call('restoreRecovery',removed,scope)).rejects.toThrow(/回收|移走/);
 await expect(call('restoreRecovery',old,scope)).rejects.toThrow(/变化/);
 await backup('同名新稿的备份');
 const [second]=await list(file);
 const other='manuscript/另一个第一章.md';
 await call('moveFile',{...scope,from:file,to:other,expectedHash:hash});
 expect((await list(other)).some((row:{id:string})=>row.id===old.id)).toBe(false);
 await call('restoreTrash',entry.id,scope);
 const final='manuscript/开头.md';
 await call('moveFile',{...scope,from:file,to:final,expectedHash:hash});
 expect((await list(final)).some((row:{id:string})=>row.id===old.id)).toBe(true);
 expect((await list(final)).some((row:{id:string})=>row.id===second.id)).toBe(false);
 await expect(call('restoreRecovery',{...old,path:final},scope)).resolves.toMatchObject({content:'给原稿的备份'});
 await expect(call('restoreRecovery',{...second,path:other},scope)).resolves.toMatchObject({content:'同名新稿的备份'});
 await expect(call('restoreRecovery',{...old,path:other},scope)).rejects.toThrow(/变化/);
 await controller.prepareToClose();
});
