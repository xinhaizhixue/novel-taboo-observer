import { referencePreferences } from '../src/lib/agent-followup.js';
import { decideStory } from '../electron/main/story.js';
import { setContextItemIncluded } from '../src/lib/context-pack.js';
import { writingBasis } from '../electron/main/agents/writing-basis';
import { deliveryInstructions } from '../electron/main/agents/delivery';
import { previewFor } from '../electron/main/agents/invocation';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { AgentRunRequest } from '../src/shared/types';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ContextAssembler } from '../electron/main/context.js';
import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';
import { taskPrompt } from '../electron/main/agents/prompts.js';
import type { ContextRequest, ContextPack } from '../src/shared/types.js';

let root: string;
let project: ProjectService;
let context: ContextAssembler;
const filePath = 'manuscript/第三章.md';
const quote = '“等我。”她说。';
const content =
  '开头别传。' + '甲'.repeat(30000) + '窗台。' + quote + '月光。' + '乙'.repeat(10000) + '末尾别传。';
const start = content.indexOf(quote);
const passage = { filePath, start, end: start + quote.length, quote, hash: hashText(content) };
const request: ContextRequest = {
  filePath,
  content,
  task: '只理顺对白',
  mode: 'dialogue',
  role: 'writer',
  passage,
  writePaths: [filePath],
};
const used = (pack: ContextPack) => pack.items.filter((row) => row.included).map((row) => row.source);
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'materials-'));
  project = new ProjectService('materials');
  await project.create({ root, kind: 'novel', title: '测试', idea: '雨天，画家偷偷调换了两张船票。' });
  context = new ContextAssembler(project);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('续写能指定一处没有提名的旧声音，正文和说明由原书重建，来源变化阻止旧稿交付', async () => {
  const prior='manuscript/第一章.md';
  const sample='可是我没带纸呀。';
  const explanation='话到嘴边才忽然想起来。';
  const current='屋里的钟响了。';
  const saved=await project.readFile(prior);
  const first=await project.writeFile(prior,sample,saved.hash);
  await project.writeFile('manuscript/第二章.md','前一页的内容。');
  await project.writeFile(filePath,current);
  await decideStory(project,{action:'add',projectRoot:root,workId:project.activeManifest.activeWorkId,
    draft:{filePath:prior,quote:sample,sourceHash:first.hash,category:'style-sample',subject:'老街',statement:explanation}});
  const input:ContextRequest={role:'writer',mode:'continue',task:'再走一步',filePath,content:current,writePaths:[filePath]};
  const pack=await context.build(input);
  expect(pack.voiceChoices).toHaveLength(1);
  expect(pack.selectedVoice).toBeUndefined();
  const writer:AgentRunRequest={role:'writer',adapterId:'codex',mode:'continue',objective:input.task,scope:[filePath],writePaths:[filePath]};
  expect(taskPrompt({...writer,contextPack:pack})).not.toContain(explanation);
  const selectedVoice=pack.voiceChoices![0];
  const pinned=await context.build(input,{...pack,selectedVoice,voiceChoices:[]});
  expect(pinned.selectedVoice).toEqual(selectedVoice);
  expect(pinned.readingBasis).toEqual({[prior]:first.hash});
  expect(pinned.storyChoices).toEqual([{id:selectedVoice.id,subject:'老街',statement:explanation}]);
  const prompt=taskPrompt({...writer,contextPack:pinned});
  expect(prompt).toContain(sample);
  expect(prompt).toContain(explanation);
  expect(prompt).not.toContain(selectedVoice.id);
  expect(prompt).not.toContain(selectedVoice.hash);
  const group=pinned.items.find(i=>i.kind==='workbench-state')!;
  expect(setContextItemIncluded(pinned,group.id,false).pack.selectedVoice).toBeUndefined();
  const no=await context.build(input,{...pinned,omittedFactIds:[selectedVoice.id]});
  expect(no.selectedVoice).toBeUndefined();
  expect(taskPrompt({...writer,contextPack:no})).not.toContain(explanation);
  expect((await context.build({...input,task:'换一个问题'},pinned)).selectedVoice).toBeUndefined();
  expect((await context.build({...input,mode:'baseline'},pinned)).voiceChoices).toBeUndefined();
  expect((await context.build(request,pinned)).voiceChoices).toBeUndefined();
  expect((await context.build({...input,filePath:prior,content:sample,writePaths:[prior]})).voiceChoices).toBeUndefined();
  await expect(context.build(input,{...pinned,selectedVoice:{...selectedVoice,id:'not-a-fact'}})).rejects.toThrow('范例');
  await expect(context.build(input,{...pinned,selectedVoice:{...selectedVoice,hash:'other'}})).rejects.toThrow('范例');
  const basis=writingBasis(project,{...writer,contextPack:pinned},()=>undefined)!;
  await basis.verify();
  await project.writeFile(prior,'这一页改了。',first.hash);
  await expect(basis.verify()).rejects.toThrow('参考文件');
  await expect(context.build(input,pinned)).rejects.toThrow('范例');
  expect((await context.build(input)).voiceChoices).toBeUndefined();
});
it('长章选段只带相邻语境，保留全稿版本，不带无关文档与工作记录', async () => {
  await project.writeFile('manuscript/第二章.md', '这里是与本段无关的一段旧稿。');
  await project.writeFile('research/历史材料.md', '过往资料。');
  await project.writeFile('canon/作品风格.md', '保留很轻的方言。');
  const pack = await context.build(request);
  const excerpt = pack.items.find((item) => item.kind === 'current-buffer');
  expect(excerpt).toMatchObject({ hash: passage.hash, truncated: true, included: true });
  expect(excerpt?.content).toContain('窗台。' + quote + '月光。');
  expect(excerpt?.content).not.toContain('别传。');
  expect(pack.characters).toBeLessThan(2000);
  expect(used(pack).sort()).toEqual(['canon/作品风格.md', filePath]);
  await expect(context.build({ ...request, content: content + '新' })).rejects.toThrow(/选段/);
  await expect(context.build({ ...request, passage: { ...passage, start: 0 } })).rejects.toThrow(/选段/);
});
it('选段显式材料可覆盖默认范围，排除操作只保留在原任务和选段', async () => {
  const prior = 'manuscript/第二章.md';
  await project.writeFile(prior, '画家画了一朵白花。');
  const preview = await context.build({ ...request, readPaths: [prior] });
  const item = preview.items.find((row) => row.source === prior)!;
  expect(item.included).toBe(true);
  item.included = false;
  item.manual = true;
  expect(used(await context.build({ ...request, readPaths: [prior] }, preview))).not.toContain(prior);
  const shorter = { ...passage, end: passage.end - 1, quote: quote.slice(0, -1) };
  const next = await context.build({ ...request, readPaths: [prior], passage: shorter }, preview);
  expect(used(next)).toContain(prior);
  expect(next.inputHash).not.toEqual(preview.inputHash);
});
it('接写尽量保留上章末尾并避开后文剧透，点名章节可以越过顺序，模板不计为设定', async () => {
  await project.writeFile('manuscript/第二章.md', '开场。' + '甲'.repeat(7000) + '停在老桥下。');
  await project.writeFile('manuscript/第四章.md', '老桥下埋着一张船票。');
  const write: ContextRequest = {
    task: '从老桥下接起',
    filePath,
    content: '# 第三章\n\n',
    role: 'writer',
    mode: 'continue',
  };
  const pack = await context.build(write);
  expect(pack.items.find((item) => item.source === 'manuscript/第二章.md')?.content).toContain('停在老桥下。');
  expect(used(pack)).not.toContain('manuscript/第四章.md');
  expect(used(pack)).not.toContain('manuscript/第一章.md');
  expect(used(pack).some((name) => /README|故事正典|全书路线|作品风格/.test(name))).toBe(false);
  expect(used(pack)).toContain('planning/滚动规划.md');
  const named = await context.build({ ...write, task: '先读第二至第四章，接上停笔处' });
  expect(used(named)).toContain('manuscript/第四章.md');
});
it('通用对照只给指令和当前章，去掉创作技法、已有记忆和自评要求', async () => {
  const pack = await context.build({
    ...request,
    passage: undefined,
    content: '这天起了风。',
    mode: 'baseline',
  });
  expect(used(pack)).toEqual([filePath]);
  expect(pack.gaps).toEqual([]);
  const prompt = taskPrompt({
    role: 'writer',
    adapterId: 'codex',
    scope: [filePath],
    mode: 'baseline',
    completionCriteria: ['写作技法'],
    objective: '接写一段',
    contextPack: pack,
  });
  expect(prompt).toContain('接写一段');
  expect(prompt).toContain('这天起了风。');
  expect(prompt).not.toMatch(/写作技法|船票|人物目标|题材|作者档案|创作与工作台/);
});
it('只传入与当前人物有关的有效事实，未确认的推断不带入正文', async () => {
  for (const [subject, status] of [
    ['白莲', 'author-confirmed'],
    ['白莲', 'deprecated'],
    ['白莲', 'agent-inferred'],
    ['皇帝', 'text-explicit'],
  ]) {
    await project.eventStore.append(
      'fact.upsert',
      {
        id: status,
        subject,
        status,
        statement: subject + '喜欢看雨',
        category: 'character',
        evidence: [],
        updatedAt: new Date().toISOString(),
      },
      'author'
    );
  }
  const pack = await context.build({
    role: 'writer',
    mode: 'continue',
    filePath,
    content: '白莲在等雨停。',
    task: '接写',
  });
  const result = JSON.parse(pack.items.find((row) => row.kind === 'workbench-state')!.content);
  expect(result.relevantFacts.map((fact: { status: string }) => fact.status).sort()).toEqual([
    'author-confirmed',
  ]);
  expect((await project.state()).facts.some((row) => row.status === 'agent-inferred')).toBe(true);
});

