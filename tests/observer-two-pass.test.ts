import { RecoveryStore } from '../electron/main/recovery.js';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';
import { hashText } from '../electron/main/utils.js';
import { comparisonQuestions, pinRecheck } from '../src/shared/recheck.js';
import { readingFixture } from './reading-fixture';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentHub } from '../electron/main/agents/hub.js';
import { coldReadingGaps, readingWindows } from '../electron/main/literary-review.js';
import { ProjectService } from '../electron/main/project.js';
import type { AgentAdapter, AdapterRunOptions, AdapterRunResult } from '../electron/main/agents/adapter.js';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function setup(invalid = false, hold = false, wrapped = false, issue = false, third = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'two-pass-'));
  roots.push(root);
  const project = new ProjectService('two-pass');
  await project.create({ root: path.join(root, 'novel'), title: '样本', kind: 'novel' });
  const main = third ? 'manuscript/第三章.md' : 'manuscript/第一章.md';
  if (third) {
    await project.writeFile('manuscript/第一章.md', '先前的门闩。');
    await project.writeFile('manuscript/第二章.md', '敲门。');
  }
  await project.writeFile(main, '门没开。他把信塞进门缝。');
  await project.writeFile('canon/寄信人.md', '寄信人知道的事实 SECRET_OUTLINE。', undefined, true);
  const file = await project.readFile(main);
  const calls: AdapterRunOptions[] = [];
  const response: Record<string, unknown> = {};
  if (third) {
    const fixture = readingFixture([main],file.hash,file.content);
    Object.assign(response, { assessments: fixture.assessments, chapterReadings: fixture.chapterReadings });
  }
  const adapter: AgentAdapter = {
    id: 'claude',
    info: async () => ({
      id: 'claude',
      name: 'test',
      available: true,
      command: 'test',
      capabilities: {} as never,
    }),
    run: (options) => {
      calls.push(options);
      let resolve!: (r: Awaited<AdapterRunResult['completed']>) => void;
      const completed = new Promise<Awaited<AdapterRunResult['completed']>>((r) => (resolve = r));
      const originalQuote = invalid ? '不存在的句子' : file.content;
      const output = options.pureText
        ? {
            readings: [
              {
                filePath: file.path,
                quote: wrapped ? `“${originalQuote}”` : originalQuote,
                understanding: '只根据正文阅读，送信人敲不开门，改用门缝送信。',
                sceneTrace: [
                  {
                    windowIndex: 1,
                    quote: originalQuote,
                    placeAndPeople: '门口的送信人',
                    immediateGoal: '送信',
                    actionAndResult: '改从门缝投递',
                    bridge: '门关着，需另想办法',
                    clarity: 'clear',
                    readerQuestion: '',
                  },
                ],
                dialogueChecks: [],
                frictions: [],
              },
            ],
          }
        : {
            summary: '第二遍完成',
            comments: issue
              ? [
                  {
                    filePath: file.path,
                    quote: file.content,
                    summary: '提示',
                    evidence: '说明影响',
                    suggestedAction: '试改一处',
                    issueType: '连贯性',
                  },
                ]
              : [],
            reviewResult: 'not-applicable',
            ...response,
          };
      if (!hold) resolve({ finalMessage: JSON.stringify(output), exitCode: 0, raw: [] });
      return {
        completed,
        process: {
          kill: () => {
            resolve({ finalMessage: '', exitCode: 143, raw: [] });
            return true;
          },
        } as never,
      };
    },
  };
  const hub = new AgentHub(path.join(root, 'runtime'), project, [adapter]);
  const task = await hub.runObserver({
    adapterId: 'claude',
    mode: 'manual',
    snapshot: {
      ...file,
      filePath: file.path,
      id: 'snapshot',
      editorVersion: 0,
      createdAt: new Date().toISOString(),
    },
    contextPack: {
      id: 'test',
      task: '读稿',
      budget: 1000,
      characters: 10,
      createdAt: 'now',
      gaps: [],
      items: [
        {
          id: 'hidden',
          kind: 'canon',
          title: '写作意图',
          source: 'canon',
          content: 'FORGED_HINT',
          reason: 'context',
          characters: 10,
          included: true,
        },
      ],
    },
  });
  return { hub, task, project, calls, response, root };
}
it('第一遍不收到写作意图、在独立目录运行，第二遍收到已保存的初读证据', async () => {
  const { hub, task, project, calls } = await setup();
  await hub.waitForTask(task.id);
  expect(calls).toHaveLength(2);
  expect(calls[0].pureText).toBe(true);
  expect(calls[0].root).not.toBe(project.activeRoot);
  expect(calls[0].prompt).not.toContain('SECRET_OUTLINE');
  expect(calls[1].root).not.toBe(project.activeRoot);
  expect(calls[1].isolateTools).toBe(true);
  expect(calls[1].prompt).toContain('SECRET_OUTLINE');
  expect(calls[1].prompt).not.toContain('FORGED_HINT');
  expect(calls[1].prompt).toContain('只根据正文阅读');
  expect(calls[0].schemaPath).not.toBe(calls[1].schemaPath);
  const first = JSON.parse(await readFile(calls[0].schemaPath!, 'utf8'));
  const second = JSON.parse(await readFile(calls[1].schemaPath!, 'utf8'));
  expect(first.required).toEqual(['readings']);
  expect(second.properties.coldResolutions.items.properties.decision.enum).toEqual(['retain', 'dismiss']);
  expect((await project.state()).reviews?.[0].coldReading?.readings).toHaveLength(1);
});
it('第二遍证据误带分隔符，只核对旁证，原引和校正记录随同稿两遍结果保存', async () => {
  const { hub, task, project, calls, response } = await setup(false, false, false, false, true);
  const filePath = 'manuscript/第三章.md';
  const quote = '他把信塞进门缝。';
  const fixture = readingFixture([filePath], 'current', quote + '},{');
  response.assessments = fixture.assessments;
  await hub.waitForTask(task.id);
  const report = (await project.state()).reviews?.[0];
  expect(calls).toHaveLength(2);
  expect(report?.status).toBe('clear');
  expect(report?.quoteNormalizations).toHaveLength(6);
  expect(report?.quoteNormalizations?.[0]).toEqual({filePath,quote,originalQuote:quote+'},{',phase:'context'});
  expect(report?.assessments.every(row => row.evidence[0]?.quote === quote)).toBe(true);
  expect((await project.readFile(filePath)).content).toBe('门没开。他把信塞进门缝。');
});
it('第一遍伪造引文时失败，不能继续第二遍或宣称通过', async () => {
  const { hub, task, calls } = await setup(true);
  await hub.waitForTask(task.id);
  expect(calls).toHaveLength(1);
  expect((await hub.record(task.id))?.state).toBe('failed');
});
it('展示引号逐字核对后继续第二遍，原始输出和格式处理记录均保留', async () => {
  const { hub, task, project, calls } = await setup(false, false, true);
  await hub.waitForTask(task.id);
  expect(calls).toHaveLength(2);
  const file = await project.readFile('manuscript/第一章.md');
  const report = (await project.state()).reviews?.[0];
  expect(report?.coldReading?.readings[0].quote).toBe(file.content);
  expect(report?.quoteNormalizations).toEqual([
    { filePath: file.path, originalQuote: `“${file.content}”`, quote: file.content, phase: 'reading' },
  ]);
  const original = JSON.parse(
    await readFile(path.join(path.dirname(calls[0].outputPath), 'cold-reading-original.json'), 'utf8')
  );
  expect(original.readings[0].quote).toBe(`“${file.content}”`);
});
it('展示引号内部没有逐字来源时仍拒绝，不启动第二遍', async () => {
  const { hub, task, calls } = await setup(true, false, true);
  await hub.waitForTask(task.id);
  expect(calls).toHaveLength(1);
  expect((await hub.record(task.id))?.state).toBe('failed');
});
it('取消第一遍后不启动第二遍', async () => {
  const { hub, task, calls } = await setup(false, true);
  await hub.cancel(task.id);
  expect(calls).toHaveLength(1);
  expect((await hub.record(task.id))?.state).toBe('cancelled');
});

