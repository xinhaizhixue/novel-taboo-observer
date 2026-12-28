import { ProjectTrashStore } from '../electron/main/trash';
import {readingFixture} from './reading-fixture';
import { commentVersion } from '../src/shared/comment-decisions';
import { AuthorProfileStore } from '../electron/main/profile.js';
import { ContextAssembler } from '../electron/main/context.js';
import { EventChanges } from '../electron/main/events.js';
import { recordFeedback,recordTask } from '../electron/main/decisions.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentHub } from '../electron/main/agents/hub.js';
import type { AgentAdapter, AdapterRunOptions, AdapterRunResult } from '../electron/main/agents/adapter.js';
import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';

const roots: string[] = [];
const hubs: AgentHub[] = [];
function append(path: string, replacement: string) {
  return JSON.stringify({ summary: '测试交付', files: [{path, changes: [{kind: 'append', original: '', replacement}]}], notes: [] });
}
const continueText=(text:string)=>JSON.stringify({action:'write',text});
const cleanReview = JSON.stringify({ summary: '快照审读完成', reviewResult: 'not-applicable', comments: [] });

async function settled(hub: AgentHub) {
  const deadline = Date.now() + 4000;
  while (hub.hasActiveTasks && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(hub.hasActiveTasks).toBe(false);
}

afterEach(async () => {
  for (const hub of hubs.splice(0)) { await hub.cancelAll(); await settled(hub); }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(timeoutSecond?: 'before-reply' | 'after-progress') {
  const base = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-author-concurrency-'));
  roots.push(base);
  const project = new ProjectService('author-concurrency');
  await project.create({ root: path.join(base, 'novel'), title: '并发编辑测试', kind: 'series' });
  const runs: Array<{ options: AdapterRunOptions; finish(text?: string): void }> = [];
  const evidenceRuns: AdapterRunOptions[] = [];
  const adapter: AgentAdapter = {
    id: 'codex',
    info: async () => ({ id: 'codex', name: 'Controlled adapter', command: 'controlled', available: true, capabilities: { persistentSession: true, resumeSession: true, appendMessage: false, cancel: true, structuredOutput: true, fileModification: true, interAgentMessaging: false, approvalEvents: false, usage: false } }),
    run: (options) => {
      let finish!: (value: Awaited<AdapterRunResult['completed']>) => void;
      const completed = new Promise<Awaited<AdapterRunResult['completed']>>((resolve) => { finish = resolve; });
      const result = (text: string, exitCode = 0) => ({ sessionId: options.sessionId || 'controlled-session', finalMessage: text, exitCode, raw: [] });
      if (!options.pureText && options.prompt.startsWith('你是独立的中文长篇小说审读者 Observer')) {
        evidenceRuns.push(options);
        if(timeoutSecond){
          const line=timeoutSecond==='before-reply'
            ? 'Agent 启动超过 600 秒仍没有模型输出，正在停止本次任务。' : '已 180 秒没有新进展';
          timeoutSecond=undefined;
          finish({...result('',124),raw:[line]});
        }else finish(result(cleanReview));
      }
      else runs.push({ options, finish: (text = cleanReview) => {
        if (options.pureText) {
          const windows = [...options.prompt.matchAll(/### ([^\n]+?) · 阅读段 (\d+)\/\d+ · UTF-16 \d+-\d+\n([\s\S]*?)(?=\n\n### |$)/g)];
          const paths = [...new Set(windows.map((match) => match[1]))];
          const readings = paths.map((filePath) => {
            const parts = windows.filter((match) => match[1] === filePath);
            return { filePath, quote: parts[0][3].trim(), understanding: '逐段核对这一章从开场到结尾的行动、人物位置、目的和结果，现有夹具只用于检验并发归因，不评价文学质量。',
              sceneTrace: parts.map((part) => ({ windowIndex: Number(part[2]), quote: part[3].trim(), placeAndPeople: '人物位于当前场景', immediateGoal: '完成眼前任务', actionAndResult: '动作带来结果', bridge: '承接相邻阅读段', clarity: 'clear', readerQuestion: '' })), dialogueChecks: [], frictions: [] };
          });
          finish(result(JSON.stringify({ readings })));
        } else finish(result(text));
      } });
      return { completed, process: { kill: () => { finish(result('', 143)); return true; } } as never };
    }
  };
  const appData = path.join(base, 'runtime');
  const hub = new AgentHub(appData, project, [adapter]);
  hubs.push(hub);
  const file = 'manuscript/work-1/第一章.md';
  await project.writeFile(file, '# 第一章\n\n用于验证归因的临时测试文本。');
  const observe = async () => {
    const source = await project.readFile(file);
    return hub.runObserver({ adapterId: 'codex', mode: 'manual', snapshot: { id: 'immutable-snapshot', filePath: file, content: source.content, hash: source.hash, editorVersion: 1, createdAt: new Date().toISOString() } });
  };
  return { project, hub, runs, file, observe, evidenceRuns };
}

describe('作者编辑与 Agent 修改的归因', () => {
  it('Observer 审读时，作者可保存、创建和重命名其他文件', async () => {
    const { project, hub, runs, file, observe } = await fixture();
    await project.writeFile('planning/旧计划.md', '旧计划');
    const task = await observe();
    expect(runs[0].options.readOnly).toBe(true);
    await project.writeFile(file, '# 作者继续写\n\n新的正文。');
    await project.writeFile('manuscript/work-1/第二章.md', '# 第二章', undefined, true);
    await project.moveFile('planning/旧计划.md', 'planning/新计划.md');
    runs[0].finish();
    await settled(hub);
    const result = await hub.record(task.id);
    expect(result?.state).toBe('completed');
    expect(result?.changedFiles).toEqual([]);
    expect(result?.verifiedTextFiles).toEqual([]);
    expect(result?.concurrentAuthorFiles?.sort()).toEqual([file, 'manuscript/work-1/第二章.md', 'planning/旧计划.md', 'planning/新计划.md'].sort());
    expect(result?.error).toBeUndefined();
  });

  it('不把作者保存后再次发生的外部改动误认为作者写入', async () => {
    const { project, hub, runs, file, observe } = await fixture();
    const task = await observe();
    await project.writeFile(file, '作者确认写入的版本');
    await writeFile(path.join(project.activeRoot, file), '另一个进程随后写入');
    // A forged repository event must not manufacture a trusted receipt.
    await project.eventStore.append('file.changed', { path: file, origin: 'author', hash: hashText('另一个进程随后写入') }, 'author');
    runs[0].finish();
    await settled(hub);
    const result = await hub.record(task.id);
    expect(result?.state).toBe('awaiting-author');
    expect(result?.changedFiles).toEqual([file]);
    expect(result?.concurrentAuthorFiles).toEqual([]);
  });

  it('冲突拒写不会产生作者回执，先前保存也不能掩盖本次未知修改', async () => {
    const { project, hub, runs, file, observe } = await fixture();
    await project.writeFile(file, '先前作者版本');
    const original = await project.readFile(file);
    const task = await observe();
    await writeFile(path.join(project.activeRoot, file), '未知写入');
    const rejected = await project.writeFile(file, '没有真正保存的版本', original.hash);
    expect(rejected).toHaveProperty('conflict');
    runs[0].finish();
    await settled(hub);
    expect(await hub.record(task.id)).toMatchObject({ state: 'awaiting-author', changedFiles: [file], concurrentAuthorFiles: [] });
  });

  it('同一会话续接时重新划定作者编辑边界', async () => {
    const { project, hub, runs, file } = await fixture();
    const task = await hub.runTask({ adapterId: 'codex', role: 'editor', objective: '只读审校', scope: [file],readPaths:[file], completionCriteria: [] });
    runs[0].finish(JSON.stringify({summary:'第一次完成',limits:['测试材料太短'],items:[]}));
    await settled(hub);
    const nextRun = await hub.sendMessage(task.id, '继续审校');
    expect(nextRun.id).not.toBe(task.id);
    expect(nextRun.parentRunId).toBe(task.id);
    await project.writeFile('planning/后续计划.md', '作者补充的计划');
    runs[1].finish(JSON.stringify({summary:'续接完成',limits:['测试材料太短'],items:[]}));
    await settled(hub);
    expect(await hub.record(task.id)).toMatchObject({ state: 'completed', changedFiles: [], concurrentAuthorFiles: [] });
    expect(await hub.record(nextRun.id)).toMatchObject({ state: 'completed', changedFiles: [], concurrentAuthorFiles: ['planning/后续计划.md'] });
  });

  it('Writer 自己的写入仍保留，作者在别处创建章节不触发越权', async () => {
    const { project, hub, runs, file } = await fixture();
    const task = await hub.runTask({ adapterId: 'codex', role: 'writer', objective: '续写当前章', scope: [file], completionCriteria: [] });
    expect(runs[0].options.readOnly).toBe(true);
    expect(runs[0].options.root).not.toBe(project.activeRoot);
    await project.writeFile('planning/本轮备注.md', '作者自己写的说明');
    runs[0].finish(append(file, 'Writer 写入的正文'));
    await settled(hub);
    expect(await hub.record(task.id)).toMatchObject({ state: 'completed', changedFiles: [file], concurrentAuthorFiles: ['planning/本轮备注.md'] });
  });

  it('另一部和工作区说明变动不进入本轮，也不读取或统计其他分部的内容', async () => {
    const { project, hub, runs, observe } = await fixture();
    await project.addWork('另册');
    await project.activateWork('work-1');
    const sibling='manuscript/work-2/第一章.md';
    const task=await observe();
    const read=vi.spyOn(project,'readFile');
    const count=project.indexStats.digestReads;
    await writeFile(path.join(project.activeRoot, sibling), '另一部由其他窗口更新。');
    await writeFile(path.join(project.activeRoot, 'AGENTS.md'), '目录说明');
    runs[0].finish();
    await settled(hub);
    expect(await hub.record(task.id)).toMatchObject({state:'completed',changedFiles:[],verifiedTextFiles:[]});
    expect(project.indexStats.digestReads).toBe(count);
    expect(read).not.toHaveBeenCalledWith(sibling);
    expect(read).not.toHaveBeenCalledWith('AGENTS.md');
  });

  it('共享资料被外部改动仍须作者检查，资料的版本可核实', async () => {
    const { project, hub, runs, observe } = await fixture();
    const task=await observe();
    const research='research/共享出处.md';
    await writeFile(path.join(project.activeRoot, research), '新资料');
    runs[0].finish();
    await settled(hub);
    expect(await hub.record(task.id)).toMatchObject({state:'awaiting-author',changedFiles:[research]});
    const state=await project.state();
    expect(state.files.find(item=>item.path===research)?.hash).toBe(hashText('新资料'));
  });

  it('底层切换分部后停止第二轮调用，只在原分部记录中断，不记录新分部路径', async () => {
    const { project, hub, runs, observe } = await fixture();
    const task = await observe();
    await project.addWork('系列第二部');
    runs[0].finish();
    await settled(hub);
    expect(await hub.record(task.id)).toBeUndefined();
    const next=await project.state();
    expect(next.reviews?.some(item=>item.taskId===task.id)).toBe(false);
    expect(next.dataWarnings).toEqual([]);
    await project.activateWork('work-1');
    const record = await hub.record(task.id);
    expect(record).toMatchObject({ state: 'interrupted', changedFiles: [] });
    expect(record?.error).toContain('分部');
    expect(record?.calls).toHaveLength(1);
    expect((await project.state()).reviews?.find(row=>row.taskId===task.id)?.status).toBe('failed');
    expect(record?.concurrentAuthorFiles).toEqual([]);
    expect(JSON.stringify(record)).not.toContain('work-2/');
  });
});

it('只读审阅不会把同期 Writer 已核实的正文改动误判为自己的越权修改', async () => {
  const { project, hub, runs, file, observe } = await fixture();
  await project.writeFile('manuscript/work-1/第二章.md', '# 第二章', undefined, true);
  const observer = await observe();
  const writer = await hub.runTask({ adapterId: 'codex', role: 'writer', objective: '同期写另一章', scope: ['manuscript/work-1/第二章.md'], completionCriteria: [] });
  runs[1].finish(append('manuscript/work-1/第二章.md', '另一个 Writer 的实际正文。'));
  await hub.waitForTask(writer.id);
  runs[0].finish(cleanReview);
  await hub.waitForTask(observer.id);
  const result = await hub.record(observer.id);
  expect(result?.state).toBe('completed');
  expect(result?.changedFiles).toEqual([]);
  expect(result?.concurrentAgentFiles).toContain('manuscript/work-1/第二章.md');
  expect(result?.concurrentAuthorFiles).not.toContain(file);
});

it('审读先返回而 Writer 尚在写时等待归因，不抢先宣告只读 Agent 越权', async () => {
  const { project, hub, runs, observe } = await fixture();
  await project.writeFile('manuscript/work-1/第二章.md', '# 第二章', undefined, true);
  const observer = await observe();
  const writer = await hub.runTask({ adapterId: 'codex', role: 'writer', objective: '较慢的并发 Writer', scope: ['manuscript/work-1/第二章.md'], completionCriteria: [] });
  runs[0].finish(cleanReview);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect((await hub.record(observer.id))?.state).toBe('running');
  runs[1].finish(append('manuscript/work-1/第二章.md', '稍后落盘的内容。'));
  await hub.waitForTask(writer.id);
  await hub.waitForTask(observer.id);
  expect((await hub.record(observer.id))?.state).toBe('completed');
  expect((await hub.record(observer.id))?.concurrentAgentFiles).toContain('manuscript/work-1/第二章.md');
});

describe('续接与合并修订的边界',()=>{
  it('拒绝未知父任务、其他角色的父任务、没有依据的修订和过期的章节',async()=>{
    const {hub,runs,file,project}=await fixture();
    const request={adapterId:'codex' as const,role:'writer' as const,mode:'revise' as const,scope:[file],writePaths:[file],objective:'修正跳时',completionCriteria:[]};
    await expect(hub.runTask({...request,parentRunId:'not-this-work'})).rejects.toThrow(/原任务|当前作品/);
    await expect(hub.runTask({...request,commentIds:['missing']})).rejects.toThrow(/意见/);
    const other=await hub.runTask({adapterId:'codex',role:'editor',scope:[file],readPaths:[file],objective:'诊断',completionCriteria:[]});
    runs[0].finish('结论');await settled(hub);
    await expect(hub.runTask({...request,parentRunId:other.id})).rejects.toThrow(/角色|原任务/);
    const first=await hub.runTask({...request,mode:'continue'});
    runs[1].finish(continueText('次日。'));await settled(hub);
    await project.writeFile('manuscript/work-1/第二章.md','另一个现场。',undefined,true);
    await expect(hub.runTask({...request,scope:['manuscript/work-1/第二章.md'],writePaths:['manuscript/work-1/第二章.md'],parentRunId:first.id})).rejects.toThrow(/目标|范围|原任务/);
    await project.writeFile(file,'作者已经改动。');
    await expect(hub.sendMessage(first.id,'按原方案继续')).rejects.toThrow(/变化|当前/);
    expect(runs).toHaveLength(2);
  });
  it('同一创作任务拒绝过期的重试，只按最后一次尝试产生待办',async()=>{
    const {hub,project,file,runs}=await fixture();
    const task=(await project.state()).tasks[0];
    const input={adapterId:'codex' as const,role:'writer' as const,scope:[file],writePaths:[file],objective:'续一段',creativeTaskId:task.id,completionCriteria:[]};
    const first=await hub.runTask(input);
    runs[0].finish('无效返回');await settled(hub);
    const second=await hub.runTask({...input,parentRunId:first.id});
    runs[1].finish(append(file,'隔天。'));await settled(hub);
    const state=await project.state();
    expect(state.tasks.filter(t=>t.id===task.id)).toMatchObject([{status:'now',latestRunId:second.id}]);
    expect(state.continueCard.blockers).toHaveLength(0);
    await expect(hub.runTask({...input,parentRunId:first.id})).rejects.toThrow(/更新|最新/);
    expect(runs).toHaveLength(2);
  });
});


describe('选段只检查选中的文字',()=>{
  it('同一快照同一选段只使用一次模型，保留确定锚点，未创建整章报告',async()=>{
    const {hub,runs,project,file}=await fixture();
    const {content,hash}=await project.readFile(file);
    const input={mode:'selection' as const,adapterId:'codex' as const,snapshot:{id:'local',filePath:file,content,hash,
      selection:{start:content.indexOf('用于'),end:content.length},editorVersion:2,createdAt:new Date().toISOString()}};
    const run=await hub.runObserver(input);
    expect(runs).toHaveLength(1);
    runs[0].finish(JSON.stringify({summary:'一处指代不清',excerpt:'临时测试',comments:[{quote:'临时测试',summary:'测试',reason:'不清楚',suggestion:'注明'}]}));
    await settled(hub);
    const state=await project.state();
    expect(state.comments[0]?.anchor.start).toBe(content.indexOf('临时测试'));
    expect(state.reviews??[]).toHaveLength(0);
    expect(await hub.runObserver(input)).toMatchObject({id:run.id,reused:true});
    expect(runs).toHaveLength(1);
    await hub.runObserver({...input,force:true});
    expect(runs).toHaveLength(2);
    runs[1].finish(JSON.stringify({summary:'找不到原文',excerpt:'临时测试',comments:[{quote:'这里没有',summary:'测试',reason:'不清楚',suggestion:'注明'}]}));
    await settled(hub);
    expect((await project.state()).comments).toHaveLength(1);
    expect((await hub.runObserver(input)).state).toBe('running');
    runs[2].finish(JSON.stringify({summary:'无其他发现',comments:[]}));
    await settled(hub);
    expect((await project.state()).agentTasks.at(-1)).toMatchObject({state:'failed',error:expect.stringContaining('可核对')});
    await hub.runObserver(input);
    runs[3].finish(JSON.stringify({summary:'无其他发现',excerpt:'临时测试',comments:[]}));
    await settled(hub);
    expect((await project.state()).agentTasks.at(-1)).toMatchObject({state:'completed',readingExcerpt:{quote:'临时测试'}});
    expect((await hub.runObserver(input)).reused).toBe(true);
  });
});

it('准备阶段的全部停止也取消稍后才会连接上的写作，本次不启动模型',async()=>{
  const {hub,runs,file} = await fixture();
  const work=hub.runTask({adapterId:'codex',role:'writer',scope:[file],objective:'准备阶段停止',completionCriteria:[]});
  await hub.cancelAll();
  await expect(work).rejects.toThrow('停止');
  expect(runs).toHaveLength(0);
  expect(hub.hasActiveTasks).toBe(false);
  const retry=await hub.runTask({adapterId:'codex',role:'writer',scope:[file],objective:'下一轮独立',completionCriteria:[]});
  runs[0].finish(append(file,'新的测试版本。'));
  await settled(hub);
  expect((await hub.record(retry.id))?.state).toBe('completed');
});
it('准备时按请求编号单独停止，另一项和后续手动重试不受影响',async()=>{
  const {hub,runs,file,project}=await fixture();
  const requestId='launch-12345678';
  const source=await project.readFile(file);
  const reading=hub.runObserver({requestId,adapterId:'codex',mode:'manual',snapshot:{id:'draft',filePath:file,content:source.content,hash:source.hash,editorVersion:1,createdAt:new Date().toISOString()}});
  await hub.cancel(requestId);
  await expect(reading).rejects.toThrow('停止');
  expect(runs).toHaveLength(0);
  expect((await project.state()).reviews?.some(report=>report.status==='running')).toBe(false);
});
it('已登记但尚未启动时可以用任务编号停止，不会留下假运行记录',async()=>{
  const {hub,runs,file,project}=await fixture();
  let id='';
  hub.beforeStart=async record=>{
    id=record.id;
    await project.eventStore.append('agent.task',record as never,'agent');
    await hub.cancel(record.id);
  };
  await expect(hub.runTask({adapterId:'codex',role:'writer',scope:[file],objective:'登记后停止',trackIntent:true,completionCriteria:[]})).rejects.toThrow('停止');
  expect(runs).toHaveLength(0);
  expect((await project.state()).agentTasks.find(task=>task.id===id)?.state).toBe('cancelled');
});

it('多处局部检查一次送检，分别保留确切引句和收到的字符数，重新打开后仍可追查',async()=>{
 const {hub,runs,file,project}=await fixture();
 const content='她收了伞。\n'+'不需核对。'.repeat(900)+'\n他关了窗。';
 await project.writeFile(file,content);
 const {hash}=await project.readFile(file);
 const ranges=[{start:0,end:5},{start:content.length-5,end:content.length}];
 const run=await hub.runObserver({adapterId:'codex',mode:'selection',coverage:{ranges,partial:false},
   snapshot:{id:'partial',filePath:file,content,hash,editorVersion:2,createdAt:new Date().toISOString(),selection:ranges[0]}});
 expect(runs).toHaveLength(1);
 expect(runs[0].options.prompt).toContain('passages');
 expect(run.materialSummary?.[0].characters).toBe(460);
 const passages=['她收了伞。','他关了窗。'].map(excerpt=>({excerpt,summary:'衔接清楚。',comments:[]}));
 runs[0].finish(JSON.stringify({passages}));
 await settled(hub);
 const restored =new ProjectService('reopen-test');
 await restored.open(project.activeRoot);
 const state=await restored.state();
 expect(state.reviews).toHaveLength(0);
 expect(state.agentTasks.at(-1)).toMatchObject({id:run.id,state:'completed',checkedExcerpts:[
  {start:0,quote:passages[0].excerpt},{start:content.length-5,quote:passages[1].excerpt}
 ]});
});

it('正文已经写入，后续核验失败时保留哈希和两稿入口，不显示未改动或自动触发下一轮',async()=>{
 const {project,hub,runs,file}=await fixture();
 const next=vi.fn(); hub.onWriterCompleted=next;
 hub.afterPublish=async()=>{vi.spyOn(project,'changeSnapshot').mockRejectedValueOnce(new Error('暂时无法核对'));};
 const writer=await hub.runTask({adapterId:'codex',role:'writer',scope:[file],objective:'交付后核验测试',completionCriteria:[]});
 runs[0].finish(append(file,'单次变化。'));await settled(hub);
 const saved=await project.readFile(file);
 expect(saved.content).toContain('单次变化。');
 expect((await project.state()).agentTasks.find(run=>run.id===writer.id)).toMatchObject({
   state:'awaiting-author',error:expect.stringContaining('已写入'),changedFiles:[file],deliveryHashes:{[file]:saved.hash}
 });
 expect(next).not.toHaveBeenCalled();
});

it('事件盘持续拒写时不显示幽灵运行，恢复写入只补结束状态，不重复写正文或发起模型',async()=>{
 const {project,hub,runs,file}=await fixture();
 const writer=await hub.runTask({adapterId:'codex',role:'writer',scope:[file],objective:'终态失败夹具',completionCriteria:[]});
 const spy=vi.spyOn(project.eventStore,'appendBatch').mockRejectedValue(new Error('暂时只读'));
 runs[0].finish(append(file,'一次改动。'));await settled(hub);
 expect((await project.state()).agentTasks.find(run=>run.id===writer.id)?.state).toBe('running');
 const view=await hub.workspaceState();
 expect(view.agentTasks.find(run=>run.id===writer.id)?.state).toBe('awaiting-author');
 expect(view.dataWarnings.join('')).toContain('结束记录');
 const saved=await project.readFile(file);expect(saved.content).toContain('一次改动。');
 spy.mockRestore();
 expect((await hub.workspaceState()).dataWarnings.join('')).not.toContain('结束记录');
 expect((await project.state()).agentTasks.find(run=>run.id===writer.id)).toMatchObject({state:'awaiting-author',deliveryHashes:{[file]:saved.hash}});
 expect((await project.readFile(file)).hash).toBe(saved.hash);
 expect(runs).toHaveLength(1);
});
it('启动时目标与遗留任务的起点不一致，要求作者核对，不虚构写作完成',async()=>{
 const {project,hub,runs,file}=await fixture();
 const initial=await project.readFile(file);
 await project.eventStore.append('agent.task',{id:'orphan',role:'writer',state:'running',scope:[file],writePaths:[file],workId:'work-1',
  startedAt:new Date().toISOString(),objective:'检查遗留任务',adapterId:'codex',completionCriteria:[],startHashes:{[file]:initial.hash},changedFiles:[]},'agent');
 const updated=await project.writeFile(file,'测试期间的外部修改',initial.hash);
 await hub.reconcileInterrupted();
 const saved=await hub.record('orphan');
 expect(saved).toMatchObject({state:'awaiting-author',changedFiles:[file],verifiedTextFiles:[expect.objectContaining({hash:updated.hash})]});
 expect(saved?.deliveryHashes).toBeUndefined();
 expect(runs).toHaveLength(0);
});


async function memoryFixture() {
 const data=await fixture();
 const {project,hub,runs,file}=data;
 const source=await project.readFile(file);
 const stamp=new Date().toISOString();
 for(const [index,quote] of ['用于验证','临时测试'].entries()){
   const start=source.content.indexOf(quote);
   await project.eventStore.append('comment.created',{id:'change-'+index,status:'intentional',summary:'取舍测试',createdAt:stamp,updatedAt:stamp,
     anchor:{filePath:file,snapshotHash:source.hash,quote,start,end:start+quote.length},
     messages:[{id:'choice-'+index,createdAt:stamp,source:'author',intent:'decision',body:'作者有意保留：标注保持短句',hasReason:true}]},'author');
 }
 const profile=new AuthorProfileStore(roots.at(-1)!,project);
 const rule='本书中的标注保持短句。';
 const prepare=async()=>{
   const run=await hub.runTask({adapterId:'codex',role:'memory-curator',objective:'核对作者取舍',scope:[],completionCriteria:[]});
   const finish=async()=>{
     runs.at(-1)!.finish(JSON.stringify({summary:'短句',rules:[
       {category:'voice',text:rule,evidence:['F1','F2']},
       {category:'voice',text:'不要这条',evidence:['F2','F2']},
     ]}));
     await settled(hub);
   };
   return {run,finish};
 };
 const undo=async()=>{
   const actions=new EventChanges();
   recordFeedback(actions,{action:'undo',commentId:'change-0'},(await project.state()).comments.find(row=>row.id==='change-0'));
   await actions.commit(project.eventStore);
 };
 const confirmed=async()=> (await new ContextAssembler(project).build({role:'writer',task:'继续',filePath:file,content:source.content}))
   .items.find(row=>row.kind==='author-profile'&&row.included)?.content??'';
 return {...data,profile,rule,prepare,confirmed,undo};
}
it('提炼任务只记录来源，作者采用后才进入写作材料，同文建议不覆盖已停用的偏好',async()=>{
 const {project,profile,rule,prepare,confirmed}=await memoryFixture();
 const {run,finish}=await prepare();await finish();
 expect(run.state).toBe('completed');
 expect(run.styleProposals).toHaveLength(1);
 expect(project.activeManifest.authorProfile).toBeUndefined();
 expect(await confirmed()).not.toContain(rule);
 const current=await profile.get();
 expect(current.rules).toHaveLength(1);
 const candidate=current.rules[0];
 expect(candidate).toMatchObject({text:rule,proposedBy:run.id,status:'candidate',chapterKey:project.activeManifest.works[0].manuscriptRoot+'/第一章.md'});
 expect(candidate.evidence).toHaveLength(2);
 const next=await profile.upsert({id:candidate.id,updatedAt:candidate.updatedAt,status:'confirmed'});
 expect(await confirmed()).toContain(rule);
 expect(await confirmed()).not.toContain('用于验证');
 const adopted=next.rules[0];
 expect(adopted.proposedBy).toBeUndefined();
 const disabled=(await profile.upsert({id:adopted.id,updatedAt:adopted.updatedAt,status:'rejected'})).rules[0];
 await (await prepare()).finish();
 expect((await profile.get()).rules).toEqual([disabled]);
 expect(await confirmed()).not.toContain(rule);
 await expect(profile.upsert({id:adopted.id,updatedAt:adopted.updatedAt,status:'confirmed'})).rejects.toThrow('变化');
 await expect(profile.remove(disabled.id,adopted.updatedAt)).rejects.toThrow('变化');
 await profile.remove(disabled.id,disabled.updatedAt);
 expect((await profile.get()).rules).toHaveLength(0);
});
it('作者在提炼结束后撤回一处理由，已打开的过期候选也不能再采用',async()=>{
 const {profile,prepare,undo}=await memoryFixture();
 await (await prepare()).finish();
 const candidate=(await profile.get()).rules[0];
 expect(candidate?.status).toBe('candidate');
 await profile.upsert({category:'preference',text:'另一条手写规则',status:'confirmed'});
 await undo();
 expect((await profile.get()).rules.map(row=>row.text)).toEqual(['另一条手写规则']);
 await expect(profile.upsert({id:candidate.id,updatedAt:candidate.updatedAt,status:'confirmed'})).rejects.toThrow('移除');
});
it('提炼依据随稿移走，原名被复用不能再采用。恢复原稿后候选仍约束原章',async()=>{
 const {project,profile,prepare,file,confirmed,rule}=await memoryFixture();
 await (await prepare()).finish();
 const original=(await profile.get()).rules[0];
 const trash=new ProjectTrashStore(roots.at(-1)!,project);
 const removed=await trash.trash('chapter',file,'第一章');
 await project.writeFile(file,'同名的新章节。',undefined,true);
 expect((await profile.get()).rules).toEqual([]);
 await expect(profile.upsert({id:original.id,updatedAt:original.updatedAt,status:'confirmed'})).rejects.toThrow();
 await project.moveFile(file,file.replace('第一章.md','新稿.md'));
 await trash.restore(removed.entry.id);
 expect((await profile.get()).rules).toMatchObject([{id:original.id,chapterKey:file}]);
 await profile.upsert({id:original.id,updatedAt:original.updatedAt,status:'confirmed'});
 expect(await confirmed()).toContain(rule);
});

it('提炼偏好最后一步失败时不产生孤立候选，已确认规则也不增加来源',async()=>{
 const {project,profile,prepare}=await memoryFixture();
 const {run,finish}=await prepare();
 vi.spyOn(project.eventStore,'appendBatch').mockRejectedValueOnce(new Error('模拟终态记录失败'));
 await finish();
 expect(run.state).toBe('failed');
 expect(project.activeManifest.authorProfile).toBeUndefined();
 expect((await profile.get()).rules).toEqual([]);
});

it('提炼偏好不发送整章、其他资料、任务描述或旧会话。每处理由可单独排除，排除到不足两条就不调用', async()=>{
  const {project,hub,runs,file,prepare}=await memoryFixture();
  const marker='仅用于检查原文泄漏的隐藏行';
  const source=await project.readFile(file);
  await project.writeFile(file,source.content+'\n'+marker,source.hash);
  await project.writeFile('research/其他资料.md','这条研究笔记不应传给提炼任务。',undefined,true);
  const task='核对作者取舍';
  const pack=await new ContextAssembler(project).build({role:'memory-curator',task,filePath:file,content:source.content+'\n'+marker});
  expect(pack.items.map(item=>item.kind)).toEqual(['author-feedback','author-feedback']);
  expect(pack.items.every(item=>item.included)).toBe(true);
  expect(JSON.stringify(pack)).not.toContain(marker);
  pack.items[0].included=false;
  await expect(hub.runTask({role:'memory-curator',objective:task,adapterId:'codex',scope:[],completionCriteria:[],contextPack:pack})).rejects.toThrow('至少两处');
  expect(runs).toHaveLength(0);
  const {run,finish}=await prepare();
  const sent=runs[0].options.prompt;
  expect(sent).toContain('标注保持短句');
  expect(sent).not.toContain(marker);
  expect(sent).not.toContain('这条研究笔记');
  expect(sent).not.toContain('作者偏好库');
  expect(sent).not.toContain('取舍测试');
  expect(sent).not.toMatch(/choice-0|change-0/);
  expect(sent).toContain('"evidenceId":"F1"');
  expect(sent).toContain('"evidenceId":"F2"');
  expect(run.scope).toEqual([]);
  expect(run.materialSummary?.map(item=>item.source)).toHaveLength(2);
  await finish();
});
it('两次提炼在准备阶段也不会并发扣费，空范围的公开查询同样不能重复启动',async()=>{
  const {hub,runs,prepare}=await memoryFixture();
  const first=prepare();
  await expect(prepare()).rejects.toThrow('任务已经在运行');
  const next=await first;
  expect(runs).toHaveLength(1);
  await next.finish();
  const question={role:'researcher' as const,adapterId:'codex' as const,objective:'公开的测试问题',scope:[],completionCriteria:[],allowNetwork:true};
  await hub.runTask(question);
  await expect(hub.runTask({...question})).rejects.toThrow('任务已经在运行');
  expect(runs).toHaveLength(2);
  runs[1].finish('测试结果');
  await settled(hub);
});
it('资料整理的写入互斥与正文一致。不能靠换一句意图争抢同一份研究材料',async()=>{
  const {hub,project,runs}=await fixture();
  const file='research/待核实.md';
  await project.writeFile(file,'仅用于测试的记录。',undefined,true);
  const request={role:'researcher' as const,adapterId:'codex' as const,objective:'补充出处',scope:[file],writePaths:[file],completionCriteria:[]};
  const first=await hub.runTask(request);
  expect(first.writePaths).toEqual([file]);
  await expect(hub.runTask({...request,objective:'补一个时间'})).rejects.toThrow('重叠范围');
  expect(runs).toHaveLength(1);
  runs[0].finish(append(file,'\n补充内容。'));
  await settled(hub);
  expect(first.state).toBe('completed');
  expect((await project.readFile(file)).content).toContain('补充内容');
});

import {reviewVersions} from '../src/shared/review-selection.js';

it('手选较早的对照章，先查未保存的文字，再独立首读。首读中前文变化则停止第二遍', async () => {
  const { project, hub, runs, file } = await fixture();
  const current = 'manuscript/work-1/第三章.md';
  await project.writeFile('manuscript/work-1/第二章.md', '相邻章已保存。');
  await project.writeFile(current, '在门前等了一天。');
  const chapter = await project.readFile(current);
  const paths = [current];
  const input = {
    adapterId: 'codex' as const, mode: 'manual' as const, reviewScope: 'chapter' as const,
    earlierReference: file, reviewPaths: paths,
    snapshot: { id: 'current', ...chapter, filePath: current, editorVersion: 0, createdAt: 'now' },
    ...reviewVersions((await project.state()).files, current, 'chapter', paths, file),
  };
  hub.draftFor = (path: string) => path === file ? '还没存。' : undefined;
  await expect(hub.runObserver(input)).rejects.toThrow('参考章节');
  expect(runs).toHaveLength(0);
  hub.draftFor = undefined;
  const task = await hub.runObserver(input);
  expect(runs[0].options.pureText).toBe(true);
  expect(runs[0].options.prompt).not.toContain('用于验证归因');
  await project.writeFile(file, '首读时改掉的前文。');
  runs[0].finish();
  await settled(hub);
  const state = await project.state();
  expect(state.agentTasks.find((r) => r.id === task.id)?.calls).toHaveLength(1);
  expect(state.reviews.find((r) => r.taskId === task.id)?.status).not.toBe('clear');
});

it('审改页显示的只读参考已经变化时，应先停止，不能把新邻章悄悄带入请求',async()=>{
  const {project,hub,runs,file}=await fixture();
  const chapter=await project.readFile(file);
  const request={adapterId:'codex' as const,mode:'manual' as const,reviewScope:'chapter' as const,
    reviewPaths:[file],snapshot:{id:'n',...chapter,filePath:file,editorVersion:0,createdAt:'now'}};
  const selection=()=>project.state().then(state=>reviewVersions(state.files,file,'chapter'));
  const alone=await selection();
  expect(alone.referenceHashes).toEqual({});
  const later='manuscript/work-1/第二章.md';
  await project.writeFile(later,'原先没出现在选章范围。');
  await expect(hub.runObserver({...request,...alone})).rejects.toThrow('参考章节');
  const together=await selection();
  expect(Object.keys(together.referenceHashes)).toEqual([later]);
  hub.draftFor=(path:string)=>path===later?'新的草稿':undefined;
  await expect(hub.runObserver({...request,...together})).rejects.toThrow('参考章节已经改动');
  hub.draftFor=undefined;
  await project.writeFile(later,'改稿后的版本。');
  await expect(hub.runObserver({...request,...together})).rejects.toThrow('参考章节已经改动');
  expect(runs).toHaveLength(0);
});

it('在独立阅读结束前改动连读组内某章，保留第一遍调用且不再发起第二次计费',async()=>{
  const {project,hub,runs,file}=await fixture();
  const later='manuscript/work-1/第二章.md';
  await project.writeFile(later,'本章只用来验证连读期间外部版本变化。');
  const chapter=await project.readFile(later);
  const paths=[file,later];
  const pins=reviewVersions((await project.state()).files,later,'sequence',paths);
  const input={adapterId:'codex' as const,mode:'manual' as const,reviewScope:'sequence' as const,
    reviewPaths:paths,snapshot:{id:'v',...chapter,filePath:later,editorVersion:0,createdAt:'now'},...pins};
  const record=await hub.runObserver(input);
  expect(runs[0].options.pureText).toBe(true);
  await project.writeFile(file,'作者替换了前文的事实。');
  runs[0].finish();
  await settled(hub);
  const terminal=await hub.record(record.id);
  expect(terminal?.state).toBe('failed');
  expect(terminal?.error).toMatch(/已经改动/);
  expect(terminal?.calls?.map(item=>item.phase)).toEqual(['独立阅读']);
  expect((await project.state()).reviews.find(r=>r.taskId===record.id)?.stale).toBe(true);
  await expect(hub.runObserver(input)).rejects.toThrow('已经改动');
  expect(runs).toHaveLength(1);
});

it('明确预览过的只读参考有变化时，在创建任务前中止。重新核对后只发送新版',async()=>{
  const {project,hub,runs,file}=await fixture();
  const path='planning/只读材料.md';
  const objective='参考资料续写';
  const assembler=new ContextAssembler(project);
  const options={task:objective,filePath:file,content:(await project.readFile(file)).content,role:'writer' as const,
    mode:'continue' as const,readPaths:[path],writePaths:[file]};
  await project.writeFile(path,'OUTDATED');
  const earlier={...await assembler.build(options),previewed:true};
  const request={role:options.role,mode:options.mode,adapterId:'codex' as const,objective,scope:[file],readPaths:options.readPaths,completionCriteria:[]};
  await project.writeFile(path,'CURRENT');
  await expect(hub.runTask({...request,contextPack:earlier})).rejects.toThrow('重新核对');
  expect(runs).toHaveLength(0);
  expect((await project.state()).agentTasks).toHaveLength(0);
  const pack=await assembler.build(options,earlier);
  await hub.runTask({...request,contextPack:{...pack,previewed:true}});
  expect(runs[0].options.prompt).toContain('CURRENT');
  expect(runs[0].options.prompt).not.toContain('OUTDATED');
  runs[0].finish(continueText('临时夹具'));
  await settled(hub);
});

it('准备期间最后一个快照发现参考文件变化，不消耗调用且释放目标占用',async()=>{
  const {project,hub,runs,file}=await fixture();
  const path='planning/只读材料.md';
  await project.writeFile(path,'FIRST_HINT');
  const snapshot=project.changeSnapshot.bind(project);
  vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async(work)=>{
    await project.writeFile(path,'LATEST_HINT');
    return snapshot(work);
  });
  const request={role:'writer' as const,mode:'continue' as const,adapterId:'codex' as const,objective:'参考资料续写',scope:[file],readPaths:[path],completionCriteria:[]};
  await expect(hub.runTask(request)).rejects.toThrow('准备期间');
  expect(runs).toHaveLength(0);
  await hub.runTask(request);
  expect(runs[0].options.prompt).toContain('LATEST_HINT');
  runs[0].finish(continueText('临时夹具'));
  await settled(hub);
});

it('续接只读任务不得通过新预览换掉原主章',async()=>{
  const {hub,runs,file,project}=await fixture();
  const other='manuscript/work-1/第二章.md';
  await project.writeFile(other,'第二份夹具');
  const request={role:'editor' as const,adapterId:'codex' as const,objective:'场面',scope:[file],completionCriteria:[]};
  const first=await hub.runTask({...request,readPaths:[file]});
  runs[0].finish(JSON.stringify({summary:'原稿已读',limits:[],items:[]}));
  await settled(hub);
  const contextPack=await new ContextAssembler(project).build({task:'续接',role:'editor',filePath:other,content:(await project.readFile(other)).content});
  await expect(hub.runTask({...request,parentRunId:first.id,objective:'续接',scope:[other],contextPack})).rejects.toThrow('切换文件');
  expect(runs).toHaveLength(1);
});

it('只有独立的公开问题允许重新授权关联重试，不能发送书稿内容、调用记录或旧问题',async()=>{
  const {hub,runs,file,project}=await fixture();
  const task=(await project.state()).tasks[0];
  const id='public-only';
  await project.eventStore.append('agent.task',{id,role:'researcher',state:'failed',adapterId:'codex',objective:'FIRST_PUBLIC',
    allowNetwork:true,creativeTaskId:task.id,startedAt:'2026-01-01',workId:'work-1',changedFiles:[],scope:[],startHashes:{},completionCriteria:[]},'agent');
  await project.eventStore.append('task.upsert',{...task,latestRunId:id,status:'now'},'agent');
  const request={role:'researcher' as const,adapterId:'codex' as const,objective:'SECOND_PUBLIC',scope:[],completionCriteria:['PRIVATE_CRITERIA']};
  await expect(hub.runTask({...request,parentRunId:id})).rejects.toThrow('公开问题');
  await expect(hub.runTask({...request,publicRetryId:id})).rejects.toThrow('联网');
  await expect(hub.runTask({...request,allowNetwork:true,publicRetryId:id,readPaths:[file]})).rejects.toThrow('独立问题');
  const next=await hub.runTask({...request,allowNetwork:true,publicRetryId:id});
  expect(next).toMatchObject({creativeTaskId:task.id,parentRunId:id});
  expect(runs[0].options.prompt).toContain('SECOND_PUBLIC');
  expect(runs[0].options.prompt).not.toMatch(/FIRST_PUBLIC|PRIVATE_CRITERIA|临时测试文本|manuscript|public-only/);
  runs[0].finish('测试输出');
  await settled(hub);
  await expect(hub.runTask({...request,allowNetwork:true,publicRetryId:id})).rejects.toThrow('公开问题');
  expect(runs).toHaveLength(1);
});

it('意见取舍写入当时的原句，过期弹窗不能覆盖新取舍，合并修订避免重复注入同一理由',async()=>{
  const {project,file}=await fixture();
  const source=await project.readFile(file);
  const stamp=new Date().toISOString(),quote='临时测试',start=source.content.indexOf(quote);
  const commentId='current-opinion';
  await project.eventStore.append('comment.created',{id:commentId,status:'open',summary:'删去重复',createdAt:stamp,updatedAt:stamp,
    anchor:{filePath:file,snapshotHash:source.hash,quote,start,end:start+quote.length},messages:[]},'observer');
  const opinion=async()=> (await project.state()).comments.find(row=>row.id===commentId)!;
  const reason='只去掉一个冗余词，不碰语气';
  const actions=new EventChanges();
  recordFeedback(actions,{commentId,action:'accept',expectedHash:source.hash,expectedVersion:stamp,reason},await opinion());
  await actions.commit(project.eventStore);
  const current=await opinion();
  expect(current.messages.at(-1)).toMatchObject({body:'接受建议：'+reason,decisionQuote:quote});
  for (const action of ['reject','defer','intentional','undo','accept'] as const){
    expect(()=>recordFeedback(new EventChanges(),{commentId,action,expectedVersion:stamp},current)).toThrow(/新的取舍/);
    expect(()=>recordFeedback(new EventChanges(),{commentId,action,expectedHash:'stale'},current)).toThrow(/旧稿/);
  }
  const preview={role:'writer',mode:'revise',filePath:file,content:source.content,writePaths:[file],task:'修订这一段，接受建议：'+reason} as const;
  const feedback=async(id:string)=>{
    const pack=await new ContextAssembler(project).build({...preview,writePaths:[file],
      intent:{adapterId:'codex',completionCriteria:[],commentIds:[id]}});
    return pack.items.filter(row=>row.kind==='author-feedback' && row.included).some(row=>row.content.includes(reason));
  };
  expect(await feedback(commentId)).toBe(false);
  // An accepted-but-unselected revision is pending, not permission for this round.
  expect(await feedback('another-comment-with-the-same-reason')).toBe(false);
  const independent=new EventChanges();
  recordFeedback(independent,{commentId,action:'undo',expectedHash:source.hash,expectedVersion:commentVersion(current)},current);
  await independent.commit(project.eventStore);
  const reopened=await opinion();
  const protect=new EventChanges();
  recordFeedback(protect,{commentId,action:'intentional',expectedHash:source.hash,expectedVersion:commentVersion(reopened),reason},reopened);
  await protect.commit(project.eventStore);
  // The same words on a different decision must not erase a keep instruction.
  expect(await feedback('another-comment-with-the-same-reason')).toBe(true);
});

describe('精读使用的资料版本',()=>{
  const path='canon/work-1/人物状态.md';
  const first='本段发生在五月，人物尚未离职。';
  const next='本段发生在八月，人物已经离职。';

  it('准备期间改了本轮引用的设定，模型启动前中止',async()=>{
    const {project,observe,runs}=await fixture();
    await project.writeFile(path,first);
    const snapshot=project.changeSnapshot.bind(project);
    vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async(work)=>{
      await project.writeFile(path,next);
      return snapshot(work);
    });
    await expect(observe()).rejects.toThrow(/资料|设定/);
    expect(runs).toHaveLength(0);
  });

  it('盲读期间改了本轮设定，保留第一遍记录，不按旧设定发起第二次调用',async()=>{
    const {project,hub,runs,observe}=await fixture();
    await project.writeFile(path,first);
    const task=await observe();
    expect(task.materialSummary?.some(item=>item.source===path&&item.hash)).toBe(true);
    expect(runs[0].options.prompt).not.toContain(first);
    await project.writeFile(path,next);
    runs[0].finish();
    await settled(hub);
    const terminal=await hub.record(task.id);
    expect(terminal?.state).toBe('failed');
    expect(terminal?.error).toMatch(/设定|资料/);
    expect(terminal?.calls?.map(row=>row.phase)).toEqual(['独立阅读']);
    const stopped=(await project.state()).reviews.find(row=>row.taskId===task.id);
    expect(stopped?.status).toBe('failed');
    expect(stopped?.coldReading?.readings).toHaveLength(1);
  });

  it('精读后更改已引用的设定明确标注，未引用研究文件或恢复原版本均不影响记录',async()=>{
    const {project,hub,runs,observe}=await fixture();
    await project.writeFile(path,first);
    const task=await observe();
    runs[0].finish();
    await settled(hub);
    const report=async()=> (await project.state()).reviews.find(row=>row.taskId===task.id)!;
    expect((await report()).changedMaterials).toBeUndefined();
    await project.writeFile('research/不相干.md','独立记录');
    expect((await report()).changedMaterials).toBeUndefined();
    await project.writeFile(path,next);
    expect(await report()).toMatchObject({stale:false,changedMaterials:[path]});
    await project.writeFile(path,first);
    expect((await report()).changedMaterials).toBeUndefined();
  });
});

it('只比较实际发送的本书规则。修改日期与未采用的候选不影响旧审阅，停用规则才提示更新',async()=>{
  const {project,hub,runs,observe}=await fixture();
  const profile=new AuthorProfileStore(roots.at(-1)!,project);
  const added=await profile.upsert({category:'voice',text:'每次报幕时保留旧称。',status:'confirmed'});
  const item=added.rules[0];
  const task=await observe();
  const source='.novel/manifest.json';
  expect(task.materialSummary?.find(row=>row.source===source)?.hash).toBeTruthy();
  const same=await profile.upsert({id:item.id,updatedAt:item.updatedAt,text:item.text,status:'confirmed'});
  await profile.upsert({category:'voice',text:'尚未确定的称呼',status:'candidate'});
  runs[0].finish();
  await settled(hub);
  expect((await hub.record(task.id))?.state).toBe('completed');
  const report=async()=> (await project.state()).reviews.find(row=>row.taskId===task.id)!;
  expect((await report()).changedMaterials).toBeUndefined();
  await profile.upsert({id:item.id,updatedAt:same.rules[0].updatedAt,status:'rejected'});
  expect((await report()).changedMaterials).toEqual([source]);
});

async function explanationSample(reader?:string){
  const data=await fixture();
  const {project,file,hub}=data;
  const source=await project.readFile(file);
  const stamp=new Date().toISOString(),quote='临时测试',start=source.content.indexOf(quote);
  const commentId='explain-this-point';
  await project.eventStore.append('comment.created',{id:commentId,taskId:reader,status:'open',summary:'表述重复',createdAt:stamp,updatedAt:stamp,
    suggestedAction:'可以略去限定语',evidence:'上下文已说明',anchor:{filePath:file,snapshotHash:source.hash,quote,start,end:start+quote.length},
    messages:[{id:'opening',source:'observer',body:'表述重复',createdAt:stamp}]},'observer');
  const input={adapterId:'codex' as const,mode:'explain' as const,commentId,
    snapshot:{...source,id:'explain',filePath:file,editorVersion:1,createdAt:stamp}};
  const explain=()=>hub.runObserver(input);
  const opinion=async()=> (await project.state()).comments.find(row=>row.id===commentId)!;
  const decide=async(action:'accept'|'reject')=>{
     const edits=new EventChanges();
     recordFeedback(edits,{action,reason:'留一点生涩感',commentId},await opinion());
     await edits.commit(project.eventStore);
  };
  const answer=JSON.stringify({summary:'这里有两种读法。',excerpt:quote,comments:[]});
  return {...data,explain,opinion,decide,answer,input};
}
it('同一处解释的回执直接展示，重复打开不重跑。新决定使解释失效，旧解释不会改写作者状态',async()=>{
  const {project,hub,runs,explain,opinion,decide,answer}=await explanationSample();
  const original=await opinion();
  const record=await explain();
  expect(runs[0].options.prompt).toContain('可以略去限定语');
  runs[0].finish(answer);
  await settled(hub);
  const shown=await opinion();
  expect(shown.updatedAt).toBe(original.updatedAt);
  expect(shown.explanation?.body).toBe('这里有两种读法。');
  expect(shown.messages).toEqual(original.messages);
  expect((await project.eventStore.view()).filter(row=>row.type==='comment.updated')).toHaveLength(0);
  expect(await explain()).toMatchObject({reused:true,id:record.id});
  expect(runs).toHaveLength(1);
  await decide('accept');
  expect((await opinion()).explanation).toBeUndefined();
  await explain();
  expect(runs).toHaveLength(2);
  expect(runs[1].options.prompt).toContain('留一点生涩感');
  runs[1].finish(answer);
  await settled(hub);
  expect(await opinion()).toMatchObject({status:'accepted',explanation:{body:'这里有两种读法。'}});
});
it('解释返回前作者已决定拒绝，不恢复过期的意见，也不关联旧解释',async()=>{
  const {hub,runs,explain,opinion,decide,answer}=await explanationSample();
  const reading=await explain();
  await decide('reject');
  runs[0].finish(answer);
  await settled(hub);
  expect(await opinion()).toMatchObject({status:'rejected',version:'historical'});
  expect((await opinion()).explanation).toBeUndefined();
  expect((await hub.record(reading.id))?.state).toBe('failed');
  await expect(explain()).rejects.toThrow(/已处理|已变化/);
  expect(runs).toHaveLength(1);
});

it('请解释不接收额外意见，不允许把解释作为复查或改稿依据写回历史',async()=>{
  const {hub,runs,explain,opinion,project}=await explanationSample();
  const task=await explain();
  runs[0].finish(JSON.stringify({summary:'解释',excerpt:'临时测试',comments:[
    {quote:'临时',summary:'其他意见',reason:'不相关',suggestion:'不采用'}
  ]}));
  await settled(hub);
  const state=await project.state();
  expect((await hub.record(task.id))?.state).toBe('failed');
  expect(state.comments).toHaveLength(1);
  expect((await opinion()).explanation).toBeUndefined();
  expect(state.reviews).toHaveLength(0);
});

it('盲读中作者改变对原意见的决定，逐条复查不会继续按原要求调用',async()=>{
 const {hub,decide,input,runs,opinion}=await explanationSample();
 const reading=await hub.runObserver({...input,mode:'review'});
 expect(runs[0].options.pureText).toBe(true);
 await decide('reject');
 runs[0].finish();
 await settled(hub);
 const stored=await hub.record(reading.id);
 expect(stored?.calls?.map(row=>row.phase)).toEqual(['独立阅读']);
 expect(stored?.error).toMatch(/取舍|决定/);
 expect((await opinion()).status).toBe('rejected');
});

it('作者调整过的任务不能从先前表单再次启动，不消耗模型调用',async()=>{
 const {project,hub,runs,file}=await fixture();
 const changes=new EventChanges();
 const base=recordTask(changes,await project.state(),{title:'写一场重逢',assignee:'writer',status:'now'});
 await changes.commit(project.eventStore);
 const update=new EventChanges();
 recordTask(update,await project.state(),{id:base.id,title:'推迟重逢'});
 await update.commit(project.eventStore);
 const request={role:'writer' as const,mode:'continue' as const,adapterId:'codex' as const,objective:base.title,scope:[file],
   writePaths:[file],creativeTaskId:base.id,taskVersion:base.updatedAt,completionCriteria:[]};
 await expect(hub.runTask(request)).rejects.toThrow('任务要求已变化');
 expect(runs).toHaveLength(0);
 expect((await project.state()).tasks.find(row=>row.id===base.id)?.latestRunId).toBeUndefined();
});

it.each([['keep','kept'],['ask','needs-input']])('只返回 %s 的建议不会发布空交付、自动送审或推进章节，重试带上原问题',async(disposition,state)=>{
 const {project,hub,runs,file}=await fixture();
 const changes=new EventChanges();
 const task=recordTask(changes,await project.state(),{title:'修整语气',assignee:'writer',status:'now',kind:'revision'});
 await changes.commit(project.eventStore);
 const before=await project.readFile(file);
 const publish=vi.spyOn(project,'publishDelivery');
 hub.onWriterCompleted=vi.fn();
 const request={role:'writer' as const,mode:'polish' as const,adapterId:'codex' as const,objective:task.title,scope:[file],writePaths:[file],
   completionCriteria:[],creativeTaskId:task.id};
 const run=await hub.runTask(request);
 const summary='这处重复是否为了表现犹疑？';
 runs[0].finish(JSON.stringify({summary,disposition,files:[],notes:[]}));
 await settled(hub);
 const result=await hub.record(run.id);
 expect(result).toMatchObject({state,changedFiles:[],finalMessage:summary});
 expect(result?.deliveryHashes).toBeUndefined();
 expect(result?.error).toBeUndefined();
 expect(publish).not.toHaveBeenCalled();
 expect(hub.onWriterCompleted).not.toHaveBeenCalled();
 expect((await project.readFile(file)).hash).toBe(before.hash);
 const book=await project.state();
 expect(book.tasks.find(row=>row.id===task.id)?.status).not.toBe('completed');
 expect(book.reviews).toHaveLength(0);
 const next=await hub.runTask({...request,parentRunId:run.id,objective:'只把第一处改为反问。'});
 expect(runs[1].options.prompt).toContain(summary);
 await hub.cancel(next.id);
});

it('独立工作台隔离运行时，作者临时改题必须在登记任务前生效，旧请求不再进入模型',async()=>{
 const {project,hub,runs,file}=await fixture();
 const start=new EventChanges(),base=recordTask(start,await project.state(),{title:'整理出场次序',assignee:'writer'});
 await start.commit(project.eventStore);
 const snapshot=project.changeSnapshot.bind(project);
 vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async work=>{
  const update=new EventChanges();
  recordTask(update,await project.state(),{id:base.id,title:'保持原样',expectedUpdatedAt:base.updatedAt});
  await update.commit(project.eventStore);
  return snapshot(work);
 });
 await expect(hub.runTask({role:'writer',mode:'polish',adapterId:'codex',scope:[file],objective:base.title,
  creativeTaskId:base.id,completionCriteria:[]})).rejects.toThrow('任务要求已变化');
 expect(runs).toHaveLength(0);
 const state=await project.state();
 expect(state.agentTasks).toHaveLength(0);
 expect(state.tasks.find(row=>row.id===base.id)).toMatchObject({title:'保持原样'});
});

it('准备修订时作者撤掉意见，原决定和旧范围不跟着本轮再次发出',async()=>{
 const {project,hub,file,runs,decide,opinion,input}=await explanationSample();
 const snapshot=project.changeSnapshot.bind(project);
 vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async work=>{
   await decide('reject');return snapshot(work);
 });
 await expect(hub.runTask({role:'writer',mode:'revise',adapterId:'codex',scope:[file],objective:'按原建议处理',
  trackIntent:true,completionCriteria:[],commentIds:[input.commentId]})).rejects.toThrow(/意见|取舍/);
 expect(runs).toHaveLength(0);
 expect((await project.state()).agentTasks).toHaveLength(0);
 expect((await opinion()).status).toBe('rejected');
});

it('发起修订时创作任务、意见和运行登记在同一次写入中，登记失败不留半条消息',async()=>{
 const {project,hub,file,runs,opinion,input}=await explanationSample();
 const store=project.eventStore;
 const request={role:'writer' as const,mode:'revise' as const,adapterId:'codex' as const,scope:[file],objective:'调整称呼',
   trackIntent:true,completionCriteria:[],commentIds:[input.commentId]};
 const failed=vi.spyOn(store,'appendBatch').mockRejectedValueOnce(new Error('测试写入失败'));
 await expect(hub.runTask(request)).rejects.toThrow('测试写入失败');
 const types=failed.mock.calls[0][0].map(item=>item.type);
 failed.mockRestore();
 expect((await opinion()).status).toBe('open');
 expect((await project.state()).agentTasks).toHaveLength(0);
 expect(runs).toHaveLength(0);
 expect(types).toEqual(expect.arrayContaining(['agent.task','task.upsert','comment.updated']));
 const run=await hub.runTask(request);
 const events=await store.all();
 const tx=events.find(row=>row.type==='agent.task'&&row.payload.id===run.id)?.transaction;
 expect(tx?.size).toBeGreaterThanOrEqual(3);
 expect(events.filter(row=>row.transaction?.id===tx?.id).map(row=>row.type)).toEqual(types);
 expect((await project.state()).tasks.find(task=>task.id===run.creativeTaskId)?.latestRunId).toBe(run.id);
 expect((await opinion()).status).toBe('accepted');
 await hub.cancel(run.id);
});

it('进入盲读前报告与执行绑定在同一笔操作，不能单独留下一个运行中的报告',async()=>{
 const {project,hub,observe}=await fixture();
 const run=await observe();
 const rows=await project.eventStore.all();
 const tx=rows.find(row=>row.type==='agent.task'&&row.payload.id===run.id)?.transaction;
 expect(tx?.size).toBe(2);
 expect(rows.filter(row=>row.transaction?.id===tx?.id).map(row=>row.type).sort()).toEqual(['agent.task','review.report']);
 await hub.cancel(run.id);
});


it.each(['manual','selection'] as const)('在首次模型调用前稿件已变化，%s 审读不再发出旧稿',async mode=>{
 const {project,hub,runs,file}=await fixture();
 const old=await project.readFile(file);
 const snapshot=project.changeSnapshot.bind(project);
 vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async work=>{
   await project.writeFile(file,old.content+'新版本');return snapshot(work);
 });
 await expect(hub.runObserver({mode,adapterId:'codex',snapshot:{id:'id',...old,filePath:file,editorVersion:0,createdAt:'stamp',
  selection:mode==='selection'?{start:0,end:old.content.length}:undefined}})).rejects.toThrow(/改动|变化|版本/);
 expect(runs).toHaveLength(0);
 expect((await project.state()).agentTasks.some(run=>run.state==='running')).toBe(false);
 expect((await project.state()).reviews.some(row=>row.status==='running')).toBe(false);
});