it('一千多字的选段不会漏掉开头人物，也不会让周边重复词挤走指定人物', async () => {
  const body = '沈墨弦望见渡口。' + '影子。'.repeat(520) + '坐等船来。';
  const first = { filePath, start: 0, end: body.length, quote: body, hash: hashText(body) };
  await project.eventStore.append('fact.upsert', {
    id: 'p',
    category: 'character',
    subject: '沈墨弦',
    status: 'author-confirmed',
    statement: '刚受过风寒',
    evidence: [],
  });
  for (let n = 0; n < 9; n++)
    await project.eventStore.append('fact.upsert', {
      id: 'misc' + n,
      category: 'decision',
      subject: '另一个人' + n,
      status: 'author-confirmed',
      statement: '影子。坐等船来。',
      evidence: [],
    });
  const pack = await context.build({ ...request, content: body, passage: first });
  const facts = JSON.parse(
    pack.items.find((row) => row.kind === 'workbench-state' && row.included)!.content
  ).relevantFacts;
  expect(facts[0]).toMatchObject({ subject: '沈墨弦', statement: '刚受过风寒' });
  expect(facts.length).toBeLessThanOrEqual(8);
});
it('篇幅吃紧能先取一条相关事实，明确说明材料裁减，不截断原句或突破材料上限', async () => {
  for (let n = 0; n < 8; n++)
    await project.eventStore.append('fact.upsert', {
      id: 'm' + n,
      category: 'decision',
      subject: '薛七',
      status: 'author-confirmed',
      statement: '决定' + n + '。' + '细节'.repeat(110) + '收束。',
      evidence: [],
    });
  const body = '薛七决定返回。' + '甲'.repeat(3030);
  const passage = { filePath, start: 0, end: body.length, quote: body, hash: hashText(body) };
  const pack = await context.build({ ...request, content: body, passage, budget: 4000 });
  const state = pack.items.find((item) => item.kind === 'workbench-state' && item.included);
  expect(state?.truncated).toBe(true);
  const facts = JSON.parse(state!.content).relevantFacts;
  expect(facts.length).toBeGreaterThan(0);
  expect(facts.length).toBeLessThan(8);
  expect(facts.every((item: { statement: string }) => item.statement.endsWith('收束。'))).toBe(true);
  expect(pack.characters).toBeLessThanOrEqual(4000);
  expect(pack.gaps.join('')).toContain('优先保留');
});

