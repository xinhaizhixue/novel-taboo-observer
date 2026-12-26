import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectService } from '../electron/main/project.js';
import { ContextAssembler } from '../electron/main/context.js';
import { analyzeCanonImpact } from '../electron/main/canon-impact.js';
import { decideStory } from '../electron/main/story.js';
import { factScope, placement, prepareFactCheck, storyOrder } from '../src/shared/story-range.js';
import { factWithCurrentEvidence, openThread, storyNotes, usableFact } from '../src/shared/story.js';
import type { StoryDraft, StoryDecision } from '../src/shared/types.js';

const file = 'manuscript/work-1/第一章.md';
const text = '# 第一章\n\n那把钥匙在白露手里。';
const basic: StoryDraft = {
  category: 'foreshadowing',
  subject: '白露',
  statement: '答应归还旧钥匙',
  when: '第三日',
};
let base: string, project: ProjectService, scope: { projectRoot: string; workId: string }, hash: string;
beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'story-test-'));
  project = new ProjectService('story');
  const root = path.join(base, 'novel');
  await project.create({ root, title: '故事记录', kind: 'series' });
  await project.writeFile(file, text);
  hash = (await project.readFile(file)).hash;
  scope = { projectRoot: root, workId: 'work-1' };
  await project.eventStore.append(
    'agent.task',
    {
      role: 'writer',
      state: 'completed',
      id: 'writer',
      startedAt: 'test',
      scope: [file],
      changedFiles: [file],
      deliveryHashes: { [file]: hash },
      notes: [{ path: file, quote: '那把钥匙在白露手里。', observation: '写作中留下的推测' }],
    } as never,
    'writer'
  );
});
afterEach(async () => rm(base, { recursive: true, force: true }));
function fromNote(): StoryDraft {
  return { ...basic, filePath: file, quote: '那把钥匙在白露手里。', sourceHash: hash, note: 'writer/0' };
}
async function sendDraft(draft = fromNote()) {
  return decideStory(project, { ...scope, action: 'add', draft });
}
const sent = async () => {
  const pack = await new ContextAssembler(project).build({
    role: 'writer',
    task: '白露需要归还钥匙',
    filePath: file,
    content: (await project.readFile(file)).content,
  });
  const items = pack.items.filter((item) => item.included && item.kind === 'workbench-state');
  return JSON.stringify(items.flatMap((item) => JSON.parse(item.content).relevantFacts));
};
it('候选按当前章节版本展示，搁置可撤回，采纳后带原句进入材料且跨部隔离', async () => {
  expect(storyNotes(await project.state())[0].current).toBe(true);
  expect(await sent()).not.toContain('推测');
  await decideStory(project, { ...scope, action: 'ignore', note: 'writer/0' });
  expect(storyNotes(await project.state())[0].ignored).toBe(true);
  await expect(sendDraft()).rejects.toThrow('处理过');
  await decideStory(project, { ...scope, action: 'reconsider', note: 'writer/0' });
  await sendDraft();
  const state = await project.state();
  expect(storyNotes(state)).toEqual([]);
  expect(openThread(state.facts[0])).toBe(true);
  expect(state.facts[0].status).toBe('author-confirmed');
  expect(state.facts[0].evidence[0]).toMatchObject({ filePath: file, hash, start: text.indexOf('那把') });
  expect(await sent()).toContain('答应归还旧钥匙');
  await project.addWork('第二部');
  expect((await project.state()).facts).toEqual([]);
  await expect(sendDraft()).rejects.toThrow('作品已切换');
  await expect(
    decideStory(project, {
      ...scope,
      workId: project.activeManifest.activeWorkId,
      action: 'add',
      draft: { ...fromNote(), note: undefined },
    })
  ).rejects.toThrow('本书章节');
});
it('拒绝虚构、过期、重复或未保存的证据，已录入的原句消失后也不用于写作', async () => {
  await expect(sendDraft({ ...fromNote(), quote: '这里不曾出现' })).rejects.toThrow();
  await expect(
    decideStory(project, { ...scope, action: 'add', draft: fromNote() }, () => {
      throw Error('未保存');
    })
  ).rejects.toThrow('未保存');
  await sendDraft();
  await project.writeFile(file, '# 第一章\n\n白露没有钥匙。');
  const state = await project.state();
  expect(state.facts[0].needsCheck).toBe(true);
  expect(await sent()).not.toContain('答应归还旧钥匙');
  await expect(sendDraft({ ...fromNote(), note: undefined })).rejects.toThrow('已改动');
  await project.writeFile(file, text + text);
  const duplicate = (await project.readFile(file)).hash;
  await expect(sendDraft({ ...fromNote(), note: undefined, sourceHash: duplicate })).rejects.toThrow('唯一');
});
it('追溯改动只把出处留给自己复核，其他命中仍需保护未保存内容并完整记入变更范围',async()=>{
  await sendDraft();
  const other='manuscript/work-1/第二章.md';
  const replacement='manuscript/work-1/第三章.md';
  const follow='白露在这里出现。';
  await project.writeFile(other, follow, undefined, true);
  await project.writeFile(replacement,'钥匙并不在这里。',undefined,true);
  const version=(await project.readFile(replacement)).hash;
  const item=(await project.state()).facts[0];
  const draft:StoryDraft={...basic,statement:'此地无钥匙',filePath:replacement,quote:'并不在这里',
    sourceHash:version,replaceEvidence:true};
  const inspect=()=>analyzeCanonImpact(project,{...draft,factId:item.id});
  const preview=await inspect();
  expect(preview.affectedChapters[0]).toMatchObject({basis:'direct',filePath:file,excerpt:fromNote().quote});
  expect(preview.affectedChapters.map(c=>c.filePath)).toContain(other);
  const change:StoryDecision={...scope,action:'edit',draft,id:item.id,updatedAt:item.updatedAt,impactKey:preview.impactKey!,
    retcon:true,createTask:true,sourceTaskOnly:true};
  await project.writeFile(other,follow+'她来了。');
  await expect(decideStory(project,change)).rejects.toThrow('重新检查');
  change.impactKey=(await inspect()).impactKey!;
  await expect(decideStory(project,change,(name:string)=>{if(name===other)throw Error('未保存');})).rejects.toThrow('未保存');
  await decideStory(project,change);
  const state=await project.state();
  expect(state.facts[0].change!.sourcePaths).toEqual(expect.arrayContaining([file,other,replacement]));
  const task=state.tasks.find(t=>t.kind==='revision')!;
  expect(task.links.slice().sort()).toEqual([file,replacement].sort());
  expect(task).toMatchObject({readPaths:[],writePaths:[],assignee:'author'});
});
it('追溯变动必须重新核对预览，事实和回看任务一道生效，任务没有默认写权限', async () => {
  await sendDraft();
  const item = (await project.state()).facts[0];
  const draft: StoryDraft = { ...basic, statement: '白露已经归还钥匙', thread: 'resolved' };
  const preview = () => analyzeCanonImpact(project, { ...draft, factId: item.id });
  const change: StoryDecision = {
    ...scope,
    action: 'edit',
    draft,
    id: item.id,
    updatedAt: item.updatedAt,
    createTask: true,
    retcon: true,
    impactKey: (await preview()).impactKey!,
  };
  await project.writeFile(file, text + '\n明天再说。');
  await expect(decideStory(project, change)).rejects.toThrow('重新检查');
  change.impactKey = (await preview()).impactKey!;
  await decideStory(project, change);
  const state = await project.state();
  expect(state.facts[0]).toMatchObject({
    evidence: [],
    status: 'author-confirmed',
    thread: 'resolved',
    change: { previous: basic.statement },
  });
  expect(openThread(state.facts[0])).toBe(false);
  expect(state.tasks.find((t) => t.kind === 'revision')).toMatchObject({
    links: expect.arrayContaining([file]),
    writePaths: [],
  });
  await expect(decideStory(project, change)).rejects.toThrow('已经更新');
});
it('单纯确认无需伪造引文，旧稿线索仍可追踪而不能直接采纳', async () => {
  await project.writeFile(file, text + '\n新的段落。');
  expect(storyNotes(await project.state())[0].current).toBe(false);
  await expect(sendDraft()).rejects.toThrow('过期');
  await sendDraft(basic);
  expect((await project.state()).facts[0]).toMatchObject({ status: 'author-confirmed', evidence: [] });
  await expect(sendDraft(basic)).rejects.toThrow('相同');
});

