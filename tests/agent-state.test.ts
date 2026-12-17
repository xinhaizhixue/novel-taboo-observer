import {readingFixture} from './reading-fixture';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentHub, scopesOverlap } from '../electron/main/agents/hub.js';
import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';
import type { AgentTaskRecord, ReviewReport } from '../src/shared/types.js';
import type { AgentAdapter } from '../electron/main/agents/adapter.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('Agent 中断恢复', () => {
  it('全书规划 Agent 的候选保留作品级范围，等待作者选定', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-outline-project-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-outline-data-'));
    roots.push(root, appData);
    const project = new ProjectService('outline-session');
    await project.create({ root, title: '路线测试', kind: 'novel' });
    const route = { title: '第一路线', pitch: '先救人，再建立长期安全区。', effect: '阶段回报明确', causalChain: ['救人', '扩建'], tradeoffs: ['需要补给'], risks: ['重复'], followUpImpact: '进入下一卷', requiredSetup: ['第一盏灯'], firstChapterGoal: '救回第一人' };
    const finalMessage = JSON.stringify({ title: '全书路线候选', diagnosis: '尚无大纲', highImpactQuestions: ['终局是什么？'], recommendedGoal: '建议先审议路线', routes: [route, { ...route, title: '第二路线', pitch:'先找补给，失去救人的时机。', causalChain:['补给','错过'], firstChapterGoal:'在分路口决定去向' }] });
    const adapter: AgentAdapter = {
      id: 'codex',
      info: async () => ({ id: 'codex', name: 'Fixture', command: 'fixture', available: true, capabilities: { persistentSession: false, resumeSession: false, appendMessage: false, cancel: true, structuredOutput: true, fileModification: false, interAgentMessaging: false, approvalEvents: false, usage: false } }),
      run: () => ({ process: { kill: () => true } as never, completed: Promise.resolve({ sessionId: 'outline-session', finalMessage, exitCode: 0, raw: [] }) })
    };
    const hub = new AgentHub(appData, project, [adapter]);
    const task = await hub.runTask({ adapterId: 'codex', role: 'architect', navigationScope: 'work', objective: '提出全书规划', scope: ['planning', 'canon'], completionCriteria: [] });
    await hub.waitForTask(task.id);
    const state = await project.state();
    expect(state.proposals[0]).toMatchObject({ status: 'pending', planningScope: 'work', title: '全书路线候选' });
    expect(state.proposals[0].routes).toHaveLength(2);
  });

  it('识别目录与子文件的 Writer 修改范围重叠', () => {
    expect(scopesOverlap(['manuscript'], ['manuscript/第一卷/第一章.md'])).toBe(true);
    expect(scopesOverlap(['manuscript/第一卷'], ['manuscript/第二卷'])).toBe(false);
    expect(scopesOverlap(['manuscript/第一章.md'], ['./manuscript/第一章.md'])).toBe(true);
  });

  it('拒绝重叠范围的并发 Writer，同时允许互不重叠的卷并行', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-writer-lock-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-writer-lock-data-'));
    roots.push(root, appData);
    const project = new ProjectService('writer-lock-session');
    await project.create({ root, title: 'Writer 门禁', kind: 'novel' });
    const fake: AgentAdapter = {
      id: 'codex',
      info: async () => ({ id: 'codex', name: 'Fake Codex', command: 'fake', available: true, capabilities: { persistentSession: true, resumeSession: true, appendMessage: false, cancel: true, structuredOutput: true, fileModification: true, interAgentMessaging: false, approvalEvents: false, usage: false } }),
      run: () => {
        let finish!: (result: { sessionId?: string; finalMessage: string; exitCode: number; raw: string[] }) => void;
        const completed = new Promise<{ sessionId?: string; finalMessage: string; exitCode: number; raw: string[] }>((resolve) => { finish = resolve; });
        const process = { kill: () => { finish({ sessionId: 'fake-session', finalMessage: '', exitCode: 143, raw: [] }); return true; } };
        return { process: process as never, completed };
      }
    };
    const hub = new AgentHub(appData, project, [fake]);
    await project.writeFile('manuscript/第一卷/第一章.md', 'A', undefined, true);
    await project.writeFile('manuscript/第二卷/第一章.md', 'B', undefined, true);
    await expect(hub.runTask({ adapterId: 'codex', role: 'writer', objective: '整目录', scope: ['manuscript/第一卷'], completionCriteria: [] })).rejects.toThrow('不可授权整个目录');
    await hub.runTask({ adapterId: 'codex', role: 'writer', objective: '写第一卷', scope: ['manuscript/第一卷/第一章.md'], completionCriteria: [] });
    await expect(hub.runTask({ adapterId: 'codex', role: 'writer', objective: '重复写第一卷', scope: ['manuscript/第一卷/第一章.md'], completionCriteria: [] })).rejects.toThrow('重叠范围');
    await expect(hub.runTask({ adapterId: 'codex', role: 'writer', objective: '写第二卷', scope: ['manuscript/第二卷/第一章.md'], completionCriteria: [] })).resolves.toMatchObject({ state: 'running' });
    const memory={ adapterId: 'codex' as const, role: 'memory-curator' as const, objective: '提炼近期风格', scope: ['planning', 'canon'], completionCriteria: [] };
    await expect(hub.runTask(memory)).rejects.toThrow('两处不同原文');
    for(const [index,quote] of ['A','B'].entries()){
      const stamp=new Date().toISOString();
      const file=index?'manuscript/第二卷/第一章.md':'manuscript/第一卷/第一章.md';
      const source=await project.readFile(file);
      await project.eventStore.append('comment.created',{id:'issue-'+index,status:'intentional',summary:'提议补全短句',createdAt:stamp,
        updatedAt:stamp,anchor:{filePath:file,snapshotHash:source.hash,quote,start:0,end:1},messages:[
          {id:'author-'+index,source:'author',body:'作者有意保留：人物说话习惯单字回答',createdAt:stamp},
          {id:'operation-'+index,source:'author',body:'已交给助手修订：本轮合并修订',createdAt:stamp}
        ]} as never,'author');
    }
    await hub.runTask(memory);
    await expect(hub.runTask(memory)).rejects.toThrow('相同的“提炼长期偏好”任务已经在运行');
    await expect(hub.runTask({ adapterId: 'codex', role: 'researcher', objective: '越权研究', scope: ['manuscript'], completionCriteria: [] })).rejects.toThrow('只允许写入 research');
    await hub.cancelAll();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it('应用重启后把遗留运行任务标为中断，绝不自动重跑', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-interrupted-project-'));
    const appData = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-interrupted-data-'));
    roots.push(root, appData);
    const project = new ProjectService('first-session');
    await project.create({ root, title: '中断测试', kind: 'novel' });
    const record: AgentTaskRecord = { id: 'agent-running', adapterId: 'codex', role: 'writer', state: 'running', objective: '续写', scope: ['manuscript/第一章.md'], completionCriteria: ['完成场景'], startedAt: new Date().toISOString(), startHashes: {}, changedFiles: [] };
    await project.eventStore.append('agent.task', record as never, 'agent');
    const report: ReviewReport = {
      id: 'review-interrupted', taskId: record.id, scope: 'chapter', status: 'running', primaryFile: 'manuscript/第一章.md', createdAt: record.startedAt,
      summary: '正在逐项审阅；尚无结论。', sources: [], omittedPaths: [], gaps: [], assessments: [], commentIds: [], unanchored: []
    };
    await project.eventStore.append('review.report', report as never, 'observer');
    await project.eventStore.append('review.report', { ...report, id: 'review-no-task', taskId: 'task-not-persisted' } as never, 'observer');

    const reopened = new ProjectService('second-session');
    await reopened.open(root);
    const hub = new AgentHub(appData, reopened);
    await hub.reconcileInterrupted();
    const restored = (await reopened.state()).agentTasks.find((item) => item.id === record.id);
    expect(restored?.state).toBe('interrupted');
    expect(restored?.error).toContain('不会自动重跑');
    const reviews = (await reopened.state()).reviews ?? [];
    expect(reviews).toHaveLength(2);
    for (const review of reviews) {
      expect(review.status).toBe('failed');
      expect(review.summary).toContain('未自动重跑');
      expect(review.gaps.join('')).toContain('未获得完整结论');
      expect(review.completedAt).toBeTruthy();
    }
    await hub.reconcileInterrupted();
    expect((await reopened.state()).reviews).toEqual(reviews);
  });

  it('作者退回的可读性任务不会因模型报告 clear 而自动完成', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-reader-gate-')); roots.push(root);
    const project = new ProjectService('reader-gate');
    await project.create({ root: path.join(root, 'novel'), title: '读感验收', kind: 'novel' });
    const state = await project.state();
    const task = state.tasks.find((item) => item.status === 'now')!;
    await project.eventStore.append('task.upsert', { ...task, requiresAuthorReadability: true } as never, 'author');
    await project.writeFile('manuscript/第一章.md','她打开门，收了伞。');
    const file = await project.readFile('manuscript/第一章.md');
    const writer: AgentTaskRecord = { id: 'reader-writer', adapterId: 'codex', role: 'writer', state: 'completed', objective: '重写', creativeTaskId: task.id, scope: [file.path], completionCriteria: [], startedAt: new Date().toISOString(), startHashes: {}, changedFiles: [file.path] };
    await project.eventStore.append('agent.task', writer as never, 'agent');
    const report: ReviewReport = { ...readingFixture([file.path],hashText(file.content),file.content),id:'reader-report',taskId:'reviewer',sourceWriterTaskId:writer.id,createdAt:new Date().toISOString(),completedAt:new Date().toISOString(),summary:'模型未发现问题' };
    await project.eventStore.append('review.report', report as never, 'observer');
    const unproven=(await project.state()).reviews![0];
    expect(unproven.status).toBe('incomplete');
    expect(unproven.gaps.join('')).toContain('审阅任务');
    const reader:AgentTaskRecord={...writer,id:'reviewer',role:'observer',checkedWriterId:writer.id,changedFiles:[],endedAt:report.completedAt};
    await project.eventStore.append('agent.task', reader as never, 'observer');
    expect((await project.state()).reviews![0].status).toBe('clear');
    const hub = new AgentHub(path.join(root, 'data'), project);
    await (hub as any).settleWriterTask(writer.id);
    const blocked = (await project.state()).tasks.find((item) => item.id === task.id)!;
    expect(blocked).toMatchObject({ status: 'now', requiresAuthorReadability: true });
    expect(blocked.agentWork).toContain('作者顺读');
    await project.eventStore.append('task.upsert', { ...blocked, status: 'completed' } as never, 'author');
    await (hub as any).settleWriterTask(writer.id);
    expect((await project.state()).tasks.find((item) => item.id === task.id)?.status).toBe('completed');
  });
});