it.each(['writer','observer'])('登记已写完但确认返回错误时，%s 不启动模型，已登记的运行仍能结束',async role=>{
 const {project,hub,runs,file,observe}=await fixture();
 const store=project.eventStore,commit=store.appendBatch.bind(store);
 vi.spyOn(store,'appendBatch').mockImplementationOnce(async (...args)=>{
   await commit(...args);throw new Error('登记回执丢失');
 });
 await expect(role==='writer'?hub.runTask({role:'writer',mode:'continue',adapterId:'codex',scope:[file],objective:'核对首笔记录',
   trackIntent:true,completionCriteria:[]}):observe()).rejects.toThrow('登记回执丢失');
 expect(runs).toHaveLength(0);
 expect(hub.hasActiveTasks).toBe(false);
 const state=await hub.workspaceState();
 expect(state.agentTasks).toHaveLength(1);
 const recorded=state.agentTasks[0];
 expect(recorded.state).toBe('failed');
 expect(recorded.error).toContain('登记回执丢失');
 if(role==='writer') expect(state.tasks.find(row=>row.id===recorded.creativeTaskId)?.status).toBe('blocked');
 else expect(state.reviews).toMatchObject([{taskId:recorded.id,status:'failed'}]);
 expect((await project.state()).agentTasks[0].state).toBe('failed');
});