async function transition(
  action: 'edit' | 'deprecate' | 'restore',
  patch: Partial<StoryDraft> = {},
  ensureSaved?: (path: string) => void
) {
  const item = (await project.state()).facts[0];
  const draft = {
    category: item.category,
    statement: item.statement,
    subject: item.subject,
    thread: item.thread,
    when: item.when,
    knownBy: item.knownBy,
    unknownTo: item.unknownTo,
    ...patch,
  };
  const { impactKey } = await analyzeCanonImpact(project, { factId: item.id, ...draft });
  await decideStory(
    project,
    { ...scope, action, draft, id: item.id, impactKey: impactKey!, updatedAt: item.updatedAt },
    ensureSaved
  );
  return (await project.state()).facts[0];
}

it('只能删除当前已停用版本，原线索不再冒出。重开后可找回但须另行恢复使用', async () => {
  await sendDraft();
  const item=(await project.state()).facts[0];
  const drop=(updatedAt:string)=>decideStory(project,{...scope,action:'remove',id:item.id,updatedAt});
  await expect(drop(item.updatedAt)).rejects.toThrow('停用');
  const paused=await transition('deprecate');
  await expect(drop('old')).rejects.toThrow('版本');
  await drop(paused.updatedAt);
  const state=await project.state();
  expect(state.facts).toEqual([]);
  expect(storyNotes(state)).toEqual([]);
  expect(state.removedFacts).toHaveLength(1);
  expect(JSON.stringify(state.removedFacts)).not.toContain(item.statement);
  expect(await sent()).not.toContain(item.statement);
  await expect(drop(paused.updatedAt)).rejects.toThrow();
  const deletion=state.removedFacts![0].deletion;
  const back=(key:string)=>decideStory(project,{...scope,action:'recover',id:item.id,deletion:key});
  await expect(back('other')).rejects.toThrow('变化');
  const fresh=new ProjectService('new-reader');
  await fresh.open(scope.projectRoot);
  expect((await fresh.state()).removedFacts).toEqual(state.removedFacts);
  await back(deletion);
  await expect(back(deletion)).rejects.toThrow();
  const recovered=(await project.state()).facts[0];
  expect(recovered).toMatchObject({status:'deprecated',id:item.id,evidence:item.evidence});
  expect(await sent()).not.toContain(item.statement);
  await transition('restore');
  expect(await sent()).toContain(item.statement);
  const again=await transition('deprecate');
  await drop(again.updatedAt);
  await expect(back(deletion)).rejects.toThrow();
  await project.addWork('另一本');
  expect((await project.state()).removedFacts).toBeUndefined();
  await expect(back(deletion)).rejects.toThrow('切换');
});
it('存疑记录在停用和恢复后仍然存疑，只有明确确认才加入材料，不能偷偷推进进度', async () => {
  await sendDraft({ ...fromNote(), uncertain: true });
  const original = (await project.state()).facts[0];
  expect(original).toMatchObject({ status: 'unverified', thread: 'open', when: '第三日' });
  expect(openThread(original)).toBe(false);
  expect(await sent()).not.toContain('答应归还');
  const archived = await transition('deprecate', { when: '第四日', thread: 'resolved' });
  expect(archived).toMatchObject({
    status: 'deprecated',
    thread: 'open',
    when: '第三日',
    change: { restoreStatus: 'unverified' },
  });
  await expect(transition('edit', { uncertain: false })).rejects.toThrow('状态');
  const back = await transition('restore', { uncertain: false, thread: 'dropped' });
  expect(back).toMatchObject({ status: 'unverified', thread: 'open' });
  expect(await sent()).not.toContain('答应归还');
  expect(usableFact(await transition('edit'))).toBe(false);
  expect(usableFact(await transition('edit', { uncertain: false }))).toBe(true);
  expect(await sent()).toContain('答应归还');
  await transition('deprecate');
  expect((await transition('restore')).status).toBe('author-confirmed');
});