it('盲读必须逐段覆盖全章，不能只复述一个方便的对话', () => {
  const content = '邮差进门，发现灯灭了。邻居让他先把门关上。\n\n'.repeat(65);
  const windows = readingWindows(content);
  expect(windows.length).toBeGreaterThan(1);
  const trace = (index: number) => ({
    windowIndex: index,
    quote: windows[index - 1].content.slice(0, 8),
    placeAndPeople: '邮差与邻居在门口',
    immediateGoal: '让门关上并找到灯',
    actionAndResult: '邮差关门后检查灯',
    bridge: '这段承接上一段的停电',
    clarity: 'clear' as 'clear' | 'unclear',
    readerQuestion: '',
  });
  const reading = {
    readings: [
      {
        filePath: 'manuscript/第一章.md',
        quote: content.slice(0, 8),
        understanding:
          '邮差走进屋内，看到灯熄灭。邻居要求先关门，邮差照做后查看灯和门口的情况。这个过程从进入房间到处理停电有明确的行动顺序。'.repeat(
            2
          ),
        sceneTrace: [trace(1)],
        dialogueChecks: [],
        frictions: [],
      },
    ],
  };
  const source = {
    filePath: 'manuscript/第一章.md',
    content,
    id: 'snapshot',
    hash: 'hash',
    editorVersion: 0,
    createdAt: 'now',
  };
  expect(coldReadingGaps(reading, [source])).toContain(
    `manuscript/第一章.md没有覆盖全部${windows.length}个阅读段。`
  );
  reading.readings[0].sceneTrace = windows.map((window) => trace(window.index));
  expect(coldReadingGaps(reading, [source])).toEqual([]);
  reading.readings[0].sceneTrace[1] = {
    ...trace(2),
    clarity: 'unclear',
    readerQuestion: '人为什么忽然到了门外？',
  };
  expect(coldReadingGaps(reading, [source]).some((gap) => gap.includes('读不清，却没有对应'))).toBe(true);
});