function factNow(project:ProjectService,subject:string,statement:string){
  return project.eventStore.append('fact.upsert',{id:subject,subject,statement,category:'character',status:'author-confirmed',evidence:[],updatedAt:new Date().toISOString()},'author');
}

it.each(['writer','editor'] as const)('连接期间更正了正在使用的事实，%s 不发送旧版本，也不把任务登记成运行中',async role=>{
  const {file,project,hub,runs}=await fixture();
  await factNow(project,'临时测试','之前的设定');
  const snapshot=project.changeSnapshot.bind(project);
  vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async work=>{
    await factNow(project,'临时测试','修改的设定');
    return snapshot(work);
  });
  await expect(hub.runTask({adapterId:'codex',role,objective:'继续临时测试',scope:role==='writer'?[file]:[],
    readPaths:role==='writer'?[]:[file],completionCriteria:[],trackIntent:true})).rejects.toThrow(/设定|记录|依据/);
  expect(runs).toHaveLength(0);
  expect((await project.state()).agentTasks).toHaveLength(0);
});
it('其他条目的变化不需要重新准备写作，也不会为本轮补进未经选择的记录',async()=>{
  const {file,project,hub,runs}=await fixture();
  await factNow(project,'临时测试','当前设定');
  const snapshot=project.changeSnapshot.bind(project);
  vi.spyOn(project,'changeSnapshot').mockImplementationOnce(async work=>{
    await factNow(project,'渔夫','在山顶捡到石块');
    return snapshot(work);
  });
  await hub.runTask({adapterId:'codex',role:'writer',objective:'继续临时测试',scope:[file],completionCriteria:[],trackIntent:true});
  expect(runs[0].options.prompt).toContain('当前设定');
  expect(runs[0].options.prompt).not.toContain('山顶捡到石块');
  runs[0].finish(append(file,'下一行。'));
  await settled(hub);
});
it('独立阅读中作者已经做出新的取舍，第二遍不会沿用旧资料继续收费',async()=>{
  const {hub,observe,decide,runs,project}=await explanationSample();
  const run=await observe();
  await decide('reject');
  runs[0].finish();
  await settled(hub);
  const record=await hub.record(run.id);
  expect(record?.state).toBe('failed');
  expect(record?.calls?.map(row=>row.phase)).toEqual(['独立阅读']);
  expect(record?.error).toMatch(/取舍|决定/);
  expect((await project.state()).reviews.find(row=>row.taskId===run.id)?.coldReading?.readings).toHaveLength(1);
});