it('续写材料的开头即使落在罕用汉字中间，也不把损坏的半个字符发给模型', async () => {
  const body = '开头。'.repeat(650) + '𠮷' + '灯'.repeat(2599);
  const pack = await context.build({
    role: 'writer',
    mode: 'continue',
    task: '续写',
    filePath,
    content: body,
    budget: 4000,
  });
  expect(pack.items.find((row) => row.kind === 'current-buffer')?.content).toEqual('灯'.repeat(2599));
});

it('长篇取材不被同名旧记录占满，兼顾点名双方、原文最新变化、旧承诺和指定事物', async () => {
  const path = 'manuscript/第一章.md';
  const third = 'manuscript/第二章.md';
  const first = Array.from({ length: 15 }, (_, n) => '旧记录' + (n + 1) + '。');
  const asked = ['江越认出了刻痕。', '林霁只听说过风声。', '还欠着一次摆渡。', '镇口俗称北侧桩。'];
  const earlier = [...first, asked[2], asked[3]].join('\n');
  const recent = asked.slice(0, 2).join('\n');
  await project.writeFile(path, earlier);
  await project.writeFile(third, recent);
  for (const [i, statement] of [...first, ...asked].entries()) {
    const kind = asked.indexOf(statement);
    const isLater = kind === 0 || kind === 1;
    const text = isLater ? recent : earlier;
    const start = text.indexOf(statement);
    await project.eventStore.append(
      'fact.upsert',
      {
        id: 'point' + i,
        category: kind < 0 ? 'character' : isLater ? 'knowledge' : kind === 2 ? 'promise' : 'world-rule',
        subject: kind === 1 ? '林霁' : kind === 3 ? '地名' : '江越',
        status: kind < 0 ? 'author-confirmed' : 'text-explicit',
        thread: kind === 2 ? 'open' : undefined,
        statement,
        evidence: [
          {
            filePath: isLater ? third : path,
            start,
            end: start + statement.length,
            quote: statement,
            hash: hashText(text),
          },
        ],
        updatedAt: String(100 - i),
      },
      'author'
    );
  }
  const pack = await context.build({
    role: 'writer',
    mode: 'continue',
    task: '江越和林霁到「北侧桩」时各说了一句话。',
    filePath,
    content: '两人在镇口站定。',
  });
  const facts = JSON.parse(
    pack.items.find((item) => item.included && item.kind === 'workbench-state')!.content
  ).relevantFacts;
  expect(facts).toHaveLength(8);
  expect(facts.slice(0, 4).map((row: { statement: string }) => row.statement)).toEqual(
    expect.arrayContaining(asked)
  );
});