it('意见、报告和终态同时记账，中断不能留下孤立的作者待办', async () => {
  const { hub, task, project } = await setup(false, false, false, true);
  await hub.waitForTask(task.id);
  const events = await project.eventStore.view();
  const note = events.find((item) => item.type === 'comment.created')!;
  expect(note?.transaction).toBeTruthy();
  const group = events.filter((item) => item.transaction?.id === note.transaction?.id);
  expect(group.map((item) => item.type)).toEqual(['comment.created', 'review.report', 'agent.task']);
  expect(group.at(-1)?.payload).toMatchObject({ state: 'completed', finalMessage: '第二遍完成' });
  const source = await project.readFile('manuscript/第一章.md');
  const comment = (await project.state()).comments[0];
  await project.eventStore.append('comment.updated', { ...comment, status: 'intentional' } as never, 'author');
  const next = await hub.runObserver({
    adapterId: 'claude',
    mode: 'manual',
    force: true,
    snapshot: {
      ...source,
      filePath: source.path,
      id: 'second',
      editorVersion: 1,
      createdAt: new Date().toISOString(),
    },
  });
  await hub.waitForTask(next.id);
  const state = await project.state();
  expect(state.comments).toHaveLength(1);
  expect(state.comments[0]).toMatchObject({ id: comment.id, version: 'historical', status: 'intentional' });
  expect(state.reviews?.at(-1)?.commentIds).toEqual([comment.id]);
});