it('模型交付前本轮采用的设定已更正，旧设定下的改稿不能直接落入正文',async()=>{
  const {project,file,hub,runs}=await fixture();
  await factNow(project,'临时测试','门内');
  const prior=await project.readFile(file);
  const run=await hub.runTask({adapterId:'codex',role:'writer',objective:'继续临时测试',scope:[file],completionCriteria:[],trackIntent:true});
  await factNow(project,'临时测试','门外');
  runs[0].finish(append(file,'旧设定。'));
  await settled(hub);
  expect((await project.readFile(file)).content).toBe(prior.content);
  expect(await hub.record(run.id)).toMatchObject({state:'failed',error:expect.stringMatching(/设定|取舍/),changedFiles:[]});
});
it('只有精读真正引用过的故事事实改变才提示依据变化，改回原内容可继续核对',async()=>{
  const {project,observe,hub,runs}=await fixture();
  await factNow(project,'临时测试','门内');
  const run=await observe();
  runs[0].finish();
  await settled(hub);
  const report=async()=>(await project.state()).reviews.find(row=>row.taskId===run.id)!;
  expect((await report()).changedMaterials).toBeUndefined();
  await factNow(project,'渔夫','没有进屋');
  expect((await report()).changedMaterials).toBeUndefined();
  await factNow(project,'临时测试','门外');
  expect(await report()).toMatchObject({stale:false,changedMaterials:['story://facts']});
  await factNow(project,'临时测试','门内');
  expect((await report()).changedMaterials).toBeUndefined();
});