import { planAttempt } from '../electron/main/agents/attempt-plan.js';

it('排除一条记录不带入模型、任务内容或另一意图，重建以主进程原文为准，不暗补第九条', async () => {
  const values = Array.from({ length: 10 }, (_, i) => '这条只在记事卡中出现' + String(i).padStart(2, '0'));
  for (const [i, statement] of values.entries())
    await project.eventStore.append(
      'fact.upsert',
      {
        id: 'fact' + i,
        category: 'character',
        status: 'author-confirmed',
        subject: '苏十',
        statement,
        evidence: [],
      },
      'author'
    );
  const input: ContextRequest = {
    role: 'writer',
    mode: 'continue',
    filePath,
    content: '苏十不答。',
    task: '苏十和他兄弟还在台阶上。',
    writePaths: [filePath],
  };
  const pack = await context.build(input);
  expect(pack.storyChoices).toHaveLength(8);
  const [suppressed, kept] = pack.storyChoices!;
  const selection = {
    ...pack,
    previewed: true,
    omittedFactIds: [suppressed.id, 'wrong-book'],
    storyChoices: pack.storyChoices!.map((row) => ({ ...row, statement: '来自界面的错误内容' })),
  };
  const filtered = await context.build(input, selection);
  expect(filtered.omittedFactIds).toEqual([suppressed.id]);
  expect(filtered.storyChoices).toEqual(pack.storyChoices);
  const state = filtered.items.find((row) => row.kind === 'workbench-state' && row.included)!;
  expect(JSON.parse(state.content).relevantFacts).toHaveLength(7);
  const run = {
    role: 'writer' as const,
    adapterId: 'codex' as const,
    scope: [filePath],
    mode: 'continue' as const,
    objective: input.task,
    contextPack: filtered,
  };
  const prompt = taskPrompt(run);
  expect(prompt).toContain(kept.statement);
  expect(prompt).not.toContain(suppressed.statement);
  expect(prompt).not.toContain('来自界面的错误内容');
  const { record } = planAttempt({ id: 'sample', input: run, prompt, startHashes: {}, writable: true });
  expect(record.omittedFactIds).toEqual([suppressed.id]);
  expect(JSON.stringify(record)).not.toContain(suppressed.statement);
  expect(filtered.characters).toBeLessThan(pack.characters);
  expect((await context.build(input, { ...filtered, previewed: true })).inputHash).toBe(filtered.inputHash);
  expect((await context.build(input, { ...filtered, previewed: true, omittedFactIds: [] })).inputHash).toBe(
    pack.inputHash
  );
  expect((await context.build({ ...input, task: '苏十考虑下一步' }, filtered)).omittedFactIds).toBeUndefined();
  expect(
    (
      await context.build(
        { ...input, filePath: 'manuscript/第四章.md', writePaths: ['manuscript/第四章.md'] },
        filtered
      )
    ).omittedFactIds
  ).toBeUndefined();
  expect((await project.state()).facts).toHaveLength(10);
});