it.each(['missed', 'unresolved', 'resolved', 'intentional'])(
  '沿用独立阅读时核对缺口报告本身提出的意见，不能凭新报告没再提而消失 · %s',
  async (answer) => {
    const { project, task, hub, calls, response } = await setup(false, false, false, true);
    await hub.waitForTask(task.id);
    const original = await project.state();
    const previous = original.reviews.find((row) => row.taskId === task.id)!;
    const note = original.comments[0];
    expect(previous.status).toBe('incomplete');
    expect(note.version).toBe('current');
    const file = await project.readFile(note.anchor.filePath);
    if (answer === 'intentional') {
      await project.eventStore.append('comment.updated', { ...note, status: 'intentional' } as never, 'author');
    }
    const fixture = readingFixture([file.path], file.hash, file.content);
    Object.assign(response, {
      comments: [],
      assessments: fixture.assessments,
      chapterReadings: fixture.chapterReadings,
      rechecks: ['resolved', 'unresolved'].includes(answer)
        ? [{ commentId: note.id, filePath: file.path, quote: file.content, result: answer, reason: '核过原句。' }]
        : [],
    });
    calls.length = 0;
    const check = await hub.runObserver({
      adapterId: 'claude', mode: 'manual', force: true, reuseReadingId: previous.id,
      expectedHashes: { [file.path]: file.hash }, referenceHashes: {},
      snapshot: { ...file, filePath: file.path, id: 'again', editorVersion: 0, createdAt: new Date().toISOString() },
    });
    await hub.waitForTask(check.id);
    expect(calls).toHaveLength(1);
    const state = await project.state();
    const report = state.reviews.find((row) => row.taskId === check.id)!;
    const current = state.comments.find((row) => row.id === note.id)!;
    if (answer === 'intentional') {
      expect(report.recheckTargets).toEqual([]);
      expect(current.status).toBe('intentional');
      return;
    }
    expect(calls[0].prompt).toContain('"sameDraft":true');
    expect(report.recheckTargets).toMatchObject([{ commentId: note.id, sameDraft: true }]);
    expect(current.recheckReportId).toBe(report.id);
    expect(report.status).toBe(answer === 'missed' ? 'incomplete' : answer === 'resolved' ? 'clear' : 'findings');
    expect(current.version).toBe(answer === 'missed' ? 'needs-review' : answer === 'resolved' ? 'historical' : 'current');
    if (answer === 'resolved') expect(current.messages.at(-1)?.body).toContain('同稿复核已排除');
  }
);

it('手改后一次选定同章两条，首次盲读隐藏旧建议，第二遍逐条给证据。漏答保留待核实，第三条没有被捎带', async () => {
  const { hub, project, calls, task, response } = await setup();
  await hub.waitForTask(task.id);
  calls.length = 0;
  const file = await project.readFile('manuscript/第一章.md');
  const reading = readingFixture([file.path], file.hash, file.content);
  const stamp = '2026-10-01T02:00:00.000Z';
  const ids = ['need-a', 'need-b', 'unselected'];
  for (const [i, id] of ids.entries()) {
    await project.eventStore.append(
      'comment.created',
      {
        id,
        summary: 'BEFORE_' + i,
        status: 'accepted',
        evidence: '上一次',
        suggestedAction: '原意见' + i,
        createdAt: stamp,
        updatedAt: stamp,
        messages: [{ id: 'choose-' + i, source: 'author', body: '接受建议', createdAt: stamp }],
        anchor: { filePath: file.path, quote: '上次原句' + i, start: 0, end: 4, snapshotHash: 'previous' },
      },
      'observer'
    );
  }
  const rows = (await project.state()).comments.filter((row) => ids.includes(row.id));
  const pins = rows.filter((row) => row.id !== 'unselected').map(pinRecheck);
  expect(pins).toHaveLength(2);
  const request = {
    adapterId: 'claude' as const,
    mode: 'review' as const,
    snapshot: { ...file, filePath: file.path, id: 'edited', editorVersion: 0, createdAt: stamp },
    recheckPins: pins,
  };
  for (const choices of [
    [...pins, pins[0]],
    [pins[0], { ...pins[1], version: 'yesterday' }],
    [pins[0], { ...pins[1], id: 'missing' }],
  ]) {
    await expect(hub.runObserver({ ...request, recheckPins: choices })).rejects.toThrow('重新检查');
  }
  expect(calls).toHaveLength(0);
  Object.assign(response, {
    assessments: reading.assessments,
    chapterReadings: reading.chapterReadings,
    rechecks: [
      {
        filePath: file.path,
        commentId: 'need-a',
        quote: '他把信塞进门缝。',
        result: 'resolved',
        reason: '补了明确的送信动作。',
      },
    ],
  });
  const run = await hub.runObserver(request);
  await hub.waitForTask(run.id);
  expect(calls).toHaveLength(2);
  expect(calls[0].prompt).not.toMatch(/BEFORE_|need-a|need-b|上次原句/);
  expect(calls[1].prompt).toContain('BEFORE_0');
  expect(calls[1].prompt).toContain('BEFORE_1');
  expect(calls[1].prompt).not.toContain('BEFORE_2');
  const state = await project.state();
  const report = state.reviews.find((row) => row.taskId === run.id);
  expect(report?.rechecks).toHaveLength(2);
  expect(report?.status).toBe('incomplete');
  expect(state.comments.find((row) => row.id === 'need-a')).toMatchObject({
    status: 'resolved',
    version: 'historical',
  });
  expect(state.comments.find((row) => row.id === 'need-b')).toMatchObject({
    version: 'needs-review',
    recheckReportId: report!.id,
  });
  expect(state.comments.find((row) => row.id === 'unselected')).toMatchObject({ version: 'needs-review' });
  expect(state.comments.find((row) => row.id === 'unselected')?.recheckReportId).toBeUndefined();
});