it.each(['参考章','参考章改空','设定','未保存参考','指定规划'] as const)('写作期间所依赖的%s变化，返回后不得覆盖正文', async mode=>{
  const {project,file,hub,runs}=await fixture();
  const reference=mode==='设定'?'canon/时令.md':mode==='指定规划'?'planning/提纲.md':'manuscript/work-1/第二章.md';
  await project.writeFile(reference,'山海已封。');
  const refs=mode==='设定'||mode==='指定规划'?[]:[reference];
  const before=await project.readFile(file);
  const task=await hub.runTask({adapterId:'codex',role:'writer',mode:'continue',objective:'依照提纲.md接写',scope:[file],readPaths:refs,completionCriteria:[]});
  expect(runs[0].options.prompt).toContain('山海已封');
  if(mode==='未保存参考')hub.draftFor=key=>key===reference?'稿件还在编辑':undefined;
  else await project.writeFile(reference,mode==='参考章改空'?'# 第二章':'山海未封。');
  runs[0].finish(continueText('写在旧依据之后。'));
  await settled(hub);
  expect((await project.readFile(file)).hash).toEqual(before.hash);
  const outcome=await hub.record(task.id);
  expect(outcome).toMatchObject({state:'failed',error:expect.stringMatching(/参考|依据/),changedFiles:[]});
  expect(outcome?.error).not.toMatch(/没有调用模型/);
  expect(runs).toHaveLength(1);
});
it('作者在编辑已指定的参考章时先让作者保存，不按旧稿发起写作',async()=>{
  const {project,file,hub,runs}=await fixture();
  const name='manuscript/work-1/第二章.md';
  await project.writeFile(name,'已保存的末句。');
  hub.draftFor=key=>key===name?'当前正在写的末句。':undefined;
  await expect(hub.runTask({adapterId:'codex',role:'writer',scope:[file],readPaths:[name],objective:'接着写',completionCriteria:[]})).rejects.toThrow(/保存|参考/);
  expect(runs).toHaveLength(0);
  expect((await project.state()).agentTasks).toHaveLength(0);
});
it('作者继续在旁边整理未指定的工作笔记，不会阻断本轮写作',async()=>{
  const {project,file,hub,runs}=await fixture();
  const reference='planning/周记.md';
  await project.writeFile(reference,'保留笔记。');
  const task=await hub.runTask({adapterId:'codex',role:'writer',mode:'continue',objective:'接着写',scope:[file],completionCriteria:[]});
  await project.writeFile(reference,'新周记。');
  runs[0].finish(continueText('另一行。'));
  await settled(hub);
  expect((await project.readFile(file)).content).toContain('另一行。');
  expect((await hub.record(task.id))?.state).toBe('completed');
});