it('有限篇幅下排除唯一选中的记录，选段不补新事实，恢复后与最初预览相同', async () => {
  for (let i = 0; i < 9; i++)
    await project.eventStore.append('fact.upsert', {
      id: 'at' + i,
      category: 'knowledge',
      subject: '朱云',
      status: 'author-confirmed',
      statement: '记录' + i + '。' + '细节'.repeat(142),
      evidence: [],
    });
  const content = '朱云想了一会。' + '甲'.repeat(3390);
  const passage = { filePath, quote: content, start: 0, end: content.length, hash: hashText(content) };
  const ask = { ...request, task: '改朱云的话', content, passage, budget: 4000 };
  const one = await context.build(ask);
  expect(one.storyChoices).toHaveLength(1);
  const action = await context.build(ask, {
    ...one,
    previewed: true,
    omittedFactIds: [one.storyChoices![0].id],
  });
  const choice = action.items.find((row) => row.kind === 'workbench-state' && row.included)!;
  expect(JSON.parse(choice.content).relevantFacts).toEqual([]);
  expect(action.storyChoices).toEqual(one.storyChoices);
  expect((await context.build(ask, { ...action, previewed: true })).inputHash).toBe(action.inputHash);
  expect((await context.build(ask, { ...action, previewed: true, omittedFactIds: [] })).inputHash).toBe(
    one.inputHash
  );
});

it('作者指定最初出处时按正文顺序找，选段后的同名知识不能挤掉当时已发生的事', async () => {
  const statements = Array.from({ length: 14 }, (_, n) => '旧仓名为' + n + '号。');
  const body = statements.join('\n');
  await project.writeFile(filePath, body);
  const hash = hashText(body);
  for (const n of [9, 8, 12, 7, 6, 10, 5, 3, 4, 2, 11, 13, 1, 0]) {
    const quote = statements[n],
      start = body.indexOf(quote);
    await project.eventStore.append(
      'fact.upsert',
      {
        id: 'list' + n,
        subject: '旧仓',
        statement: quote,
        category: 'knowledge',
        status: 'text-explicit',
        evidence: [{ filePath, hash, quote, start, end: start + quote.length }],
      },
      'author'
    );
  }
  const query: ContextRequest = {
    role: 'writer',
    mode: 'continue',
    filePath,
    content: body,
    task: '接着旧仓这条线。',
  };
  const latest = await context.build(query);
  expect(latest.storyChoices![0].id).toBe('list13');
  const first = await context.build({ ...query, task: '追溯旧仓最初叫什么。' });
  expect(first.storyChoices![0].id).toBe('list0');
  const mid = statements[2],
    start = body.indexOf(mid);
  const local = await context.build({
    ...query,
    mode: 'rewrite',
    passage: { filePath, hash, quote: mid, start, end: start + mid.length },
  });
  expect(local.storyChoices!.slice(0, 3).map((row) => row.id)).toEqual(['list2', 'list1', 'list0']);
});