it.each(['same', 'otherCopy', 'differentChapter', 'missing', 'partial'])(
  '改前稿核对隔离作品和章，缺失或预算截断不接受模型自行认定的达成 %s',
  async (mode) => {
    const { project, task, hub, calls, response, root } = await setup();
    await hub.waitForTask(task.id);
    calls.length = 0;
    const file = await project.readFile('manuscript/第一章.md');
    const before = 'BASELINE_LOCAL_ONLY' + (mode === 'partial' ? '早期稿'.repeat(16000) : '');
    const recovery = new RecoveryStore(path.join(root, 'runtime'), async () => DEFAULT_SETTINGS);
    const projectId = project.activeManifest.projectId;
    const copy = mode === 'otherCopy' ? hashText('folder-b') : project.localCopyId;
    if (mode !== 'missing')
      await recovery.create(
        projectId,
        mode === 'differentChapter' ? 'manuscript/另一页.md' : file.path,
        before,
        'before-writer',
        false,
        copy
      );
    const runId = 'written',
      stamp = new Date().toISOString();
    await project.eventStore.append(
      'agent.task',
      {
        id: runId,
        role: 'writer',
        state: 'completed',
        adapterId: 'claude',
        objective: '把动作写得更清楚',
        startedAt: stamp,
        workId: project.activeManifest.activeWorkId,
        completionCriteria: [],
        scope: [file.path],
        writePaths: [file.path],
        changedFiles: [file.path],
        startHashes: { [file.path]: hashText(before) },
        deliveryHashes: { [file.path]: file.hash },
      },
      'agent'
    );
    const reading = readingFixture([file.path], file.hash, file.content);
    Object.assign(response, {
      assessments: reading.assessments,
      chapterReadings: reading.chapterReadings,
      taskAlignment: {
        status: 'met',
        finding: '按要求改了。',
        evidence: [{ filePath: file.path, quote: file.content }],
      },
    });
    const run = await hub.runObserver({
      mode: 'manual',
      adapterId: 'claude',
      sourceWriterTaskId: runId,
      force: true,
      snapshot: { ...file, filePath: file.path, id: 'new-snapshot', editorVersion: 0, createdAt: stamp },
    });
    await hub.waitForTask(run.id);
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).not.toContain('BASELINE_LOCAL_ONLY');
    const report = (await project.state()).reviews.find((row) => row.taskId === run.id)!;
    if (mode === 'same') {
      expect(calls[1].prompt).toContain('BASELINE_LOCAL_ONLY');
      expect(report.taskAlignment?.status).toBe('met');
    } else {
      if (mode !== 'partial') expect(calls[1].prompt).not.toContain('BASELINE_LOCAL_ONLY');
      expect(report.taskAlignment?.status).toBe('insufficient');
      expect(report.taskAlignment?.finding).not.toContain('按要求改了。');
      expect(report.status).toBe('incomplete');
      expect(report.gaps.join(' ')).toMatch(/改前|差异/);
    }
  }
);