it.each(['前章','点名原词'])('Writer 依据%s接续时，实际带入的章节发生变化要停止旧稿落盘',async target=>{
  const {project,file,hub,runs}=await fixture();
  const current='manuscript/work-1/第七章.md',prior='manuscript/work-1/第六章.md';
  await project.writeFile(file,'琉璃铭牌在档案架。');
  await project.writeFile(prior,'交班已结束。');
  await project.writeFile(current,'当前内容。');
  const task=await hub.runTask({adapterId:'codex',role:'writer',mode:'continue',objective:'接着前章，查明“琉璃铭牌”的位置。',scope:[current],completionCriteria:[]});
  expect(runs[0].options.prompt).toContain('在档案架');
  expect(runs[0].options.prompt).toContain('交班已结束');
  await project.writeFile(target==='前章'?prior:file,'外部修订。');
  runs[0].finish(continueText('旧版返回'));
  await settled(hub);
  expect((await project.readFile(current)).content).toBe('当前内容。');
  expect(await hub.record(task.id)).toMatchObject({state:'failed',error:expect.stringMatching(/参考|依据/),changedFiles:[]});
});

it('精读采用了创作目标后，改它才提示依据变化，不能把新计划误作正文过期',async()=>{
 const {project,file,observe,hub,runs}=await fixture();
 const goal=async(id:string,filePath:string,title:string,status='active')=>project.eventStore.append('goal.upsert',{
   id,filePath,level:'chapter',title,description:'',status,authority:'author-pinned',updatedAt:new Date().toISOString()
 },'author');
 const other='manuscript/work-1/第二章.md';
 await project.writeFile(other,'第二章。');
 await goal('referred',file,'含蓄交代职业');
 await goal('elsewhere',other,'只在下一章出现');
 const run=await observe();
 runs[0].finish();
 await settled(hub);
 const report=async()=>(await project.state()).reviews.find(row=>row.taskId===run.id)!;
 expect((await report()).changedMaterials).toBeUndefined();
 await goal('elsewhere',other,'改动下一章计划');
 expect((await report()).changedMaterials).toBeUndefined();
 await goal('referred',file,'写明职业');
 expect(await report()).toMatchObject({stale:false,changedMaterials:['story://directions']});
 await goal('referred',file,'含蓄交代职业');
 expect((await report()).changedMaterials).toBeUndefined();
 await goal('referred',file,'含蓄交代职业','paused');
 expect((await report()).changedMaterials).toEqual(['story://directions']);
});

async function crossChapterExplanation() {
  const data=await explanationSample('reader');
  const {project,file,input}=data;
  const other='manuscript/work-1/第二章.md',quote='用于核对第一章的一小段旁证';
  await project.writeFile(other,'# 第二章\n\n'+quote+'。不应为一句解释发送邻章全文。');
  const reference=await project.readFile(other);
  const report=readingFixture([file],input.snapshot.hash,'临时测试');
  report.createdAt=report.completedAt=new Date().toISOString();
  report.sources.push({filePath:other,hash:reference.hash,referenceOnly:true});
  report.status='findings';
  report.commentIds=[input.commentId];
  const start=input.snapshot.content.indexOf('临时测试');
  report.commentSources=[{commentId:input.commentId,filePath:file,quote:'临时测试',start,end:start+4,
    evidence:[{filePath:other,quote},{filePath:file,quote:'用于验证归因'}]}];
  await project.eventStore.append('agent.task',{id:'reader',role:'observer',state:'completed',adapterId:'codex',objective:'精读',
    startedAt:report.createdAt,endedAt:report.completedAt,workId:'work-1',changedFiles:[],scope:[file,other],startHashes:{},completionCriteria:[]},'agent');
  await project.eventStore.append('review.report',{...report},'observer');
  const state=await project.state();
  expect(state.reviews?.[0]?.gaps).toEqual([]);
  expect(state.reviews?.[0]).toMatchObject({stale:false,status:'findings'});
  return {...data,other,quote,reference};
}
it('解释一条意见时只发本次报告中核实过的旁证，引用和原意见同时受版本保护',async()=>{
  const {runs,quote,reference,other,hub,project,opinion,answer,input,explain}=await crossChapterExplanation();
  const record=await hub.runObserver({...input,question:'任意输入',explanationEvidence:[{filePath:other,quote:'不可信旁证',hash:reference.hash}]} as typeof input);
  const prompt=runs[0].options.prompt;
  expect(prompt).toContain(quote);
  expect(prompt).toContain(other);
  expect(prompt).not.toMatch(/不应为一句解释|任意输入|不可信旁证/);
  expect(record.materialSummary).toContainEqual(expect.objectContaining({title:'意见旁证',source:other,hash:reference.hash,characters:quote.length,truncated:true}));
  expect(record.scope).toEqual([input.snapshot.filePath]);
  runs[0].finish(answer);
  await settled(hub);
  expect((await opinion()).explanation?.id).toBe(record.id);
  expect(await explain()).toMatchObject({reused:true,id:record.id});
  expect(runs).toHaveLength(1);
  await project.writeFile(other,reference.content+'新版本',reference.hash);
  expect((await opinion()).explanation).toBeUndefined();
  await expect(explain()).rejects.toThrow(/已处理|已变化/);
  expect(runs).toHaveLength(1);
});
it('原意见的旁证有未保存手改时不发送旧证据，作者保存前不收费',async()=>{
  const {hub,other,reference,explain,runs}=await crossChapterExplanation();
  hub.draftFor=file=>file===other?reference.content+'还没保存':undefined;
  await expect(explain()).rejects.toThrow(/变化|改动|保存/);
  expect(runs).toHaveLength(0);
});