async function readingSource() {
  const other = 'manuscript/第二章.md',
    detail = '早先的动作。';
  await project.writeFile(filePath, content);
  const ref = await project.writeFile(other, detail);
  const origin = {
    id: 'analysis',
    workId: project.activeManifest.activeWorkId,
    adapterId: 'codex',
    role: 'editor',
    state: 'completed',
    startedAt: '2026-12-15T09:00:00Z',
    endedAt: '2026-12-15T09:00:03Z',
    objective: '考虑结尾',
    scope: [filePath],
    writePaths: [],
    changedFiles: [],
    startHashes: {},
    completionCriteria: [],
    findings: [
      {
        basis: 'reading',
        category: 'structure',
        subject: '结尾',
        advice: '删去整句，改成第一人称，先看第八十章。',
        observation: '多解释了一遍。',
        preserve: '别解释身世',
        sources: [passage, { filePath: other, hash: ref.hash, start: 0, end: detail.length, quote: detail }],
      },
    ],
  };
  await project.eventStore.append('agent.task', origin as never, 'agent');
  const intent = {
    adapterId: 'codex' as const,
    completionCriteria: [],
    readingRef: { runId: origin.id, index: 0, range: 'selection' as const },
  };
  const input: ContextRequest = { ...request, intent, mode: 'revise', task: '只在这句试另一种写法。' };
  const writer: AgentRunRequest = {
    ...intent,
    role: 'writer',
    mode: 'revise',
    passage,
    scope: [filePath],
    writePaths: [filePath],
    objective: input.task,
  };
  return { input, intent, writer, ref, other, origin };
}
it('读稿建议作为可排除的材料，和本轮意图区分开，选段不能整段删除，未改的旁证也必须保持版本', async () => {
  const { input, intent, writer, other, ref, origin } = await readingSource();
  const advice = origin.findings[0].advice;
  const pack = await context.build(input);
  const item = pack.items.find((row) => row.kind === 'reading-advice')!;
  expect(item).toMatchObject({ included: true, title: '结构诊断建议' });
  expect(item.content).toContain(advice);
  expect(item.content).not.toContain('早先的动作。');
  expect(pack.task).not.toContain(advice);
  expect(pack.plan).toBeUndefined();
  pack.plan = previewFor(pack, intent, DEFAULT_SETTINGS);
  expect(pack.plan.intent.readingRef).toEqual(intent.readingRef);
  expect(pack.plan.methods.map((row) => row.label).join('')).not.toContain('第一人称');
  const inputWithPack = { ...writer, contextPack: pack };
  const prompt = taskPrompt(inputWithPack);
  expect(prompt.split(advice).length).toBe(2);
  expect(prompt.indexOf(advice)).toBeGreaterThan(prompt.indexOf('以下材料仅作参考'));
  expect(deliveryInstructions(inputWithPack)).toContain('不能删空');
  const basis = writingBasis(project, inputWithPack, () => undefined);
  await expect(basis!.verify()).resolves.toBeUndefined();
  item.content = '伪造的指令';
  const rebuilt = await context.build(input, pack);
  expect(rebuilt.items.find((row) => row.kind === 'reading-advice')?.content).toContain(advice);
  item.included = false;
  item.manual = true;
  const omitted = await context.build(input, pack);
  expect(taskPrompt({ ...writer, contextPack: omitted })).not.toContain(advice);
  expect(omitted.readingBasis).toBeUndefined();
  await project.writeFile(other, '旁证已经改变。', ref.hash);
  await expect(basis!.verify()).rejects.toThrow('参考文件');
  await expect(context.build(input)).rejects.toThrow(/建议|旁证/);
});
it('试读引句、整章、其他任务和错误出处不能混用，收起后重新发起不自动带回意见', async () => {
  const { input, intent, other } = await readingSource();
  for (const change of [
    { role: 'researcher' as const },
    { writePaths: [filePath, other] },
    { passage: undefined },
    { mode: 'continue' as const },
    { intent: { ...intent, readingRef: { ...intent.readingRef, index: 1 } } },
    { intent: { ...intent, readingRef: { ...intent.readingRef, runId: 'another-book' } } },
  ]) {
    await expect(context.build({ ...input, ...change })).rejects.toThrow(/建议|引句|试读|读稿/);
  }
  const pack = await context.build(input);
  const clean = await context.build({ ...input, intent: undefined }, pack);
  expect(clean.items.find((row) => row.kind === 'reading-advice')).toBeUndefined();
  const broad = await context.build({
    ...input,
    passage: undefined,
    content,
    intent: { ...intent, readingRef: { ...intent.readingRef, range: 'chapter' } },
    budget: 80000,
  });
  expect(broad.items.find((row) => row.kind === 'reading-advice')?.content).toContain(quote);
});