it.each(['unresolved', 'resolved', 'missed', 'changed'])(
  '加读对照章只在第二遍带同稿的待办，意见变动要重新选择 · %s', async answer => {
    const { project, task, hub, calls, response } = await setup(false, false, false, true, true);
    await hub.waitForTask(task.id);
    const state = await project.state();
    const previous = state.reviews.find(r => r.taskId === task.id)!;
    expect(previous.status, previous.gaps.join(' ')).toBe('findings');
    const note = state.comments[0];
    const old = await project.readFile('manuscript/第一章.md');
    const near = await project.readFile('manuscript/第二章.md');
    const file = await project.readFile(note.anchor.filePath);
    const choice = comparisonQuestions(previous, file.path, file.hash, state.comments);
    expect(choice?.pins).toEqual([pinRecheck(note)]);
    calls.length = 0;
    const input = {
      adapterId:'claude' as const, mode:'manual' as const, reviewScope:'chapter' as const,
      snapshot: { ...file, filePath:file.path, id:'third', createdAt:new Date().toISOString(), editorVersion:0 },
      expectedHashes:{ [file.path]:file.hash },
      referenceHashes:{ [old.path]:old.hash, [near.path]:near.hash },
      earlierReference:old.path, comparisonQuestions:choice,
    };
    if (answer === 'changed') {
      await expect(hub.runObserver({ ...input, comparisonQuestions:{reportId:previous.id,pins:[]} }))
        .rejects.toThrow('重新选择');
      await expect(hub.runObserver({ ...input, earlierReference:undefined })).rejects.toThrow('对照章');
      await project.eventStore.append('comment.updated', { ...note, status:'intentional' } as never,'author');
      await expect(hub.runObserver(input)).rejects.toThrow('重新选择');
      expect(calls).toHaveLength(0);
      return;
    }
    const fixture = readingFixture([file.path],file.hash,file.content);
    fixture.assessments!.find(a => a.dimension==='world')!.evidence.push({filePath:old.path,quote:old.content});
    Object.assign(response,{
      assessments:fixture.assessments, comments:[],
      rechecks: answer==='missed' ? [] : [{commentId:note.id,filePath:file.path,quote:file.content,
        result:answer,reason:'对过前文。'}],
    });
    const reader = await hub.runObserver(input);
    await hub.waitForTask(reader.id);
    const result = await project.state();
    const report = result.reviews.find(r=>r.taskId===reader.id)!;
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).not.toContain(note.id);
    expect(calls[0].prompt).not.toContain(old.content);
    expect(calls[1].prompt).toContain(note.id);
    expect(calls[1].prompt).toContain(old.content);
    expect(calls[1].prompt).toContain('"sameDraft":true');
    expect(report.recheckTargets).toMatchObject([{commentId:note.id,sameDraft:true}]);
    expect(report.status,report.gaps.join(' ')).toBe(answer==='missed' ? 'incomplete' :
      answer==='resolved' ? 'clear' : 'findings');
    const current = result.comments.find(c=>c.id===note.id)!;
    expect(current.version).toBe(answer==='missed' ? 'needs-review' : answer==='resolved' ? 'historical' : 'current');
    if (answer==='resolved') expect(current.messages.at(-1)?.body).toContain('同稿复核已排除');
  }
);

it('作者点名复查原样未改的一章，只在第二遍看到原问题，同稿排除不记成改稿', async () => {
  const {project,task,hub,calls,response}=await setup(false,false,false,true,true);
  await hub.waitForTask(task.id);
  const state=await project.state();
  const note=state.comments.find(c=>c.taskId===task.id)!;
  const file=await project.readFile(note.anchor.filePath);
  calls.length=0;
  Object.assign(response,{comments:[],rechecks:[{commentId:note.id,filePath:file.path,
    quote:file.content,result:'resolved',reason:'从原文可以判断是送信人。'}]});
  const reader=await hub.runObserver({
    mode:'review',adapterId:'claude',reviewScope:'chapter',recheckPins:[pinRecheck(note)],
    snapshot:{...file,filePath:file.path,id:'same',editorVersion:0,createdAt:new Date().toISOString()},
  });
  await hub.waitForTask(reader.id);
  const result=await project.state();
  const report=result.reviews.find(r=>r.taskId===reader.id)!;
  expect(calls).toHaveLength(2);
  expect(calls[0].prompt).not.toContain(note.id);
  expect(calls[1].prompt).toContain(note.id);
  expect(calls[1].prompt).toContain('"sameDraft":true');
  expect(report.recheckTargets).toMatchObject([{commentId:note.id,sameDraft:true}]);
  expect(report.status,report.gaps.join(' ')).toBe('clear');
  const closed=result.comments.find(c=>c.id===note.id)!;
  expect(closed.version).toBe('historical');
  expect(closed.messages.at(-1)?.body).toContain('同稿复核已排除');
});