it('原句搬家会跟随位置，出现歧义就退出写作材料，允许核对后指定当前稿里的新出处', async () => {
  const quote = '那把钥匙在白露手里。';
  await sendDraft({ ...fromNote(), statement: quote, note: undefined, sourceStart: text.indexOf(quote) });
  expect((await project.state()).facts[0].status).toBe('text-explicit');
  const moved = text.replace('那把', '“别问。”\n那把');
  await project.writeFile(file, moved);
  const current = (await project.state()).facts[0];
  expect(current.needsCheck).toBeFalsy();
  expect(current.evidence[0]).toMatchObject({
    hash: (await project.readFile(file)).hash,
    start: moved.indexOf(quote),
  });
  const repeated = moved + '\n' + quote;
  await project.writeFile(file, repeated);
  expect((await project.state()).facts[0].needsCheck).toBe(true);
  expect(await sent()).not.toContain(quote);
  const change = { replaceEvidence: true, filePath: file, sourceHash: hash, quote, uncertain: false };
  await expect(transition('edit', change)).rejects.toThrow('已改动');
  change.sourceHash = (await project.readFile(file)).hash;
  await expect(transition('edit', change)).rejects.toThrow('唯一');
  await expect(transition('edit', { ...change, sourceStart: 0 })).rejects.toThrow('唯一');
  const sourceStart = repeated.lastIndexOf(quote);
  await expect(
    transition('edit', { ...change, sourceStart }, () => {
      throw Error('未保存');
    })
  ).rejects.toThrow('未保存');
  const updated = await transition('edit', { ...change, sourceStart });
  expect(updated.needsCheck).toBeFalsy();
  expect(updated.evidence).toEqual([
    {
      filePath: file,
      quote,
      hash: change.sourceHash,
      start: sourceStart,
      end: sourceStart + quote.length,
      paragraphHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  ]);
  expect(await sent()).toContain(quote);
});

it('选段原句精确到保存版本和位置，旧版无法定位的记录和未知状态宁可待核对', async () => {
  const repeated = text + text;
  await project.writeFile(file, repeated);
  const draft = { ...fromNote(), sourceHash: (await project.readFile(file)).hash, note: undefined };
  const sourceStart = repeated.lastIndexOf(draft.quote!);
  await expect(sendDraft({ ...draft, sourceStart: sourceStart - 0.5 })).rejects.toThrow('唯一');
  await sendDraft({ ...draft, sourceStart });
  const fact = (await project.state()).facts[0];
  expect(fact.evidence[0].start).toBe(sourceStart);
  expect(usableFact({ ...fact, status: 'future-status' } as never)).toBe(false);
  await project.eventStore.append(
    'fact.upsert',
    { ...fact, change: undefined, status: 'deprecated' } as never,
    'author'
  );
  expect((await transition('restore')).status).toBe('unverified');
});

it('按最迟依据区分前文、后文和无出处，带着疑点核对只准备任务，来源去重', async () => {
  const later = 'manuscript/work-1/第二卷/第一章.md';
  const earlier = 'manuscript/work-1/第一卷/第九章.md';
  const { positions } = storyOrder([later, earlier].map((path) => ({ path, category: 'manuscript' } as never)));
  const evidence = [
    { filePath: earlier, quote: '甲', start: 12, end: 13 },
    { filePath: later, quote: '乙' },
  ];
  expect(placement(evidence, positions, earlier)).toBe('later');
  expect(placement(evidence, positions, later)).toBe('through');
  expect(placement([], positions, later)).toBe('unplaced');
  expect(
    placement(evidence.slice(0, 1), positions, earlier, {
      filePath: earlier,
      start: 1,
      end: 10,
      hash: 'x',
      quote: '段落',
    })
  ).toBe('later');
  const item = { ...basic, evidence, status: 'unverified', id: 'proof', updatedAt: 'a' } as const;
  expect(factScope(item, positions, earlier)).toContain('后文');
  const prepared = prepareFactCheck(
    { ...item, evidence: [...evidence, evidence[0]] },
    later,
    [later, earlier].map((path) => ({ path, category: 'manuscript' } as never))
  );
  expect(prepared.readPaths).toEqual([earlier]);
  expect(prepared.objective).toContain('尚未核实');
});

it('改写时同章选段之后才出现的事实附加时点限制，未经核对的说法不混在其中', async () => {
  const source = text.replace('那把', '白露摊开手掌。\n那把');
  await project.writeFile(file, source);
  const sourceHash = (await project.readFile(file)).hash;
  await sendDraft({ ...fromNote(), note: undefined, sourceHash });
  await sendDraft({ ...basic, subject: '白露', statement: '白露有隐秘债务', uncertain: true });
  const start = source.indexOf('白露');
  const pack = await new ContextAssembler(project).build({
    role: 'writer',
    mode: 'rewrite',
    task: '白露摊开手掌',
    filePath: file,
    content: source,
    passage: {
      filePath: file,
      start,
      end: start + 6,
      hash: sourceHash,
      quote: source.slice(start, start + 6),
    },
  });
  const structured = pack.items.find((row) => row.kind === 'workbench-state')!.content;
  expect(structured).toContain('后文参考');
  expect(structured).not.toContain('隐秘债务');
});

import { priorRecords } from '../src/shared/prior-text.js';
import { stageRecap } from '../src/shared/stage-recap.js';
import type { StoryMoment, StoryTurn } from '../src/shared/types.js';
import { storyAt, readingEvidence, firstAppearance } from '../src/shared/story-range.js';
import { factBasis } from '../electron/main/fact-basis.js';
const last = 'manuscript/work-1/第三章.md';
async function payoffChoice(filePath: string, quote: string) {
  const { id, updatedAt } = (await project.state()).facts[0];
  const source = await project.readFile(filePath);
  const start = source.content.lastIndexOf(quote);
  return {
    ...scope,
    action: 'payoff' as const,
    id,
    updatedAt,
    passage: { filePath, quote, start, end: start + quote.length, hash: source.hash },
  };
}
const answer = '她把钥匙归还门房。';

const middle = 'manuscript/work-1/第二章.md';
const denial = '她把钥匙拢进袖子里。';
async function develop(path: string, quote: string, kind: StoryTurn, now: Omit<StoryMoment, 'thread'>) {
  await decideStory(project, { ...await payoffChoice(path, quote), action: 'develop', kind, now });
  return (await project.state()).facts[0];
}

it('答应、反悔、另约、兑现，早章保留当时知情人，写回内容和按章回看均不偷用后来解释', async () => {
  await sendDraft({ ...fromNote(), knownBy: '白露', unknownTo: '门房' });
  await project.writeFile(middle, '# 第二章\n\n' + denial + '\n\n只借到下月。');
  await project.writeFile(last, '# 第三章\n\n' + answer);
  const prior = await develop(middle, denial, 'reversed', { statement: '白露决定不还', when: '第四日' });
  expect(prior.thread).toBe('dropped');
  expect(prior.knownBy).toBeUndefined();
  const again = await develop(middle, '只借到下月。', 'renewed', {
    statement: '双方改约下月归还', knownBy: '门房、白露', when: '夜里',
  });
  expect(again.thread).toBe('open');
  const paid = await develop(last, answer, 'fulfilled', { statement: '已经还清', knownBy: '门房、访客乙' });
  expect(paid.thread).toBe('resolved');
  const state = await project.state();
  const { positions, chapters } = storyOrder(state.files);
  const initial = storyAt(paid, positions, file);
  expect(initial).toMatchObject({ statement: basic.statement, knownBy: '白露', unknownTo: '门房', thread: 'open' });
  expect(initial.evidence).toHaveLength(1);
  const at = storyAt(paid, positions, middle, (await payoffChoice(middle, denial)).passage);
  expect(at).toMatchObject({ statement: '白露决定不还', thread: 'dropped', when: '第四日' });
  expect(at.knownBy).toBeUndefined();
  expect(storyAt(paid, positions, middle)).toMatchObject({ statement: again.statement, knownBy: again.knownBy });
  expect(readingEvidence(paid).map(source=>source.quote)).toEqual([fromNote().quote, answer]);
  expect(JSON.stringify(readingEvidence(paid))).not.toContain('before');
  expect(factScope(paid, positions, last)).toContain('兑现');
  const notes=await sent();
  expect(notes).toContain('答应归还');
  expect(notes).not.toMatch(/已经还清|双方改约|不还|undefined|访客乙/);
  const pages = await Promise.all(chapters.map(async page => ({
    ...page, text: (await project.readFile(page.path)).content, title: page.path,
    characters: page.bodyCharacters || 0, warnings: [], hash: page.hash!,
  })));
  const recap = stageRecap(state, pages, new Map());
  expect(recap.map(r=>r.facts[0].fact.statement)).toEqual([basic.statement,again.statement,paid.statement]);
  expect(recap[1].facts[0].quote).toBe('只借到下月。');
  await project.addWork('另一本');
  expect((await project.state()).facts).toEqual([]);
});

it('已有兑现原句的旧记录后来失效，重写过去时保留兑现时点，拒绝未保存和过期出处', async () => {
  await sendDraft();
  await project.writeFile(middle, '# 第二章\n\n' + answer);
  await decideStory(project, await payoffChoice(middle, answer));
  await project.writeFile(last, '# 第三章\n\n锁换过了。');
  const request = { ...await payoffChoice(last,'锁换过了。'), action: 'develop' as const, kind: 'expired' as const,
    now: { statement: '交还的那把已经失效' } };
  await expect(decideStory(project,request,path=>{if (path===file) throw Error('未保存');})).rejects.toThrow('未保存');
  await expect(decideStory(project,{...request,passage:{...request.passage, hash:'旧版'}})).rejects.toThrow('章节已改动');
  await decideStory(project, request);
  await expect(decideStory(project, request)).rejects.toThrow('资料已经更新');
  const state=await project.state(), fact=state.facts[0];
  expect(fact.thread).toBe('dropped');
  const {positions}=storyOrder(state.files);
  expect(storyAt(fact,positions,middle).thread).toBe('resolved');
  expect(storyAt(fact,positions,file).thread).toBe('open');
  await expect(develop(file,fromNote().quote!,'reversed',{statement:'更早'})).rejects.toThrow('之后');
  await project.writeFile(middle,'# 第二章\n\n她没进门。');
  expect((await project.state()).facts[0].needsCheck).toBe(true);
  expect(await sent()).not.toContain(basic.statement);
  await expect(transition('edit',{uncertain:false})).rejects.toThrow('重新指定出处');
});

async function reaffirmRequest() {
  const fact = (await project.state()).facts[0];
  return { ...scope, action:'reaffirm' as const, id:fact.id, updatedAt:fact.updatedAt,
    sources:await Promise.all(fact.evidence.map(async e => ({filePath:e.filePath, quote:e.quote,
      originalHash:e.hash!, hash:(await project.readFile(e.filePath)).hash}))) };
}

it('重核现稿时保留各次反悔与兑现的当时知情人，拒绝漏项、过期或伪造引文', async () => {
  await sendDraft({ ...fromNote(), knownBy:'白露' });
  await project.writeFile(middle, '# 第二章\n\n' + denial + '\n\n只借到下月。');
  await project.writeFile(last, '# 第三章\n\n' + answer);
  await develop(middle, denial, 'reversed', { statement:'反悔', knownBy:'白露' });
  await develop(middle, '只借到下月。', 'renewed', { statement:'改了约定', knownBy:'白露、门房' });
  const paid = await develop(last, answer, 'fulfilled', { statement:'已经还清', knownBy:'访客' });
  const newPage = '# 第二章\n\n一段新话。\n\n'+denial+'\n\n只借到下月。';
  await project.writeFile(middle, newPage);
  const req = await reaffirmRequest();
  expect((await project.state()).facts[0].needsCheck).toBe(true);
  await expect(decideStory(project,{...req,sources:req.sources.slice(1)})).rejects.toThrow('重新核对');
  await expect(decideStory(project,{...req,sources:req.sources.toReversed()})).rejects.toThrow('逐一');
  for (const patch of [{quote:'新话'}, {originalHash:'old'}, {filePath:file}, {hash:'wrong'}]) {
    const changed = req.sources.map((s,i)=>i===2?{...s,...patch}:s);
    await expect(decideStory(project,{ ...req, sources:changed })).rejects.toThrow();
  }
  await expect(decideStory(project,req,p=>{if(p===middle) throw Error('未保存');})).rejects.toThrow('未保存');
  await project.writeFile(middle, newPage + '\n\n' + denial);
  await expect(decideStory(project,req)).rejects.toThrow('已改动');
  await expect(decideStory(project,await reaffirmRequest())).rejects.toThrow('唯一');
  await project.writeFile(middle, '# 第二章\n\n只借到下月。\n\n'+denial);
  await expect(decideStory(project,await reaffirmRequest())).rejects.toThrow('先后');
  await project.writeFile(middle, newPage);
  await decideStory(project,req);
  await expect(decideStory(project,req)).rejects.toThrow('记录已经变化');
  const state = await project.state(), fact = state.facts[0];
  expect(fact.needsCheck).toBeFalsy();
  expect(fact.evidence.map(e=>e.turn)).toEqual(paid.evidence.map(e=>e.turn));
  expect(fact.evidence[1].start).toBe(newPage.indexOf(denial));
  expect(fact.evidence[2].hash).toBe(req.sources[2].hash);
  const {positions} = storyOrder(state.files);
  expect(storyAt(fact,positions,file)).toMatchObject({knownBy:'白露',thread:'open'});
  expect(storyAt(fact,positions,middle)).toMatchObject({knownBy:'白露、门房',thread:'open'});
  expect(storyAt(fact,positions,last)).toMatchObject({knownBy:'访客',thread:'resolved'});
});

it('不能借更新出处确认猜测、唤回停用记录或跨部替换', async () => {
  await sendDraft({ ...fromNote(), knownBy:'白露', uncertain:true });
  await project.writeFile(file,text+'\n改动');
  await expect(decideStory(project,await reaffirmRequest())).rejects.toThrow('重新核对');
  await transition('deprecate');
  const req = await reaffirmRequest();
  await expect(decideStory(project,req)).rejects.toThrow('重新核对');
  await expect(decideStory(project,{...req,workId:'alien'})).rejects.toThrow('切换');
});

it('人物关系变化不自动继承知情人，修正当下说明和暂停不会破坏以前的依据', async () => {
  await sendDraft({...fromNote(),category:'relationship',statement:'互相猜忌',knownBy:'甲'});
  await project.writeFile(last,'# 第三章\n\n'+answer);
  await expect(develop(last,answer,'changed',{statement:'互相照料',knownBy:'乙',unknownTo:'乙'})).rejects.toThrow('同一时点');
  const latest = await develop(last,answer,'reframed',{statement:'互相照料',unknownTo:'乙'});
  expect(latest.knownBy).toBeUndefined();
  const fixed = await transition('edit',{statement:'互相照顾，不说破'});
  expect(fixed.evidence).toEqual(latest.evidence);
  expect(fixed.thread).toBeUndefined();
  await transition('deprecate');
  expect(await sent()).not.toContain('互相猜忌');
  await transition('restore');
  expect(await sent()).toContain('互相猜忌');
  await project.writeFile(last,'# 第三章\n\n这一切只是假装。\n\n'+answer);
  expect((await project.state()).facts[0].needsCheck).toBe(true);
});

it('将兑现原句关联到先前的承诺，回写早章只取埋线处，撤回跟进保留原出处', async () => {
  await sendDraft();
  await project.writeFile(last, '# 第三章\n\n' + answer);
  const choice = await payoffChoice(last, answer);
  await decideStory(project, choice);
  const state = await project.state(),
    fact = state.facts[0];
  expect(fact.thread).toBe('resolved');
  expect(fact.evidence.map((row) => row.filePath)).toEqual([file, last]);
  expect(fact.evidence.at(-1)).toMatchObject({ ...choice.passage, purpose: 'payoff' });
  const earlier = await sent();
  expect(earlier).toContain('答应归还旧钥匙');
  expect(earlier).toContain('"open"');
  expect(earlier).not.toMatch(/第三章|归还门房|resolved/);
  const pack = await new ContextAssembler(project).build({
    role: 'writer',
    filePath: last,
    content: answer,
    task: '白露需要归还钥匙',
  });
  const material = pack.items.find((row) => row.kind === 'workbench-state' && row.included)!.content;
  expect(material).toContain(answer);
  expect(material).toContain('resolved');
  await expect(decideStory(project, choice)).rejects.toThrow();
  const reopened = await transition('edit', { thread: 'open' });
  expect(reopened.evidence).toEqual(fact.evidence.slice(0, 1));
  expect(openThread(reopened)).toBe(true);
  expect((await project.readFile(last)).content).toContain(answer);
});

it('选中处早于埋线、原句不实、脏稿、错部和原文已变都不能确认兑现', async () => {
  await sendDraft();
  await project.writeFile(last, '# 第三章\n\n' + answer);
  const choice = await payoffChoice(last, answer);
  await expect(decideStory(project, await payoffChoice(file, '白露'))).rejects.toThrow('埋下');
  await expect(
    decideStory(project, { ...choice, passage: { ...choice.passage, quote: answer.replace('她', '他') } })
  ).rejects.toThrow('原句');
  await expect(
    decideStory(project, { ...choice, passage: { ...choice.passage, end: 99999 } })
  ).rejects.toThrow();
  await expect(decideStory(project, { ...choice, workId: 'work-2' })).rejects.toThrow('作品已切换');
  for (const dirty of [file, last])
    await expect(
      decideStory(project, choice, (path) => {
        if (path === dirty) throw new Error('未保存');
      })
    ).rejects.toThrow('未保存');
  await project.writeFile(last, '# 第三章\n\n' + answer + '\n');
  await expect(decideStory(project, choice)).rejects.toThrow('改动');
  const item = (await project.state()).facts[0];
  expect(openThread(item)).toBe(true);
  expect(item.evidence).toHaveLength(1);
});

it('同章只按明确选择的位置记兑现，改稿后无法唯一重定位时不猜，查前文不读选区以后', async () => {
  await sendDraft();
  const same = text + '\n\n' + answer + '\n白露\n' + answer;
  await project.writeFile(file, same);
  const choice = await payoffChoice(file, answer);
  await decideStory(project, choice);
  const state = await project.state();
  const fact = state.facts[0];
  const start = same.lastIndexOf('白露');
  const passage = { ...choice.passage, quote: '白露', start, end: start + 2 };
  const earlier = priorRecords(state, passage, '白露');
  expect(earlier.map((row) => row.fact.thread)).toEqual(['open']);
  expect(earlier[0].source.quote).toBe(fromNote().quote);
  const selected = await new ContextAssembler(project).build({
    role: 'writer',
    mode: 'polish',
    filePath: file,
    content: same,
    task: '白露',
    passage,
  });
  expect(selected.items.find((item) => item.kind === 'workbench-state')!.content).not.toContain('resolved');
  expect(fact.evidence[1].start).toBe(same.lastIndexOf(answer));
  await project.writeFile(file, same + '\n');
  const stale = (await project.state()).facts[0];
  expect(stale.needsCheck).toBe(true);
  expect(await sent()).not.toContain('答应归还旧钥匙');
});

it('多条引用须到最后一条才成立，明确标为兑现的末条可单独隐藏，审阅钉住两端', async () => {
  await sendDraft();
  const positions = new Map([
    [file, 0],
    ['middle', 1],
    [last, 2],
  ]);
  const base = (await project.state()).facts[0];
  const extra = { filePath: 'middle', quote: '钥匙一度转手', start: 10, end: 17 };
  const payoff = {
    filePath: last,
    quote: answer,
    start: 2,
    end: 2 + answer.length,
    purpose: 'payoff' as const,
  };
  const linked = { ...base, thread: 'resolved' as const, evidence: [extra, ...base.evidence, payoff] };
  const asOf = storyAt(linked, positions, file);
  expect(asOf.thread).toBe('open');
  expect(asOf.evidence).toHaveLength(2);
  expect(placement(asOf.evidence, positions, file)).toBe('later');
  expect(firstAppearance(linked, positions).filePath).toBe(file);
  expect(readingEvidence(linked)).toEqual([extra, payoff]);
  const changed = { ...linked, evidence: [extra, ...base.evidence, { ...payoff, quote: '退回' }] };
  expect(factBasis(linked, positions, last)).not.toBe(factBasis(changed, positions, last));
  expect(factScope({ ...base, thread: 'resolved' }, positions, file)).toContain('未指定兑现原句');
});

it('只删掉兑现原句可以解除跟进并保留原伏笔，不能把旧状态直接当成当前事实', async () => {
  await sendDraft();
  await project.writeFile(last, '# 第三章\n\n' + answer);
  await decideStory(project, await payoffChoice(last, answer));
  await project.writeFile(last, '# 第三章\n\n门房锁着。');
  const stale = (await project.state()).facts[0];
  expect(stale.needsCheck).toBe(true);
  expect(await sent()).not.toContain('答应归还旧钥匙');
  const initial = await transition('edit', { thread: 'open', uncertain: false });
  expect(initial.evidence).toHaveLength(1);
  expect(initial.evidence[0].quote).toBe(fromNote().quote);
  expect(openThread(initial)).toBe(true);
  expect(await sent()).toContain('答应归还旧钥匙');
});
it('重排章节或移动段落后若兑现处出现在埋线之前，资料转为待核对', async () => {
  await sendDraft();
  await project.writeFile(file, text + '\n' + answer);
  await decideStory(project, await payoffChoice(file, answer));
  await project.writeFile(file, answer + '\n' + text);
  const moved = (await project.state()).facts[0];
  expect(moved.needsCheck).toBe(true);
  expect(usableFact(moved)).toBe(false);
  expect(await sent()).not.toContain('答应归还旧钥匙');
});

it('重复打开资料只复用不可变历史，外部更稿和还原都要按当前正文确认原句', async () => {
  await sendDraft();
  const first = await project.state();
  const item = first.facts.pop()!;
  first.agentTasks.splice(0);
  const again = await project.state();
  expect(again.agentTasks).toHaveLength(1);
  expect(again.facts[0]).toBe(item);
  expect(Object.isFrozen(item)).toBe(true);
  expect(Object.isFrozen(item.evidence[0])).toBe(true);
  const target = path.join(scope.projectRoot, file);
  await writeFile(target, '外部编辑\n' + text);
  const moved = (await project.state()).facts[0];
  expect(moved.evidence[0].start).toBe(text.indexOf('那把') + '外部编辑\n'.length);
  expect(moved.evidence[0].hash).not.toBe(hash);
  expect(item.evidence[0].hash).toBe(hash);
  await writeFile(target, text + text);
  expect((await project.state()).facts[0].needsCheck).toBe(true);
  expect(await sent()).not.toContain(basic.statement);
  await writeFile(target, text);
  expect((await project.state()).facts[0]).toEqual(item);
  expect(await sent()).toContain(basic.statement);
});
it('核对原句不只看版本，修正结束位置，但对缺页、破损或假起点保留待核对', async () => {
  await sendDraft();
  const row = (await project.state()).facts[0];
  const saved = row.evidence[0];
  const texts = new Map([[file, text]]);
  const check = (evidence: typeof row.evidence, content = texts) =>
    factWithCurrentEvidence({ ...row, evidence }, content, { [file]: hash });
  expect(check([{ ...saved, end: 0 }]).evidence[0]).toEqual(saved);
  for (const start of [0, 0.5, -1, -Infinity, NaN, Number.MAX_VALUE]) {
    expect(check([{ ...saved, start }]).needsCheck).toBe(true);
  }
  expect(check([saved], new Map()).needsCheck).toBe(true);
  expect(check([saved], new Map([[file, text.replace('那把', '这把')]])).needsCheck).toBe(true);
  expect(check([null as never, saved])).toMatchObject({ needsCheck: true, evidence: [saved] });
  expect(check([{ ...saved, quote: '  ' }]).needsCheck).toBe(true);
  expect(check([saved]).needsCheck).toBeFalsy();
});

async function recheckedDraft(content: string): Promise<StoryDraft> {
  await project.writeFile(file, content);
  const current = (await project.readFile(file)).hash;
  return {
    ...fromNote(),
    sourceHash: current,
    uncertain: true,
    recheckedSources: [{ filePath: file, quote: fromNote().quote!, originalHash: hash, hash: current }],
  };
}

it('初稿的原句移位后只经新版本明确核对再记录。存疑不参与取材，留存旧任务', async () => {
  const content = '新增编号\n' + text;
  const draft = await recheckedDraft(content);
  await expect(sendDraft({ ...draft, recheckedSources: undefined })).rejects.toThrow('过期');
  await sendDraft(draft);
  const state = await project.state();
  expect(storyNotes(state)).toHaveLength(0);
  const stored = state.facts[0];
  expect(stored).toMatchObject({
    sourceNote: draft.note,
    status: 'unverified',
    evidence: [
      { filePath: file, hash: draft.sourceHash, quote: draft.quote, start: content.indexOf(draft.quote!) },
    ],
  });
  expect(usableFact(stored)).toBe(false);
  expect(state.agentTasks.find((task) => task.id === 'writer')!.deliveryHashes![file]).toBe(hash);
  await expect(sendDraft(draft)).rejects.toThrow('过期');
});
it('不得把消失、重复、作者搁置或核对后再改的引文重新记入，也不能借偏移指定另一处', async () => {
  const repeated = await recheckedDraft(text + '\n' + text);
  await expect(sendDraft(repeated)).rejects.toThrow('唯一');
  await expect(sendDraft({ ...repeated, sourceStart: text.indexOf(repeated.quote!) })).rejects.toThrow('过期');
  await expect(sendDraft(await recheckedDraft('无对应原句'))).rejects.toThrow('唯一');
  const draft = await recheckedDraft(text + '\n编号');
  for (const patch of [{ filePath: 'manuscript/其他.md' }, { quote: '另一句' }, { originalHash: 'other' }])
    await expect(
      sendDraft({ ...draft, recheckedSources: [{ ...draft.recheckedSources![0], ...patch }] })
    ).rejects.toThrow('出处');
  await expect(
    decideStory(project, { ...scope, action: 'add', draft }, () => {
      throw Error('未保存');
    })
  ).rejects.toThrow('未保存');
  const latest = await recheckedDraft(text + '\n编号02');
  await expect(sendDraft(draft)).rejects.toThrow('改动');
  await decideStory(project, { ...scope, action: 'ignore', note: latest.note! });
  await expect(sendDraft(latest)).rejects.toThrow('过期');
  expect((await project.state()).facts).toEqual([]);
});

it('知情范围不是从引文猜出来的。按时点记录并抵御重复人名和预览后的换人', async () => {
  const draft: StoryDraft = {
    ...fromNote(),
    subject: '旧物',
    category: 'knowledge',
    statement: fromNote().quote!,
    knownBy: ' 青禾，青禾、阿凌 ',
    unknownTo: '白露',
  };
  await expect(sendDraft({ ...draft, unknownTo: '青禾' })).rejects.toThrow('同一时点');
  await expect(sendDraft({ ...draft, knownBy: '陌\n生' })).rejects.toThrow('顿号');
  await sendDraft(draft);
  const row = (await project.state()).facts[0];
  expect(row).toMatchObject({ status: 'author-confirmed', knownBy: '青禾、阿凌', unknownTo: '白露' });
  expect(JSON.parse(await sent())[0]).toMatchObject({ knownBy: '青禾、阿凌', unknownTo: '白露' });
  const { impactKey } = await analyzeCanonImpact(project, { factId: row.id, ...draft });
  await expect(
    decideStory(project, {
      ...scope,
      action: 'edit',
      draft: { ...draft, unknownTo: '别人' },
      id: row.id,
      updatedAt: row.updatedAt,
      impactKey: impactKey!,
    })
  ).rejects.toThrow('重新检查影响');
  expect((await transition('deprecate')).knownBy).toBe('青禾、阿凌');
  expect(await sent()).not.toContain('青禾');
  expect((await transition('restore')).unknownTo).toBe('白露');
});

it.each(['emotion', 'style-sample'] as const)(
  '情绪和声音需要原文。%s 在未核实、改稿和隐私注释中不进材料',
  async (category) => {
    const statement = '句末短促，仍有余怒';
    await expect(sendDraft({ ...basic, category })).rejects.toThrow('原句');
    await sendDraft({ ...fromNote(), category, statement, uncertain: true });
    expect(await sent()).not.toContain(statement);
    await transition('edit', { uncertain: false });
    expect(await sent()).toContain(statement);
    await project.writeFile(file, text + '\n她是笑着说的。');
    const stale = (await project.state()).facts[0];
    expect(stale.needsCheck).toBe(true);
    expect(stale.evidence[0].hash).toBe(hash);
    expect(await sent()).not.toContain(statement);
    await expect(transition('edit', { uncertain: false })).rejects.toThrow('重新指定');
    const renewed = await transition('edit', {
      uncertain: false,
      replaceEvidence: true,
      filePath: file,
      quote: fromNote().quote,
      sourceHash: (await project.readFile(file)).hash,
    });
    expect(renewed.evidence[0].hash).not.toBe(hash);
    expect(await sent()).toContain(statement);
    await project.writeFile(file, '# 第一章\n<!--那把钥匙在白露手里。-->');
    await expect(
      transition('edit', {
        uncertain: false,
        replaceEvidence: true,
        filePath: file,
        quote: fromNote().quote,
        sourceHash: (await project.readFile(file)).hash,
      })
    ).rejects.toThrow('唯一的原句');
    expect(await sent()).not.toContain(statement);
  }
);

it('保留引文但同段语境已逆转，不能凭字面命中继续给 Writer 当事实', async () => {
  const quote = fromNote().quote!;
  await sendDraft({ ...fromNote(), category: 'knowledge', note: undefined, statement: quote });
  const original = (await project.state()).facts[0];
  expect(await sent()).toContain(quote);
  await project.writeFile(file, text.replace(quote, '他故意骗了所有人：“' + quote + '”'));
  const changed = (await project.state()).facts[0];
  expect(changed.needsCheck).toBe(true);
  expect(changed.evidence[0].hash).toBe(original.evidence[0].hash);
  expect(await sent()).not.toContain(quote);
  await project.writeFile(file, text + '\n\n只改了另一段。');
  const moved = (await project.state()).facts[0];
  expect(moved.needsCheck).toBeFalsy();
  expect(await sent()).toContain(quote);
});

it('旧记录没有段落版本时，同章仍可用，版本变化后不猜原意', async () => {
  await sendDraft();
  const fact = (await project.state()).facts[0];
  const legacy = { ...fact, evidence: fact.evidence.map((e) => ({ ...e, paragraphHash: undefined })) };
  const texts = new Map([[file, text]]);
  expect(usableFact(factWithCurrentEvidence(legacy, texts, { [file]: hash }))).toBe(true);
  expect(usableFact(factWithCurrentEvidence(legacy, texts, { [file]: 'new' }, () => ''))).toBe(false);
});

it('无版本的历史引文仅恢复位置，明确确认后才进入事实', async () => {
  const quote = fromNote().quote!;
  await project.eventStore.append(
    'fact.upsert',
    {
      id: 'old',
      status: 'text-explicit',
      ...basic,
      evidence: [{ filePath: file, quote }],
      updatedAt: new Date().toISOString(),
    },
    'author'
  );
  const old = (await project.state()).facts[0];
  expect(old.needsCheck).toBeFalsy();
  expect(old.evidence[0]).toMatchObject({ unversioned: true, hash, start: text.indexOf(quote) });
  expect(usableFact(old)).toBe(false);
  expect(await sent()).not.toContain(basic.statement);
  const restored = await transition('edit', { uncertain: false });
  expect(restored.evidence[0].unversioned).toBeUndefined();
  expect(restored.evidence[0].paragraphHash).toBeTruthy();
  expect(await sent()).toContain(basic.statement);
});