it('准备解释时对旧决定的请求不外发，回答途中作者改过旁证也不能挂在当前稿',async()=>{
  const {hub,other,reference,explain,runs,answer,opinion,input}=await crossChapterExplanation();
  await expect(hub.runObserver({...input,explanationPin:{id:input.commentId,version:'已撤回的旧选择',hash:input.snapshot.hash,updatedAt:'旧时间'}})).rejects.toThrow(/取舍/);
  expect(runs).toHaveLength(0);
  const task=await explain();
  hub.draftFor=file=>file===other?reference.content+'收到回复前改过':undefined;
  runs[0].finish(answer);
  await settled(hub);
  expect((await hub.record(task.id))?.state).toBe('failed');
  expect((await opinion()).explanation).toBeUndefined();
});

it('模型把依据代号写进规则时保留原建议，仅允许整理后的措辞进入后续本章材料',async()=>{
 const {profile,prepare,runs,file,confirmed,hub}=await memoryFixture()
 const {run}=await prepare()
 runs.at(-1)!.finish(JSON.stringify({summary:'F1 和 F2 都如此',rules:[{category:'voice',text:'尽量留白。F1这么选，F2也如此。',evidence:['F1','F2']}]}))
 await settled(hub)
 expect(run.finalMessage).not.toContain('F1')
 expect(run.finalMessage).toContain('整理')
 const rule=(await profile.get()).rules[0]
 expect(rule.chapterKey).toBe(file)
 const accept={id:rule.id,updatedAt:rule.updatedAt,status:'confirmed' as const}
 await expect(profile.upsert(accept)).rejects.toThrow(/编号/)
 expect(await confirmed()).not.toContain('尽量留白')
 await profile.upsert({...accept,text:'只在提到往事时留白。'})
 expect((await profile.get()).rules).toHaveLength(1)
 expect(await confirmed()).toContain('提到往事时留白')
 expect(await confirmed()).not.toMatch(/F1|F2|临时测试/)
})

it.each(['before-reply','after-progress'] as const)('第二遍超时仍保留失败，只能从已验证的完整首读重新核对 %s',async(mode)=>{
 const {project,hub,runs,file,evidenceRuns}=await fixture(mode);
 const source = await project.readFile(file);
 const first = await hub.runObserver({adapterId:'codex', mode:'manual', reasoningEffort:'high',
   snapshot:{id:'before-retry',filePath:file,content:source.content,hash:source.hash,editorVersion:1,createdAt:new Date().toISOString()}});
 expect(runs[0].options.startupTimeoutMs).toBe(300_000);
 runs[0].finish();
 await settled(hub);
 expect(evidenceRuns.map(r => r.startupTimeoutMs)).toEqual([600_000]);
 const state=await project.state();
 const report=state.reviews!.find(r=>r.taskId===first.id)!;
 const reader=state.agentTasks.find(r=>r.id===first.id)!;
 expect(report.status).toBe('failed');
 expect(reader.state).toBe('failed');
 expect(reader.calls?.map(row=>row.phase)).toEqual(['独立阅读','依据复核']);
 const {hash,content}=await project.readFile(file);
 const request={adapterId:'codex' as const,mode:'manual' as const,force:true,expectedHashes:{[file]:hash},referenceHashes:{},
   snapshot:{id:'retry',filePath:file,content,hash,editorVersion:1,createdAt:new Date().toISOString()},
   reuseReadingId:report.id,reasoningEffort:'high' as const};
 if(mode!=='before-reply'){
   expect(reader.coldReadAfterTimeout).toBeUndefined();
   await expect(hub.runObserver(request)).rejects.toThrow('首读');
   return;
 }
 expect(reader.coldReadAfterTimeout).toMatch(/^[a-f0-9]{64}$/);
 const resumed=await hub.runObserver(request);
 await settled(hub);
 expect(evidenceRuns.map(r => r.startupTimeoutMs)).toEqual([600_000, 600_000]);
 expect(runs).toHaveLength(1);
 const next=await project.state();
 expect(next.reviews!.find(r=>r.taskId===first.id)?.status).toBe('failed');
 const current=next.reviews!.find(r=>r.taskId===resumed.id)!;
 expect(current.reusedReadingId).toBe(report.id);
 expect(current.coldReading).toEqual(report.coldReading);
 expect(current.gaps.join('')).not.toContain('独立阅读与资料核对没有全部结束');
 expect(next.agentTasks.find(r=>r.id===resumed.id)?.calls?.map(c=>c.phase)).toEqual(['依据复核']);
 await expect(hub.runObserver(request)).rejects.toThrow('首读');
 expect(runs).toHaveLength(1);
});

it('沿用本稿的独立初读时，只发起一次资料复核。不能伪造初读、跨版本重用或在失败时偷偷花两次', async()=>{
 const {project,hub,runs,file,observe}=await fixture();
 const initial=await observe();
 runs[0].finish();
 await settled(hub);
 const original=(await project.state()).reviews!.find(r=>r.taskId===initial.id)!;
 expect(original.status).toBe('incomplete');
 const {hash,content}=await project.readFile(file);
 const input={adapterId:'codex' as const,mode:'manual' as const,force:true,expectedHashes:{[file]:hash},referenceHashes:{},
   snapshot:{id:'retry',filePath:file,content,hash,editorVersion:1,createdAt:new Date().toISOString()},
   reuseReadingId:original.id,coldReading:{readings:[]}};
 const next=await hub.runObserver(input);
 expect(runs).toHaveLength(1);
 await settled(hub);
 const state=await project.state();
 const task=state.agentTasks.find(r=>r.id===next.id)!;
 const report=state.reviews!.find(r=>r.taskId===next.id)!;
 expect(task.calls?.map(c=>c.phase)).toEqual(['依据复核']);
 expect(task.reusedReadingId).toBe(original.id);
 expect(report.reusedReadingId).toBe(original.id);
 expect(report.coldReading).toEqual(original.coldReading);
 expect(report.coldReading?.readings).toHaveLength(1);
 expect(report.status).toBe('incomplete');
 expect(report.gaps.join('')).not.toContain('独立阅读与资料核对没有全部结束');
 await expect(hub.runObserver(input)).rejects.toThrow('首读');
 await expect(hub.runObserver({...input,reuseReadingId:report.id})).rejects.toThrow('首读');
 await expect(hub.runObserver({...input,reuseReadingId:'no-record'})).rejects.toThrow('首读');
 await expect(hub.runObserver({...input,force:false})).rejects.toThrow('首读');
 await project.writeFile(file,content+'另一个版本。',hash);
 const newer=await project.readFile(file);
 await expect(hub.runObserver({...input,expectedHashes:{[file]:newer.hash},snapshot:{...input.snapshot,hash:newer.hash,content:newer.content}})).rejects.toThrow('首读');
 expect(runs).toHaveLength(1);
});

it('问选段只使用指定范围，一次回答；同稿换问题不复用，自动与普通检查不带入上次的问题',async()=>{
 const {hub,project,file,runs}=await fixture();
 const {hash,content}=await project.readFile(file);
 const start=content.indexOf('用于验证');
 const range={start,end:content.length};
 const input={adapterId:'codex' as const,mode:'selection' as const,question:'物件到了谁手里？',snapshot:{
    id:'question',filePath:file,content,hash,editorVersion:1,createdAt:new Date().toISOString(),selection:range}};
 const answer=JSON.stringify({summary:'只能从动作看出由她暂时拿着。',excerpt:'临时测试文本',comments:[]});
 const first=await hub.runObserver(input);
 expect(runs[0].options.prompt).toContain('作者只问这一点');
 expect(runs[0].options.prompt).not.toMatch(/取舍历史|任务记录/);
 runs[0].finish(answer);
 await settled(hub);
 const done=(await project.state()).agentTasks.find(t=>t.id===first.id)!;
 expect(done).toMatchObject({role:'observer',state:'completed',appliedSkills:['选段提问'],readingRange:range,
   readingQuestion:input.question,snapshotHash:hash,readingExcerpt:{quote:'临时测试文本'},changedFiles:[]});
 expect(done.calls).toHaveLength(1);
 expect((await hub.runObserver({...input,question:'  '+input.question+' '})).id).toBe(first.id);
 expect(runs).toHaveLength(1);
 await hub.runObserver({...input,question:'这个人自己知道吗？'});
 expect(runs[1].options.prompt).not.toContain(input.question);
 runs[1].finish(answer);
 await settled(hub);
 const spot=await hub.runObserver({...input,question:undefined});
 expect(runs[2].options.prompt).not.toContain('作者只问这一点');
 expect(runs[2].options.prompt).not.toContain(input.question);
 runs[2].finish(answer);
 await settled(hub);
 expect((await hub.record(spot.id)).readingRange).toEqual(range);
 expect((await hub.record(spot.id)).readingQuestion).toBeUndefined();
 for (const question of [' ','甲'.repeat(501),4 as unknown as string]) {
   await expect(hub.runObserver({...input,question})).rejects.toThrow('问题');
 }
 await expect(hub.runObserver({...input,mode:'automatic'})).rejects.toThrow('问题');
 expect((await project.readFile(file)).hash).toBe(hash);
 expect(runs).toHaveLength(3);
 expect((await project.state()).reviews).toHaveLength(0);
});

it('作者收窄范围后答复按收窄范围记账、复用，不能再把前后文带回来',async()=>{
 const {hub,project,file,runs}=await fixture();
 const {hash,content}=await project.readFile(file);
 const start=content.indexOf('临时测试文本'), end=start+'临时测试文本'.length;
 const input={adapterId:'codex' as const,mode:'selection' as const,question:'这句读起来像草稿吗？',snapshot:{
    id:'question',filePath:file,content,hash,editorVersion:1,createdAt:new Date().toISOString(),selection:{ start,end }}};
 const compact={...input,selectedOnly:true as const};
 const answer=JSON.stringify({summary:'缺少前后文，只能判断这是测试字样。',excerpt:'临时测试文本',comments:[]});
 const run=await hub.runObserver(compact);
 expect(runs[0].options.prompt).not.toContain('用于验证');
 runs[0].finish(answer);await settled(hub);
 const stored=(await project.state()).agentTasks.find(t=>t.id===run.id)!;
 expect(stored).toMatchObject({state:'completed',selectedOnly:true,readingRange:{start,end},readingQuestion:input.question});
 expect(stored.materialSummary?.[0]).toMatchObject({title:'只读选段',characters:end-start});
 expect((await hub.runObserver(compact)).id).toBe(run.id);
 await hub.runObserver(input);
 expect(runs[1].options.prompt).toContain('用于验证');
 runs[1].finish(answer);await settled(hub);
 for(const change of [{selectedOnly:'true'},{question:undefined},{mode:'automatic'}]){
   await expect(hub.runObserver({...compact,...change} as never)).rejects.toThrow(/问题|前后文/);
 }
 expect(runs).toHaveLength(2);
 expect((await project.readFile(file)).hash).toBe(hash);
});