it('原意见经作者手改，复查可保持原对照，只在第二遍给读者，不能擅自改用新版', async () => {
  const { project, task, hub, calls, response } = await setup(false, false, false, true, true);
  await hub.waitForTask(task.id);
  const old = await project.readFile('manuscript/第一章.md');
  const near = await project.readFile('manuscript/第二章.md');
  const main = await project.readFile('manuscript/第三章.md');
  const sample = readingFixture([main.path],main.hash,main.content);
  sample.assessments!.find(a=>a.dimension==='world')!.evidence.push({filePath:old.path,quote:old.content});
  Object.assign(response,{assessments:sample.assessments});
  const first = await hub.runObserver({
    adapterId:'claude',mode:'manual',reviewScope:'chapter',earlierReference:old.path,
    snapshot:{...main,filePath:main.path,id:'earlier',createdAt:new Date().toISOString(),editorVersion:0},
    expectedHashes:{[main.path]:main.hash}, referenceHashes:{[near.path]:near.hash,[old.path]:old.hash},
  });
  await hub.waitForTask(first.id);
  const report = (await project.state()).reviews.find(row=>row.taskId===first.id)!;
  const note = (await project.state()).comments.find(row=>row.taskId===first.id)!;
  expect(report.commentIds).toContain(note.id);
  await project.eventStore.append('comment.updated',{...note,status:'accepted'} as never,'author');
  const newer = await project.writeFile(main.path, main.content+'他走了。');
  const changed = (await project.state()).comments.find(row=>row.id===note.id)!;
  const input = {
    adapterId:'claude' as const,mode:'review' as const,reviewScope:'chapter' as const, earlierReference:old.path,
    recheckPins:[pinRecheck(changed)],
    snapshot:{...newer,filePath:main.path,id:'fresh',createdAt:new Date().toISOString(),editorVersion:1},
    expectedHashes:{[main.path]:newer.hash}, referenceHashes:{[near.path]:near.hash,[old.path]:old.hash},
  };
  calls.length=0;
  await expect(hub.runObserver({...input,recheckPins:undefined})).rejects.toThrow('对照章');
  const altered=await project.writeFile(old.path,'旧情节已改。');
  await expect(hub.runObserver({...input,referenceHashes:{...input.referenceHashes,[old.path]:altered.hash}}))
    .rejects.toThrow('对照章');
  await project.writeFile(old.path,old.content);
  expect(calls).toHaveLength(0);
  const updated=readingFixture([main.path],newer.hash,newer.content);
  updated.assessments!.find(a=>a.dimension==='world')!.evidence.push({filePath:old.path,quote:old.content});
  Object.assign(response,{ assessments:updated.assessments,chapterReadings:updated.chapterReadings,comments:[],
    rechecks:[{commentId:note.id,filePath:main.path,quote:newer.content,result:'unresolved',reason:'原句还在。'}] });
  const reader=await hub.runObserver(input);
  await hub.waitForTask(reader.id);
  expect(calls).toHaveLength(2);
  expect(calls[0].prompt).not.toContain(old.content);
  expect(calls[0].prompt).not.toContain(note.id);
  expect(calls[1].prompt).toContain(old.content);
  expect(calls[1].prompt).toContain(note.id);
  const result=(await project.state()).reviews.find(r=>r.taskId===reader.id)!;
  expect(result.earlierReference).toBe(old.path);
  expect(result.status,result.gaps.join(' ')).toBe('findings');
});