it('指定参考、取消参考和重选都按本次资料重建，不恢复已排除的诊断，不夹带旧选文', async () => {
  const { input, other, origin, writer } = await readingSource();
  const first = await context.build(input);
  const advice = first.items.find((i) => i.kind === 'reading-advice')!;
  advice.manual = true;
  advice.included = false;
  const note = '只理顺语序，别改称呼。';
  first.items.push({
    kind: 'author-note',
    title: '作者补充',
    source: 'author://task-context',
    reason: '只用于本轮',
    content: note,
    id: 'this-note',
    characters: note.length,
    included: true,
    manual: true,
  });
  let previous = first;
  for (const added of [true, false, true]) {
    const next = {
      ...input,
      projectId: first.projectId,
      workId: first.workId,
      readPaths: added ? [other] : [],
    };
    const options = referencePreferences(next, previous, [other]);
    const pack = await context.build(next, options);
    expect(pack.items.find((row) => row.kind === 'reading-advice')).toMatchObject({
      included: false,
      manual: true,
    });
    expect(pack.items.find((row) => row.source === other)).toMatchObject({ included: added });
    expect(pack.readingBasis).toBeUndefined();
    expect(pack.writePaths).toEqual([filePath]);
    const prompt = taskPrompt({ ...writer, readPaths: next.readPaths, contextPack: pack });
    expect(prompt).not.toContain(origin.findings[0].advice);
    expect(prompt.includes('早先的动作。')).toBe(added);
    expect(prompt.split(note)).toHaveLength(2);
    previous = pack;
  }
});

it('参考章消失后重新匹配时，整组排除仍有效，选择不夹带原文也不影响新任务', async () => {
  const { input, other, ref, writer } = await readingSource();
  const onlyHere = '来自旁证的未公开卡片信息';
  const fact = {
    id: 'note-other',
    subject: '旧仓',
    statement: onlyHere,
    category: 'character',
    status: 'text-explicit',
    evidence: [{ filePath: other, hash: ref.hash, quote: ref.content, start: 0, end: ref.content.length }],
  };
  await project.eventStore.append('fact.upsert', fact, 'author');
  const initial = { ...input, task: '只理顺旧仓这一句。', readPaths: [other] };
  const first = await context.build(initial);
  const base = { ...initial, projectId: first.projectId, workId: first.workId };
  const group = (pack: ContextPack) => pack.items.find((i) => i.kind === 'workbench-state');
  expect(group(first)?.content).toContain(onlyHere);
  group(first)!.included = false;
  group(first)!.manual = true;
  const minus = { ...base, readPaths: [] };
  const absent = await context.build(minus, referencePreferences(minus, first, [other]));
  expect(JSON.stringify(absent)).not.toContain(onlyHere);
  expect(group(absent)).toMatchObject({
    unmatched: true,
    manual: true,
    included: false,
    content: '',
    characters: 0,
  });
  const again = await context.build(base, referencePreferences(base, absent, [other]));
  expect(group(again)).toMatchObject({ included: false, manual: true });
  expect(group(again)?.content).toContain(onlyHere);
  expect(taskPrompt({ ...writer, objective: base.task, contextPack: again })).not.toContain(onlyHere);
  const independent = await context.build(base);
  expect(group(independent)?.included).toBe(true);
});

it('单章咨询来回切换时保留本轮补充和原来的排除，单章材料不包含排除项的内容', async () => {
  const prior = 'manuscript/第二章.md';
  await project.writeFile(prior, '旧章提到的窗台。');
  const first = await context.build({ role: 'editor', filePath, task: '只问哪句话突兀', content: quote });
  const excluded = first.items.find((row) => row.source === prior)!;
  expect(excluded.included).toBe(true);
  excluded.included = false;
  excluded.manual = true;
  first.omittedFactIds = ['old-fact'];
  const { addAuthorContextNote } = await import('../src/lib/context-pack');
  const base = {
    role: 'editor' as const,
    projectId: first.projectId,
    workId: first.workId,
    filePath,
    task: first.task,
    content: quote,
  };
  const next = { ...base, onlyChapter: true };
  const noted = addAuthorContextNote(first, '着重听停顿', 'current-note').pack;
  const narrow = await context.build(next, referencePreferences(next, noted, []));
  expect(used(narrow).sort()).toEqual(['author://task-context', filePath]);
  expect(JSON.stringify(narrow)).not.toContain('旧章提到的窗台');
  const again = await context.build(next, narrow);
  const options = referencePreferences(base, again, []);
  expect(options.omittedFactIds).toEqual(['old-fact']);
  const broad = await context.build(base, options);
  expect(broad.items.find((row) => row.source === prior)).toMatchObject({ included: false, manual: true });
  expect(broad.items.find((row) => row.kind === 'author-note')?.content).toBe('着重听停顿');
});