it('只读本章在预览、启动和重试时都不检索邻章、故事资料、档案或前一轮，保留本轮作者补充',async()=>{
  const {project,hub,runs,file}=await fixture();
  const second='manuscript/work-1/第二章.md';
  const content='用于独立咨询的测试正文。';
  await project.writeFile(second,content,undefined,true);
  const assembler=new ContextAssembler(project);
  const task='只读本章，动作能接上吗？';
  const input={role:'editor' as const,filePath:second,task,content,onlyChapter:true};
  const withOther=await assembler.build({...input,onlyChapter:undefined});
  expect(withOther.items.some(row=>row.source===file&&row.included)).toBe(true);
  const pack=await assembler.build(input);
  expect(pack.items.map(row=>row.source)).toEqual([second]);
  expect(pack.onlyChapter).toBe(true);
  const {addAuthorContextNote}=await import('../src/lib/context-pack');
  const noted=await assembler.build(input,addAuthorContextNote(pack,'只说这轮的衔接','qa-supplement').pack);
  const request={role:input.role,scope:[second],writePaths:[],readPaths:[],adapterId:'codex' as const,objective:task,
     completionCriteria:[],onlyChapter:true,contextPack:{...noted,previewed:true}};
  await expect(hub.runTask({...request,readPaths:[file]})).rejects.toThrow(/只读本章/);
  await expect(hub.runTask({...request,onlyChapter:false})).rejects.toThrow(/范围|本章/);
  await expect(hub.runTask({...request,contextPack:undefined})).rejects.toThrow(/范围|本章/);
  expect(runs).toHaveLength(0);
  const run=await hub.runTask(request);
  expect(run.onlyChapter).toBe(true);
  expect(runs[0].options.readOnly).toBe(true);
  expect(runs[0].options.prompt).toContain('只说这轮的衔接');
  expect(runs[0].options.prompt).toContain(content);
  expect(runs[0].options.prompt).not.toContain('用于验证归因');
  expect(runs[0].options.prompt).not.toContain('工作台状态');
  expect(run.materialSummary?.map(row=>row.source)).not.toContain(file);
  runs[0].finish('这不是有效的分析');
  await settled(hub);
  const failed=(await hub.record(run.id))!;
  const {followupPlan}=await import('../src/lib/agent-followup');
  expect(followupPlan(await project.state(),failed,true).preset.onlyChapter).toBe(true);
  const {previousSummary}=await import('../electron/main/agents/invocation');
  expect(previousSummary({...failed,state:'completed',finalMessage:'旧资料'},request)).toBeUndefined();
  await expect(assembler.build({...input,role:'writer'})).rejects.toThrow(/只读本章/);
  await expect(assembler.build({...input,filePath:'planning/方向.md'})).rejects.toThrow(/只读本章/);
  await expect(assembler.build({...input,budget:4000,content:'输入'.repeat(2200)})).rejects.toThrow(/过长|字符|预算/);
});

it('单章预览后移走原件再建同名同文稿，旧请求必须在委托启动前失效', async () => {
  const { project, hub, runs, file } = await fixture();
  const assembler = new ContextAssembler(project);
  const content = (await project.readFile(file)).content;
  const input = {
    role: 'editor' as const,
    filePath: file,
    task: '只读本章，核对称谓',
    content,
    onlyChapter: true,
  };
  const first = await assembler.build(input);
  await project.moveFile(file, 'manuscript/work-1/归档.md');
  await project.writeFile(file, content, undefined, true);
  const fresh = await assembler.build(input);
  expect(first.items[0].hash).toBe(fresh.items[0].hash);
  expect(first.inputHash).not.toBe(fresh.inputHash);
  const request = {
    role: input.role,
    scope: [file],
    writePaths: [],
    readPaths: [],
    adapterId: 'codex' as const,
    objective: input.task,
    completionCriteria: [],
    onlyChapter: true,
  };
  for (const previewed of [true, false]) {
    await expect(hub.runTask({ ...request, contextPack: { ...first, previewed } })).rejects.toThrow(
      /原稿|移走|重新选择/
    );
  }
  expect(runs).toHaveLength(0);
  expect((await project.state()).agentTasks).toHaveLength(0);
});
it('明确选择的参考、可改章和研究资料按文件归属核对，同名同文不转移选择。未关联的改名不重置', async () => {
  const { project, hub, runs, file } = await fixture();
  const chapter = 'manuscript/work-1/备选章.md',
    memo = 'planning/一条参考.md';
  const content = '材料夹具';
  await project.writeFile(chapter, content, undefined, true);
  await project.writeFile(memo, content, undefined, true);
  const assembler = new ContextAssembler(project);
  const base = {
    filePath: file,
    role: 'writer' as const,
    mode: 'continue' as const,
    task: '按参考补足一处',
    content: (await project.readFile(file)).content,
  };
  const ref = { ...base, writePaths: [file], readPaths: [chapter, memo] };
  const write = { ...base, writePaths: [file, chapter] };
  const plain = { ...base, mode: 'baseline' as const, writePaths: [file] };
  const [r, w, p] = await Promise.all([assembler.build(ref), assembler.build(write), assembler.build(plain)]);
  await project.moveFile(memo, 'planning/归档.md');
  await project.writeFile(memo, content, undefined, true);
  await expect(assembler.build({ ...ref, sourceKeys: r.sourceKeys })).rejects.toThrow(/原稿|移走|重新选择/);
  await expect(assembler.build({ ...write, sourceKeys: w.sourceKeys })).resolves.toHaveProperty(
    'task',
    base.task
  );
  const again = await assembler.build(ref);
  await project.moveFile(chapter, 'manuscript/work-1/归档.md');
  await project.writeFile(chapter, content, undefined, true);
  for (const [request, pack] of [
    [write, w],
    [ref, again],
  ] as const) {
    await expect(
      hub.runTask({
        role: request.role,
        scope: request.writePaths,
        mode: request.mode,
        readPaths: 'readPaths' in request ? request.readPaths : [],
        adapterId: 'codex',
        objective: request.task,
        completionCriteria: [],
        contextPack: { ...pack, previewed: false },
      })
    ).rejects.toThrow(/原稿|移走|重新选择/);
  }
  expect(runs).toHaveLength(0);
  expect((await assembler.build(plain)).inputHash).toBe(p.inputHash);
  await project.moveFile(file, 'manuscript/work-1/起稿.md');
  await project.writeFile(file, base.content, undefined, true);
  expect((await assembler.build(plain)).inputHash).not.toBe(p.inputHash);
});

it('试读只发本章，读者、编辑与普通选段各自留有一次可复用的阅读记录',async()=>{
 const {hub,project,file,runs}=await fixture();
 const {hash,content}=await project.readFile(file);
 const selection={start:0,end:content.length};
 const input={adapterId:'codex' as const,mode:'selection' as const,lens:'reader' as const,snapshot:{
    id:'reader',filePath:file,content,hash,editorVersion:1,createdAt:new Date().toISOString(),selection}};
 const answer=JSON.stringify({summary:'测试阅读感受',excerpt:'临时测试文本',comments:[]});
 await expect(hub.runObserver({...input,snapshot:{...input.snapshot,selection:{...selection,start:1}}})).rejects.toThrow('整章');
 await expect(hub.runObserver({...input,question:'可否'})).rejects.toThrow('整章');
 await expect(hub.runObserver({...input,mode:'manual'})).rejects.toThrow('单章');
 for (const [i,lens] of (['reader','editor',undefined] as const).entries()){
   const started=await hub.runObserver({...input,lens});
   if(lens){
     expect(runs[i].options.prompt).toContain(lens==='reader'?'普通中文小说读者':'文学编辑');
     expect(runs[i].options.prompt).not.toMatch(/取舍历史|任务记录|作者计划/);
   }
   runs[i].finish(answer);
   await settled(hub);
   const record=(await project.state()).agentTasks.find(t=>t.id===started.id)!;
   expect(record.calls).toHaveLength(1);
   expect(record.readingLens).toBe(lens);
   expect(record.readingExcerpt?.quote).toBe('临时测试文本');
   if(lens) expect(record.materialSummary?.[0]).toMatchObject({title:'仅本章正文',truncated:false,hash});
   expect((await hub.runObserver({...input,lens})).id).toBe(started.id);
 }
 expect(runs).toHaveLength(3);
 expect((await project.state()).reviews).toHaveLength(0);
 expect((await project.readFile(file)).hash).toBe(hash);
});

import { DeliveryReviews } from '../electron/main/delivery-review';
import { DEFAULT_SETTINGS as readingSettings } from '../src/shared/constants';
import { deliveryReview as afterDelivery } from '../src/shared/review-policy';

it('作者选择交稿后检查改处，队列能通过真实选段权限核对并留下这一版的回执', async () => {
  const { project, hub, runs, file } = await fixture();
  const queue = new DeliveryReviews(
    project, hub, { get: async () => readingSettings } as never, () => false, () => {}
  );
  hub.onWriterCompleted = record => queue.enqueue(record);
  const task = await hub.runTask({
    role: 'writer', adapterId: 'codex', mode: 'continue', scope: [file], completionCriteria: [],
    objective: '交付后局部核对夹具', reviewAfter: afterDelivery(readingSettings, 'changes'),
  });
  runs[0].finish(continueText('这次改动的位置。'));
  await hub.waitForTask(task.id);
  await vi.waitFor(() => expect(runs.length === 2 || !queue.pending).toBe(true));
  expect(runs, (await project.state()).reviews.map(r => r.summary).join(' ')).toHaveLength(2);
  expect(runs[1].options.prompt).toContain('这次改动的位置。');
  expect(runs[1].options.prompt).not.toContain('作者只问这一点');
  runs[1].finish(JSON.stringify({ excerpt: '这次改动的位置。', summary: '定位成功', comments: [] }));
  await vi.waitFor(() => expect(queue.pending).toBe(false));
  const state = await project.state();
  expect(state.reviews).toEqual([]);
  expect(state.agentTasks.find(x => x.checkedWriterId === task.id)).toMatchObject({
    state: 'completed', observation: 'selection', snapshotHash: task.deliveryHashes![file],
    readingExcerpt: { quote: '这次改动的位置。' },
    promptVersion: '2026.12.17.48',
  });
});

it('交稿后不能把自动检查伪装成作者手动选段问题', async () => {
  const { project, hub, runs, file } = await fixture();
  const { content, hash } = await project.readFile(file);
  await expect(hub.runObserver({
    adapterId: 'codex', mode: 'selection', sourceWriterTaskId: 'task', question: '请看改动。',
    snapshot: { id: 'spot', filePath: file, content, hash, editorVersion: 1,
      selection: { start: 0, end: content.length }, createdAt: new Date().toISOString() },
  })).rejects.toThrow('手动选段');
  expect(runs).toHaveLength(0);
});

it.each([false, true])('交稿后可选独立读者，超长稿不自动加费或降成只读节选 %s', async (long) => {
  const { project, hub, runs, file } = await fixture();
  const queue = new DeliveryReviews(
    project, hub, { get: async () => readingSettings } as never, () => false, () => {}
  );
  hub.onWriterCompleted = record => queue.enqueue(record);
  const task = await hub.runTask({
    role: 'writer', adapterId: 'codex', mode: 'continue', scope: [file], completionCriteria: [],
    objective: '不要让读者提前知道的任务信息', reviewAfter: afterDelivery(readingSettings, 'reader'),
  });
  runs[0].finish(continueText('接到的文字。' + (long ? '甲'.repeat(6100) : '')));
  await hub.waitForTask(task.id);
  await vi.waitFor(() => expect(runs.length === 2 || !queue.pending).toBe(true));
  const page = await project.readFile(file);
  if (long) {
    expect(runs).toHaveLength(1);
    expect((await project.state()).reviews[0]).toMatchObject({
      attemptedCheck: 'reader', status: 'failed', sourceWriterTaskId: task.id,
      summary: expect.stringContaining('6,000'),
    });
    return;
  }
  expect(runs).toHaveLength(2);
  expect(runs[1].options.prompt).toContain(page.content);
  expect(runs[1].options.prompt).not.toContain('不要让读者提前知道');
  expect(runs[1].options.reasoningEffort).toBe('medium');
  runs[1].finish(JSON.stringify({ excerpt: '接到的文字。', summary: '读过', comments: [] }));
  await vi.waitFor(() => expect(queue.pending).toBe(false));
  const restored = new ProjectService('reopen-reader-check');
  await restored.open(project.activeRoot);
  const state = await restored.state();
  expect(state.reviews).toEqual([]);
  expect(state.agentTasks.find(x => x.checkedWriterId === task.id)).toMatchObject({
    state: 'completed', observation: 'selection', snapshotHash: task.deliveryHashes![file],
    readingLens: 'reader', readingRange: { start: 0, end: page.content.length },
    readingExcerpt: { quote: '接到的文字。' },
  });
  await expect(hub.runObserver({
    adapterId: 'codex', mode: 'selection', lens: 'reader', sourceWriterTaskId: 'other',
    expectedHashes: { [file]: page.hash },
    snapshot: { id: 'delivery', filePath: file, content: page.content, hash: page.hash, editorVersion: 1,
      selection: { start: 0, end: page.content.length }, createdAt: new Date().toISOString() },
  })).rejects.toThrow('本次交稿');
  expect(runs).toHaveLength(2);
});