it('关联审阅不允许另选被作者排除的远章，拒绝后没有发起调用', async () => {
  const { project, task, hub, calls } = await setup();
  await hub.waitForTask(task.id);
  calls.length = 0;
  const earlier = await project.readFile('manuscript/第一章.md');
  await project.writeFile('manuscript/第二章.md', '邻近一章。');
  await project.writeFile('manuscript/第三章.md', '改过的正文。');
  const main = await project.readFile('manuscript/第三章.md');
  const near = await project.readFile('manuscript/第二章.md');
  const stamp = new Date().toISOString();
  const id = 'writer-exclusion';
  await project.eventStore.append('agent.task', {
    id, role: 'writer', workId: project.activeManifest.activeWorkId, state: 'completed',
    adapterId: 'claude', startedAt: stamp, objective: '写到第三章', completionCriteria: [],
    scope: [main.path], writePaths: [main.path], changedFiles: [main.path],
    deliveryHashes: { [main.path]: main.hash },
    materialChoices: [{ kind: 'manuscript', source: earlier.path, included: false }],
  }, 'agent');
  await expect(hub.runObserver({
    mode: 'manual', adapterId: 'claude', reviewScope: 'chapter', earlierReference: earlier.path,
    snapshot: { ...main, filePath: main.path, id, createdAt: stamp, editorVersion: 0 },
    expectedHashes: { [main.path]: main.hash },
    referenceHashes: { [near.path]: near.hash, [earlier.path]: earlier.hash },
    sourceWriterTaskId: id,
  })).rejects.toThrow('已排除');
  expect(calls).toHaveLength(0);
});

it('交稿后的关联审阅沿用作者排除的故事记录、设定与相邻参考，不妨碍单独重新选书审阅', async () => {
  const { project, task, hub, calls } = await setup();
  await hub.waitForTask(task.id);
  calls.length = 0;
  const file = await project.readFile('manuscript/第一章.md');
  const near = 'manuscript/第二章.md';
  await project.writeFile(near, '相邻章 OMIT_NEXT。');
  const adjacent = await project.readFile(near);
  const stamp = new Date().toISOString();
  for (const id of ['OMIT_FACT', 'KEEP_FACT'])
    await project.eventStore.append(
      'fact.upsert',
      {
        id,
        category: 'character',
        status: 'author-confirmed',
        subject: '门缝',
        statement: '门缝边沿 ' + id,
        evidence: [],
        updatedAt: stamp,
      },
      'author'
    );
  const writer = 'writing-task';
  await project.eventStore.append(
    'agent.task',
    {
      id: writer,
      role: 'writer',
      state: 'completed',
      adapterId: 'claude',
      objective: '把动作写清楚',
      startedAt: stamp,
      workId: project.activeManifest.activeWorkId,
      completionCriteria: [],
      scope: [file.path],
      writePaths: [file.path],
      changedFiles: [file.path],
      startHashes: { [file.path]: 'missing' },
      deliveryHashes: { [file.path]: file.hash },
      omittedFactIds: ['OMIT_FACT'],
      materialChoices: [
        { kind: 'canon', source: 'canon/寄信人.md', included: false },
        { kind: 'manuscript', source: near, included: false },
      ],
    },
    'agent'
  );
  const snapshot = { ...file, filePath: file.path, id: 'linked', editorVersion: 0, createdAt: stamp };
  const request = { mode: 'manual' as const, adapterId: 'claude' as const, force: true, snapshot };
  const linked = await hub.runObserver({
    ...request,
    sourceWriterTaskId: writer,
    expectedHashes: { [file.path]: file.hash },
    referenceHashes: { [near]: adjacent.hash },
  });
  await hub.waitForTask(linked.id);
  expect(calls).toHaveLength(2);
  expect(calls[0].prompt).not.toMatch(/KEEP_FACT|OMIT_FACT|SECRET_OUTLINE|OMIT_NEXT/);
  expect(calls[1].prompt).toContain('KEEP_FACT');
  expect(calls[1].prompt).not.toMatch(/OMIT_FACT|SECRET_OUTLINE|OMIT_NEXT/);
  expect(linked.factBasis?.map((row) => row.id)).toEqual(['KEEP_FACT']);
  expect(linked.scope).toEqual([file.path]);
  await expect(
    hub.runObserver({
      ...request,
      sourceWriterTaskId: writer,
      reviewScope: 'sequence',
      reviewPaths: [file.path, near],
      snapshot: { ...adjacent, id: 'seq', filePath: near, editorVersion: 0, createdAt: stamp },
    })
  ).rejects.toThrow('排除的章节');
  expect(calls).toHaveLength(2);
  const independent = await hub.runObserver(request);
  await hub.waitForTask(independent.id);
  expect(calls).toHaveLength(4);
  for (const term of ['KEEP_FACT', 'OMIT_FACT', 'SECRET_OUTLINE', 'OMIT_NEXT'])
    expect(calls[3].prompt).toContain(term);
});
