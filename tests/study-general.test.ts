import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it, expect, afterEach, vi } from 'vitest';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter';
import { revisionChoice } from '../electron/main/agents/revision-choice';
import { WritingWorkshop } from '../electron/main/study/workshop';
import { Notebooks } from '../electron/main/study/notebooks';
import { hashText } from '../electron/main/utils';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const intent = '【试写】X 题目\n【要求】改动文字\n【资料】外部资料甲\n【前文】前文乙\n【原稿】前缀原文后缀';
const local = intent + '\n【选段】原文\n【写法】润色';
async function fixture(reply: (n: number, prompt: string) => string | Promise<string>, source = local) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'general-'));
  roots.push(base);
  const calls: AdapterRunOptions[] = [];
  const adapter: AgentAdapter = {
    id: 'codex',
    info: async () => ({
      id: 'codex',
      name: 'test',
      command: 'test',
      available: true,
      capabilities: {} as never,
    }),
    run(input) {
      calls.push(input);
      const finalMessage = reply(calls.length, input.prompt);
      return {
        process: {} as never,
        completed: Promise.resolve(finalMessage).then(text=>({
          exitCode: 0,
          raw: ['{"type":"turn.completed","usage":{"input_tokens":4,"output_tokens":5}}'],
          finalMessage:text,
        })),
      };
    },
  };
  const service = new WritingWorkshop(new Notebooks(base), adapter);
  const { book } = await service.register('测试', source);
  const launch = async (
    method: import('../src/shared/writing-study').Method,
    retry = false
  ) => {
    await service.start({
      id: book!.id,
      method,
      observer: true,
      model: 'mock',
      effort: 'medium',
      numbers: ['X'],
      retry,
    });
    await service.idle();
    return (await service.state()).book!.items[0].attempts.at(-1)!;
  };
  return { calls, launch, base, service, id: book!.id };
}
const vote = (left: string, right: string, choice = 'left', risk = '') =>
  JSON.stringify({ leftQuote: left, rightQuote: right, reason: '比较', choice, risk });
const review = JSON.stringify({ revise: true, reading: '测试建议' });
const opening = '【试写】X 独立开篇\n【要求】写第一章。';
const nextDay = '【试写】X 继续写\n【要求】作者本轮来意。\n【资料】背景甲\n【前文】最早的原稿。\n【前文】中间的原稿。\n【前文】倒数第二章。\n【前文】最后一章。';
it('只从相隔的两处各想一次以后，写手有整本前文，通读不见两次试戏', async () => {
  const { sampleOf, readingPasses } = await import('../src/shared/study-reading');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { calls, launch, service } = await fixture(n => ['想法甲。','想法乙。','另一条路。',review][n-1], nextDay);
  expect(batchPlan((await service.state()).book!, 'twoFutures', 'mock', 'medium').maximum).toBe(8);
  const a = await launch('twoFutures');
  expect(a.state,a.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  const [early,late,draft,check] = calls.map(c => c.prompt);
  expect(early).toContain('最早的原稿。');
  expect(early).not.toMatch(/倒数第二章|最后一章|中间的原稿|背景甲|作者本轮来意/);
  expect(late).toContain('倒数第二章。');
  expect(late).toContain('最后一章。');
  expect(late).not.toMatch(/想法甲|最早的原稿|中间的原稿|背景甲|作者本轮来意/);
  for (const phrase of ['作者本轮来意','最早的原稿','中间的原稿','倒数第二章','最后一章','背景甲']) {
    expect(draft).toContain(phrase);
    expect(check).toContain(phrase);
  }
  for (const phrase of ['想法甲','想法乙']) {
    expect(draft).toContain(phrase);
    expect(check).not.toContain(phrase);
  }
  expect(check).toContain('另一条路。');
  const item = (await service.state()).book!.items[0];
  expect(sampleOf(item,'twoFutures')?.text).toBe('另一条路。');
  expect(item.attempts[0].steps.at(-1)?.reviewedHash).toBe(a.finalHash);
  for (const k of ['futureMain','futureFirst','futureNative'] as const) expect(readingPasses(k)).toBe(2);
  const trial = item.attempts[0].steps[1];
  trial.explanation='偷换';
  expect(sampleOf(item,'twoFutures')).toBeUndefined();
  await expect(launch('twoFutures',true)).rejects.toThrow('重抽');
});
it('没有三个不重叠的章节、要求修改旧稿时，不能自动找另一场戏',async()=>{
  for (const text of [opening,nextDay.split('【前文】倒数')[0],nextDay+'\n【原稿】旧文。',local]){
    const { calls, launch } = await fixture(()=>'意外调用',text);
    await expect(launch('twoFutures')).rejects.toThrow('三章');
    expect(calls).toHaveLength(0);
  }
});
it('后面的试戏失败，不重抽已得的想法，拿到一稿才试读',async()=>{
  const {sampleOf}=await import('../src/shared/study-reading');
  const { calls,launch,service } = await fixture(n=>['早年的想法。','','现在的想法。','试写稿。',review][n-1],nextDay);
  const a=await launch('twoFutures');
  expect(a.state).toBe('failed');
  expect(a.finalHash).toBeUndefined();
  const b=await launch('twoFutures',true);
  expect(b.state,b.problem).toBe('completed');
  expect(calls).toHaveLength(5);
  expect(b.steps[0].inherited).toBe(a.steps[0].task.id);
  expect(calls[3].prompt).toContain('早年的想法。');
  expect(calls[3].prompt).toContain('现在的想法。');
  const item = (await service.state()).book!.items[0];
  expect(sampleOf(item,'twoFutures')?.text).toBe('试写稿。');
  item.attempts[0].steps[0].answer='改动过';
  expect(sampleOf(item,'twoFutures')).toBeUndefined();
});
it('两处试想与通用续写的补读、委托、通读相同，通用没有试改则同稿沿用原来的换序两读',async()=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const {pairOf}=await import('../src/shared/study-reading');
  const long = nextDay+'\n【前文】又一章。'.repeat(6);
  const search='{"terms":["原稿"],"chapters":[1],"order":"first"}';
  const keep=JSON.stringify({revise:false,reading:'保留'});
  const { calls,launch,service }=await fixture(n=>[
    search,'通用稿。',keep,search,'早年。','后来。','另一稿。',review,
  ][n-1],long);
  expect(batchPlan((await service.state()).book!,'twoFutures','mock','medium').maximum).toBe(10);
  const one=await launch('B');
  expect(one.state,one.problem).toBe('completed');
  const two=await launch('twoFutures');
  expect(two.state,two.problem).toBe('completed');
  expect(calls[0].prompt).toBe(calls[3].prompt);
  expect(calls[2].prompt.replace('通用稿。','另一稿。')).toBe(calls[7].prompt);
  const book=(await service.state()).book!;
  expect(pairOf(book.items[0],'futureMain')?.map(p=>p.text)).toEqual(['通用稿。','另一稿。']);
  expect(pairOf(book.items[0],'futureFirst')).toBeUndefined();
  expect(batchPlan(book,'futureReadings','mock','medium').maximum).toBe(2);
  expect(batchPlan(book,'futureLetters','mock','medium').maximum).toBe(2);
});
it('试戏已沿用、续章两次未交时继续读其他整稿，不重抽也不把试戏当正文', async()=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const {launch,service,id}=await fixture(async n=>{
    if(n<=2)return ['早先所想。','最近所想。'][n-1];
    if(n===5)return '别的写手交来的稿。';
    if(n===6)return JSON.stringify({revise:false,reading:'留用'});
    throw Error('等待后未收到回复');
  },nextDay);
  const state=async()=>(await service.state(id)).book!;
  await launch('twoFutures');
  const once=await state();
  expect(()=>batchPlan(once,'futureLetters','mock','medium')).toThrow('单独核对');
  await launch('twoFutures',true);
  await launch('B');
  const book=await state();
  const letters=()=>batchPlan(book,'futureLetters','mock','medium');
  expect(letters().jobs.map(j=>'solo' in j&&j.solo)).toEqual(['B']);
  expect(letters().missing).toEqual([{number:'X',method:'twoFutures',failures:2}]);
  expect(letters().manifest.at(-1)).toContain('missing/twoFutures/2');
  expect(batchPlan(book,'futureClient','mock','medium').unpaired.map(p=>p.pairing)).toEqual(['futureNative']);
  expect(batchPlan(book,'futureReadings','mock','medium').jobs).toHaveLength(0);
  const steps=book.items[0].attempts[1].steps;
  steps[2].rejected={hash:'bad',characters:3};
  expect(letters).toThrow('单独核对');
  delete steps[2].rejected;
  steps[0].inherited='another';
  expect(letters).toThrow('单独核对');
});
it('续写两路都没有收到初稿时，空位和原始分母都保留，其他题才送读', async()=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const {launch,service,id}=await fixture(async n=>{
    if(n<=2)return '试想。';
    throw Error('首稿未收');
  },nextDay);
  for(const method of ['twoFutures','B'] as const){
    await launch(method);
    await launch(method,true);
  }
  const book=(await service.state(id)).book!;
  const read=()=>batchPlan(book,'futureReadings','mock','medium');
  expect(read().missing.map(m=>m.method)).toEqual(['B','twoFutures']);
  expect(read().unpaired.map(m=>m.pairing)).toEqual(['futureMain','futureFirst']);
  expect(batchPlan(book,'futureLetters','mock','medium').maximum).toBe(0);
  book.items[0].attempts[3].steps[0].task.inputHash='f'.repeat(64);
  expect(read).toThrow('单独核对');
});
it('同一委托两次补读选了不同章且都未交稿，仍让无关题继续，查证失败不放行',async()=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const long=nextDay+'\n【前文】又一章。'.repeat(6);
  const {launch,service,id}=await fixture(async n=>{
    if(n%2)return JSON.stringify({terms:[],chapters:[n===1?1:2],order:'first'});
    throw Error('首稿未收');
  },long);
  await launch('D');
  await launch('D',true);
  const book=(await service.state(id)).book!;
  const item=book.items[0];
  book.items.push({...item,brief:{...item.brief,number:'Y'},hash:'a'.repeat(64),attempts:[]});
  const plan=()=>batchPlan(book,'enhanced','mock','medium');
  const [a,b]=item.attempts.map(x=>x.steps[0].task);
  expect(b.historyReading?.requestHash).toBe(a.historyReading?.requestHash);
  expect(b.historyReading?.pages).not.toEqual(a.historyReading?.pages);
  expect(b.promptDigest).not.toBe(a.promptDigest);
  expect(plan().jobs.map(j=>[j.item.brief.number,'method' in j&&j.method])).toEqual([['Y','D'],['Y','E']]);
  expect(plan().missing).toEqual([{number:'X',method:'D',failures:2}]);
  const history=b.historyReading!;
  b.historyReading={...history,requestHash:'1'.repeat(64)};
  expect(plan).toThrow('单独核对');
  b.historyReading={...history,pages:[{...history.pages[0],end:5000}]};
  expect(plan).toThrow('单独核对');
  b.historyReading={...history,pages:[{...history.pages[0],hash:'2'.repeat(64)}]};
  expect(plan).toThrow('单独核对');
  b.historyReading=history;
  b.calls![1].metered=true;
  expect(plan).toThrow('单独核对');
});
it('授权补读后两次写作均无回复，其他独立篇继续，不能越过本篇助手首稿做审改', async()=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const long=nextDay+'\n【前文】又一章。'.repeat(6);
  const {launch,service,id}=await fixture(async n=>{
    if(n%2)return '{"terms":["原稿"],"chapters":[1],"order":"first"}';
    throw Error('首稿未收');
  },long);
  await launch('D');
  await launch('D',true);
  const book=(await service.state(id)).book!;
  const item=book.items[0];
  book.items.push({...item,brief:{...item.brief,number:'Y'},hash:'a'.repeat(64),attempts:[]});
  const plan=()=>batchPlan(book,'enhanced','mock','medium');
  expect(plan().jobs.map(j=>[j.item.brief.number,'method' in j&&j.method])).toEqual([['Y','D'],['Y','E']]);
  expect(plan().missing).toEqual([{number:'X',method:'D',failures:2}]);
  item.attempts[1].steps[0].task.promptDigest='c'.repeat(64);
  expect(plan).toThrow('单独核对');
});
it.each([true,false])('互换初稿时只带原始正文，原文相同则修订提示也相同 · %s', async (same) => {
  const {sampleOf, pairOf, crossedSeeds} = await import('../src/shared/study-reading');
  const {batchPlan} = await import('../src/shared/study-batches');
  const first = same ? '改句。' : '通用原句。';
  const {calls, launch, service} = await fixture((n,prompt) => {
    const choose = (initial:string,revision:string) =>
      vote('L1','R1', prompt.indexOf(revision)<prompt.indexOf(initial) ? 'left' : 'right');
    return [
      first, review, '通用改过。', choose(first,'通用改过。'),
      firstDraft, '助手自修过。', choose('改句。','助手自修过。'),
      '通用自修过。', choose(first,'通用自修过。'),
      review, '助手经通用。', choose('改句。','助手经通用。'),
    ][n-1];
  },opening);
  const general=await launch('B');
  expect(general.state,general.problem).toBe('completed');
  expect(general.finalHash).not.toBe(general.steps[0].hash);
  await expect(launch('generalSelf')).rejects.toThrow('相同条件');
  const direct=await launch('D');
  const standard=await launch('freeEdit');
  const ready=(await service.state()).book!;
  expect(batchPlan(ready,'crossed','mock','medium').maximum).toBe(5);
  expect(crossedSeeds(ready.items[0],'other','medium')).toBeUndefined();
  expect(crossedSeeds(ready.items[0],'mock','high')).toBeUndefined();
  const bf=await launch('generalSelf');
  expect(bf.state, bf.problem).toBe('completed');
  expect(batchPlan((await service.state()).book!,'crossed','mock','medium').maximum).toBe(3);
  const dg=await launch('assistantEdited');
  expect(dg.state, dg.problem).toBe('completed');
  expect(calls).toHaveLength(12);
  expect(bf.steps[0]).toMatchObject({inherited:general.steps[0].task.id,hash:general.steps[0].hash});
  expect(dg.steps[0]).toMatchObject({inherited:direct.steps[0].task.id,hash:direct.steps[0].hash});
  expect(new Set([bf,dg,standard,general,direct].map(a=>a.steps[0].copy)).size).toBe(5);
  expect(calls[7].prompt).toContain(first);
  expect(calls[7].prompt).not.toMatch(/测试建议|通用改过|助手自修过/);
  expect(calls[9].prompt).toContain('改句。');
  expect(calls[9].prompt).not.toMatch(/测试建议|通用改过|通用自修过|助手自修过/);
  if(same) {
    expect(calls[7].prompt).toBe(calls[5].prompt);
    expect(calls[9].prompt).toBe(calls[1].prompt);
    expect(calls[10].prompt).toBe(calls[2].prompt);
  }
  const book=(await service.state()).book!;
  const item=book.items[0];
  expect(sampleOf(item,'assistantEdited')?.text).toBe('助手经通用。');
  expect(sampleOf(item,'generalSelf')?.text).toBe('通用自修过。');
  expect(batchPlan(book,'crossedReadings','mock','medium').maximum).toBe(8);
  for (const [name,x,y] of [
    ['onGeneral',general,bf],['onAssistant',dg,standard],
    ['bySelf',bf,standard],['byGeneral',general,dg],
  ] as const) expect(pairOf(item,name)?.map(s=>s.hash)).toEqual([x.finalHash,y.finalHash]);
  await expect(launch('assistantEdited', true)).rejects.toThrow('重抽');
  item.attempts.find(a=>a.method==='generalSelf')!.steps[0].inherited=direct.steps[0].task.id;
  expect(sampleOf(item,'generalSelf')).toBeUndefined();
  item.attempts.push(structuredClone(general));
  expect(crossedSeeds(item,'mock','medium')).toBeUndefined();
  expect(sampleOf(item,'assistantEdited')).toBeUndefined();
});
it('助手初稿由通用编辑原样保留时只通读一次，两边都另存', async () => {
  const { sampleOf }=await import('../src/shared/study-reading');
  const keep = JSON.stringify({revise:false,reading:'保留'});
  const {calls, launch, service}=await fixture(n=>['通用。',keep,firstDraft,keep][n-1],opening);
  await launch('B');
  const d=await launch('D');
  const x=await launch('assistantEdited');
  expect(x.state,x.problem).toBe('completed');
  expect(x.finalHash).toBe(d.finalHash);
  expect(calls).toHaveLength(4);
  expect(sampleOf((await service.state()).book!.items[0],'assistantEdited')?.text).toBe('改句。');
});
it('放开写从同一份委托独立起草，不借通用初稿或意见，通读自修后比较两稿', async () => {
  const { sampleOf, pairOf, readingPasses } = await import('../src/shared/study-reading');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { calls, launch, service } = await fixture((n, prompt) => [
    '第一人写的。', JSON.stringify({revise:false,reading:'保留旧句。'}),
    '她还想来。', '她想自己来。',
    vote('L1','R1',prompt.indexOf('她想自己来。') < prompt.indexOf('她还想来。') ? 'left' : 'right'),
  ][n-1], opening+'\n【资料】她会说三门话。');
  expect(batchPlan((await service.state()).book!,'openPair','mock','medium').maximum).toBe(7);
  expect((await launch('B')).state).toBe('completed');
  const a=await launch('openSelf');
  expect(a.state,a.problem).toBe('completed');
  expect(calls).toHaveLength(5);
  expect(calls[2].prompt).toEqual(calls[0].prompt);
  expect(calls[3].prompt).toContain('独立取舍');
  for(const {prompt} of calls.slice(2)) {
    expect(prompt).toContain('她会说三门话。');
    expect(prompt).not.toMatch(/第一人写的|保留旧句/);
  }
  expect(a.steps.map(s=>s.stage)).toEqual(['初稿','审改副本','试改','复核两稿']);
  const book=(await service.state()).book!;
  const item=book.items[0];
  expect(pairOf(item,'openMain')).toBeDefined();
  expect(sampleOf(item,'openSelf')?.text).toBe('她想自己来。');
  expect(readingPasses('openMain')).toBe(2);
  expect(readingPasses('openNative')).toBe(2);
  expect(batchPlan(book,'openLetters','mock','medium').maximum).toBe(2);
  item.attempts.at(-1)!.steps[1].inherited=item.attempts[0].steps[0].task.id;
  expect(sampleOf(item,'openSelf')).toBeUndefined();
  await expect(launch('openSelf',true)).rejects.toThrow('重抽');
});
it('独立开篇两次空手只留本路空位，原次序、独读与原生对照不串稿', async () => {
  const {batchPlan}=await import('../src/shared/study-batches');
  const {launch,service,id}=await fixture(async n=>{
    if(n<=2) throw Error('没有初稿');
    return n===3 ? '另一人交的。' : JSON.stringify({revise:false,reading:'照旧'});
  },opening);
  await launch('openSelf');
  const once=(await service.state(id)).book!;
  expect(()=>batchPlan(once,'openPair','mock','medium')).toThrow('单独核对');
  await launch('openSelf',true);
  const more=(await service.state(id)).book!;
  more.items.push({...more.items[0],brief:{...more.items[0].brief,number:'Y'},hash:'a'.repeat(64),attempts:[]});
  const next=()=>batchPlan(more,'openPair','mock','medium');
  expect(next().jobs.map(j=>[j.item.brief.number,'method' in j&&j.method])).toEqual([
    ['X','B'],['Y','openSelf'],['Y','B']]);
  expect(next().missing).toEqual([{number:'X',method:'openSelf',failures:2}]);
  expect(next().manifest.at(-1)).toContain('missing/openSelf/2');
  expect(()=>batchPlan(more,'openReadings','mock','medium')).toThrow('单独核对');
  await launch('B');
  const book=(await service.state(id)).book!;
  expect(batchPlan(book,'openReadings','mock','medium').unpaired.map(x=>x.pairing)).toEqual(['openMain']);
  expect(batchPlan(book,'openClient','mock','medium').unpaired.map(x=>x.pairing)).toEqual(['openNative']);
  expect(batchPlan(book,'openLetters','mock','medium').jobs.map(j=>'solo' in j&&j.solo)).toEqual(['B']);
  const last=more.items[0].attempts[1].steps[0];
  last.rejected={hash:'bad',characters:3};
  expect(next).toThrow('单独核对');
  delete last.rejected;
  last.task.inputHash='e'.repeat(64);
  expect(next).toThrow('单独核对');
});
it('开篇两边都没回稿时不发独读，另一路还没补试不能跳过', async () => {
  const {batchPlan}=await import('../src/shared/study-batches');
  const {launch,service,id}=await fixture(async()=>{throw Error('没有初稿')},opening);
  await launch('B');
  await launch('B',true);
  await launch('openSelf');
  const partial=(await service.state(id)).book!;
  expect(()=>batchPlan(partial,'openReadings','mock','medium')).toThrow('单独核对');
  await launch('openSelf',true);
  const book=(await service.state(id)).book!;
  expect(batchPlan(book,'openReadings','mock','medium').missing.map(x=>x.method)).toEqual(['B','openSelf']);
  expect(batchPlan(book,'openLetters','mock','medium').maximum).toBe(0);
});
it('放开写自修空交只续失败步，不能另抽初稿或用于续章', async () => {
  const { launch, calls }=await fixture(n=>['先来的。','','先来的。',report([], '先来的。')][n-1],opening);
  expect((await launch('openSelf')).state).toBe('failed');
  const a=await launch('openSelf',true);
  expect(a.state,a.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(a.steps[0].inherited).toBeTruthy();
  const other=await fixture(()=>'',nextDay);
  await expect(other.launch('openSelf')).rejects.toThrow('独立开篇');
});
it('第一场直接进初稿，接写只交尾段，整章可以从头改，独立复核只看全文', async () => {
  const { sampleOf, readingPasses } = await import('../src/shared/study-reading');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { calls, launch, service } = await fixture((n, prompt) => [
    '开头。', firstDraft, '改得更好。',
    vote('L1', 'R1', prompt.indexOf('改得更好。') < prompt.indexOf('开头。') ? 'left' : 'right'),
  ][n - 1], opening);
  expect(batchPlan((await service.state()).book!, 'sceneStart', 'mock', 'medium').maximum).toBe(4);
  const a = await launch('sceneStart');
  expect(a.state, a.problem).toBe('completed');
  expect(a.steps.map(s => s.stage)).toEqual(['初稿前段', '初稿', '审改副本', '试改', '复核两稿']);
  expect(calls).toHaveLength(4);
  expect(calls[0].prompt).toContain('写第一章。');
  expect(calls[1].prompt).toContain('开头。');
  expect(calls[1].prompt).toContain('不要重贴前段');
  for (const { prompt } of calls.slice(2)) {
    expect(prompt).toContain('开头。');
    expect(prompt).toContain('改句。');
    expect(prompt).not.toContain('四分之一');
  }
  const item = (await service.state()).book!.items[0];
  expect(sampleOf(item, 'sceneLead')?.text).toBe('开头。\n\n改句。');
  expect(sampleOf(item, 'sceneStart')?.text).toBe('改得更好。');
  for (const name of ['sceneB', 'sceneF', 'sceneD', 'sceneJ'] as const) expect(readingPasses(name)).toBe(2);
  item.attempts[0].steps[0].explanation = '另一场。';
  expect(sampleOf(item, 'sceneStart')).toBeUndefined();
  expect(sampleOf(item, 'sceneLead')).toBeUndefined();
  await expect(launch('sceneStart', true)).rejects.toThrow('重抽');
});
it('后段重贴开头时不交稿，重试沿用同一开头，原有正文不允许套用开篇', async () => {
  const repeat = JSON.stringify({action: 'write', text: '开头。\n\n结尾。'});
  const { calls, launch } = await fixture(n =>
    ['开头。', repeat, firstDraft, '开头。\n\n改句。', report()][n - 1], opening);
  const a = await launch('sceneStart');
  expect(a.state).toBe('failed');
  expect(a.finalHash).toBeUndefined();
  const b = await launch('sceneStart', true);
  expect(b.state, b.problem).toBe('completed');
  expect(b.steps[0].inherited).toBe(a.steps[0].task.id);
  expect(b.steps[0].explanation).toBe('开头。');
  expect(calls[2].prompt).toContain('开头。');
  const other = await fixture(() => '');
  await expect(other.launch('sceneStart')).rejects.toThrow('独立开篇');
  expect(other.calls).toHaveLength(0);
});
it('场外往事只供第一稿想象，重写和同版复核不接受未写入正文的事实',async()=>{
  const { sampleOf, pairOf, readingPasses } = await import('../src/shared/study-reading');
  const {calls, launch, service}=await fixture((n,p)=>[
    '场外的旧衣。',firstDraft,'改得更好。',vote('L1','R1',p.indexOf('改得更好。')<p.indexOf('改句。')?'left':'right')
  ][n-1],opening);
  const a=await launch('offstage');
  expect(a.state,a.problem).toBe('completed');
  expect(a.steps.map(s=>s.stage)).toEqual(['场外往事','初稿','审改副本','试改','复核两稿']);
  expect(calls).toHaveLength(4);
  expect(calls[0].prompt).toContain('写第一章。');
  expect(calls[1].prompt).toContain('场外的旧衣。');
  expect(calls[1].prompt).toContain('自行虚构');
  expect(calls[2].prompt).toContain('改句。');
  expect(calls.slice(2).map(c=>c.prompt).join('')).not.toContain('场外的旧衣');
  expect(a.steps[1].task.promptVersion).toContain('offstage-1');
  const item=(await service.state()).book!.items[0];
  expect(sampleOf(item,'offstageDraft')?.text).toBe('改句。');
  expect(sampleOf(item,'offstage')?.text).toBe('改得更好。');
  expect(pairOf(item,'offstageMain')).toBeUndefined();
  expect(readingPasses('offstageFree')).toBe(2);
  item.attempts[0].steps.at(-1)!.reviewedHash=undefined;
  expect(sampleOf(item,'offstage')).toBeUndefined();
  await expect(launch('offstage',true)).rejects.toThrow('重抽');
});
it('场外往事的试改断开后只续未交付一步，不重写往事和初稿',async()=>{
  const {calls, launch}=await fixture(n=>
    ['场外记号。',firstDraft,'','改句。',report()][n-1],opening);
  const a=await launch('offstage');
  expect(a.state).toBe('failed');
  const b=await launch('offstage',true);
  expect(b.state,b.problem).toBe('completed');
  expect(b.steps.slice(0,2).map(s=>s.inherited)).toEqual(a.steps.slice(0,2).map(s=>s.task.id));
  expect(calls).toHaveLength(5);
  expect(b.steps.at(-1)?.reviewedHash).toBe(b.finalHash);
  const other=await fixture(()=>'');
  await expect(other.launch('offstage')).rejects.toThrow('独立开篇');
  expect(other.calls).toHaveLength(0);
});
it('独立开篇三种写法轮流先写，题内自修只跟本题初稿',async()=>{
  const { batchPlan }=await import('../src/shared/study-batches');
  const {service}=await fixture(()=>'',Array.from({length:4},(_,i)=>opening.replace('X','X'+i)).join('\n'));
  const b=(await service.state()).book!;
  const plan=batchPlan(b,'openingLife','mock','medium');
  expect(plan.maximum).toBe(44);
  const order=plan.manifest.map(x=>x.split('/').at(-1));
  expect(order.slice(0,12)).toEqual(['B','D','freeEdit','offstage','D','freeEdit','offstage','B','offstage','B','D','freeEdit']);
});
it('四种写法逐题换序，计划同一上限，并拦住非开篇与超额任务', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const briefs = (n: number) => Array.from({ length: n }, (_,i) => opening.replace('X', 'X' + i)).join('\n');
  const { service } = await fixture(() => '', briefs(4));
  const book = (await service.state()).book!;
  const plan = batchPlan(book, 'explore', 'mock', 'medium');
  expect(plan.maximum).toBe(64);
  for (let p = 0; p < 4; p++)
    expect(new Set(plan.manifest.filter((_,i) => i%4 === p).map(x => x.split('/').at(-1))).size).toBe(4);
  const many = (await service.register('过多',briefs(9))).book!;
  expect(() => batchPlan(many, 'explore','mock','medium')).toThrow('128');
  const changed = await fixture(() => '');
  await expect(changed.launch('duet')).rejects.toThrow('独立开篇');
  expect(changed.calls).toHaveLength(0);
});
it('试场只给作者看，试读和定稿都不拼入构思、片段', async () => {
  const { calls, launch } = await fixture(n => ['计划甲','试戏乙。','改句。',report()][n-1], opening);
  const result = await launch('rehearsal');
  expect(result.state,result.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(calls[2].prompt).toContain('计划甲');
  expect(calls[2].prompt).toContain('试戏乙。');
  expect(calls[3].prompt).not.toMatch(/计划甲|试戏乙/);
  expect(result.steps[2].text).toBe('# 第一章\n\n改句。');
  expect(result.steps[3].reviewedHash).toEqual(result.finalHash);
});
it.each([true,false])('双稿等条件、彼此不可见，主稿可以是第二篇，选择性吸收 %s', async (change) => {
  const { sampleOf, pairOf } = await import('../src/shared/study-reading');
  const { calls, launch, service } = await fixture((n,p) => {
    if (n <= 2) return n===1 ? '改句。' : '另文。';
    if (n === 3) return JSON.stringify({ main:p.indexOf('另文。') < p.indexOf('改句。') ? 'left':'right',
      reason:'取舍记号',text:change?'合稿。':'另文。' });
    return change ? vote('L1','R1',p.indexOf('合稿。')<p.indexOf('另文。')?'left':'right') : report([], '另文。');
  }, opening);
  const result = await launch('duet');
  expect(result.state,result.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(calls[0].prompt).toBe(calls[1].prompt);
  expect(new Set(calls.map(c => c.root)).size).toBe(4);
  expect(calls[3].prompt).not.toContain('取舍记号');
  const item=(await service.state()).book!.items[0];
  expect(pairOf(item,'picked')?.map(x=>x.text)).toEqual(['改句。','另文。']);
  expect(sampleOf(item,'duet')?.text).toBe(change?'合稿。':'另文。');
  expect(result.steps[3].reviewedHash).toBe(result.finalHash);
  const pick = item.attempts[0].steps[2].selectedDraft!;
  pick.hash = pick.otherHash;
  expect(pairOf(item,'picked')).toBeUndefined();
});
it('重写可改变全章，取舍者不读来信；保留第一稿也能研究被弃重写', async () => {
  const { pairOf } = await import('../src/shared/study-reading');
  const { calls, launch, service } = await fixture(n =>
    ['原文。','读者来信甲。','重写。',vote('L1','R1','tie')][n-1],opening);
  const result = await launch('improvise');
  expect(result.state,result.problem).toBe('completed');
  expect(calls[2].prompt).toContain('读者来信甲');
  expect(calls[3].prompt).not.toContain('读者来信甲');
  expect(result.finalHash).toBe(result.steps[0].hash);
  const item=(await service.state()).book!.items[0];
  expect(pairOf(item,'recast')?.map(x=>x.text)).toEqual(['原文。','重写。']);
});
it('选取格式有误时保全两份候选，重试不重复抽稿',async () => {
  const { calls,launch }=await fixture((n,p)=>n===4?JSON.stringify({main:'left',reason:'取甲',text:p.indexOf('改句。')<p.indexOf('另文。')?'改句。':'另文。'}):
    n===5?report([],p.includes('另文。')?'另文。':'改句。'):['改句。','另文。','无选择'][n-1],opening);
  const failed=await launch('duet');
  expect(failed.state).toBe('failed');
  const next=await launch('duet',true);
  expect(next.state,next.problem).toBe('completed');
  expect(next.steps.slice(0,2).map(x=>x.inherited)).toEqual(failed.steps.slice(0,2).map(x=>x.task.id));
  expect(calls).toHaveLength(5);
});
it('深入试写时通用组和工作台组首条回复等待相同，读稿时限不变', async () => {
  const { service, id, calls } = await fixture(
    (n) => ['新稿。', JSON.stringify({ revise: false, reading: '不动。' }), firstDraft][n - 1],
    '【试写】X 题目\n【要求】写开头。'
  );
  for (const method of ['B', 'D'] as const) {
    await service.start({ id, method, observer: true, model: 'mock', effort: 'high', numbers: ['X'] });
    await service.idle();
    const result = (await service.state()).book!.items[0].attempts.at(-1)!;
    expect(result.state, result.problem).toBe('completed');
  }
  expect(calls.map((x) => x.startupTimeoutMs)).toEqual([1_080_000, 300_000, 1_080_000]);
  expect(calls.map((x) => x.reconnectGraceMs)).toEqual([480_000, 0, 480_000]);
});
it('交付版初稿封存后只读，不能重抽或用于送改。换序两读分别保留追读意愿', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { judgeOutcome } = await import('../src/shared/study-reading');
  const { calls, launch, base, service, id } = await fixture(
    (n, prompt) => n === 1 ? JSON.stringify({ action: 'write', text: '另文。' })
      : n === 2 ? firstDraft : decision(prompt),
    '【试写】X 题目\n【要求】接写。\n【资料】设定。\n【前文】前文乙。'
  );
  // Stand in for a notebook produced with the frozen installer.
  const old = await launch('D');
  expect(old.state, old.problem).toBe('completed');
  const store = new Notebooks(base);
  const book = await store.get(id);
  book.items[0].attempts[0].method = 'previous';
  await store.save(book);
  await expect(launch('previous')).rejects.toThrow('试写范围');
  await expect(launch('E')).rejects.toThrow('写作助手初稿');
  const current = await launch('D');
  expect(current.state, current.problem).toBe('completed');
  expect(old.steps[0].copy).not.toBe(current.steps[0].copy);
  expect(() => batchPlan(book, 'followup', 'mock', 'medium')).toThrow('缺稿');
  const order = { id, model: 'mock', effort: 'medium' as const, numbers: ['X'], pairing: 'upgrade' as const };
  await service.judge(order);
  await service.idle();
  const trial = (await store.get(id)).items[0].judgments![0];
  expect(trial.readings.map(r => r.vote?.readOn)).toEqual(Array(2).fill({ left: 'stop', right: 'stop' }));
  expect(judgeOutcome(trial)).toBe('win');
  expect(trial.sourceHashes).toEqual([old.finalHash, current.finalHash]);
  await expect(service.judge(order)).rejects.toThrow('不能重抽');
  expect(calls).toHaveLength(4);
});
it('通用直写只有一次并且不带前文或资料', async () => {
  const { calls, launch } = await fixture(() => '替换');
  const run = await launch('A');
  expect(run.state).toBe('completed');
  expect(calls).toHaveLength(1);
  expect(calls[0].prompt).toContain('前缀原文后缀');
  expect(calls[0].prompt).not.toMatch(/外部资料甲|前文乙|Skill|叙舟/);
  expect(run.steps[0].text).toBe('# 第2章\n\n前缀替换后缀');
});
it('独立通读及试改仍只写选段，含所有原始资料，核实定稿、取舍与用量', async () => {
  const { calls, launch } = await fixture((n, prompt) => {
    if (n !== 4) return ['新选段', review, '再修改'][n - 1];
    return prompt.indexOf('新选段') < prompt.indexOf('再修改')
      ? vote('新选段', '再修改', 'right')
      : vote('再修改', '新选段');
  });
  const run = await launch('B');
  expect(run.state, run.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(new Set(calls.map((c) => c.root)).size).toBe(4);
  for (const call of calls) {
    expect(call.prompt).toContain('外部资料甲');
    expect(call.prompt).toContain('前文乙');
    expect(call.prompt).not.toMatch(/叙舟|Skill|通用组/);
    expect(call).toMatchObject({
      model: 'mock',
      reasoningEffort: 'medium',
      networkAccess: false,
      isolateTools: true,
      ignoreUserConfig: true,
      readOnly: true,
    });
    expect(call.sessionId).toBeUndefined();
  }
  expect(calls[3].prompt).not.toContain('测试建议');
  expect(run.finalHash).toBe(hashText('# 第2章\n\n前缀再修改后缀'));
  expect(run.steps[1].reviewedHash).toBe(run.steps[0].hash);
  expect(run.steps[3].reviewedHash).toBe(run.finalHash);
  expect(run.steps[3].comparison?.adopt).toBe(true);
  expect(run.steps[0].copy).not.toBe(run.steps[2].copy);
  expect(run.steps[3].copy).toBe(run.steps[2].copy);
  expect(run.steps[0].copyFolder).not.toBe(run.steps[3].copyFolder);
  expect(run.steps.every((s) => s.task.usage?.outputTokens === 5)).toBe(true);
});
it.each([opening, local])('复核两稿不把软件存档的章题算进作者的交付，保留正文与作者材料 %s', async source => {
  const { calls, launch } = await fixture((n) =>
    ['初稿。', review, '另稿。', vote('L1', 'R1')][n-1],
    source.replace('写第一章。', '只交正文。') + (source === opening ? '\n【资料】原资料有 # 第一章 这句话。' : '')
  );
  const a = await launch('B');
  expect(a.state, a.problem).toBe('completed');
  const last = a.steps.at(-1)!;
  const header = source === opening ? '# 第一章' : '# 第2章';
  for (const s of [a.steps[0], a.steps[2]]) {
    expect(s.text).toMatch(new RegExp('^'+header+'\n\n'));
    expect(s.hash).toBe(hashText(s.text!));
  }
  const final = calls[3].prompt;
  expect(final).not.toMatch(/^# 第.+章$/m);
  expect(final).toContain('〔L1〕');
  expect(final).toContain('〔R1〕');
  expect(final).toContain(source===opening ? '原资料有 # 第一章 这句话。' : '前缀原文后缀');
  expect(last.task.promptVersion).toBe('choose-3');
  expect(last.reviewedHash).toBe(a.finalHash);
});
it('只去掉约定的存档框，保留原稿自带的标题、选段和补读，框或资料不符时中止', async () => {
  const { comparisonPages, rawMaterials } = await import('../electron/main/study/manuscript');
  const { parseBriefs, studyChapter } = await import('../src/shared/writing-study');
  const [b] = parseBriefs(local.replace('【原稿】', '【原稿】## 自题\n'));
  const saved = studyChapter(b).text;
  const proposed = saved.replace('原文', '新句');
  const context = rawMaterials(b) + '\n\n补读\n# 第2章\n\n不是文件头';
  const pages = comparisonPages(b, saved, proposed, context);
  expect(pages.original).toBe(b.manuscript);
  expect(pages.trial).toBe('## 自题\n前缀新句后缀');
  expect(pages.materials).toContain('当前原稿\n## 自题\n前缀原文后缀\n\n原稿中只许改的选段\n原文');
  expect(pages.materials).toMatch(/补读\n# 第2章\n\n不是文件头$/);
  expect(() => comparisonPages(b, saved, b.manuscript, context)).toThrow();
  expect(() => comparisonPages(b, saved, proposed, '改了' + context)).toThrow();
});
it('只引存档章题不能作为复核过稿的依据', async () => {
  const { launch } = await fixture(n=>['原句。',review,'改句。',vote('# 第一章','R1')][n-1], opening);
  const a = await launch('B');
  expect(a.state).toBe('failed');
  expect(a.problem).toContain('引文');
  expect(a.steps.at(-1)?.comparison).toBeUndefined();
});
it('引文错误不授奖，重试复用初稿、审读与试改，不再生成一遍', async () => {
  const { calls, launch } = await fixture(
    (n) => ['初稿', review, '修改', vote('虚构', '原文'), vote('前缀', '前缀', 'tie')][n - 1],
    intent
  );
  const original = await launch('B');
  expect(original.state).toBe('failed');
  expect(original.steps[3].task.usage?.inputTokens).toBe(4);
  const run = await launch('B', true);
  expect(run.state, run.problem).toBe('completed');
  expect(calls).toHaveLength(5);
  expect(calls[4].prompt).toBe(calls[3].prompt);
  expect(run.steps.filter((s) => s.inherited)).toHaveLength(3);
  expect(run.finalHash).toBe(original.steps[0].hash);
  expect(run.steps[0].text).toBe('# 第2章\n\n前缀原文后缀\n\n初稿');
  expect(run.steps[2].text).toBe('# 第2章\n\n前缀原文后缀\n\n修改');
});
it('可不改，只有原稿的有效审读，没有虚构复查', async () => {
  const { calls, launch } = await fixture((n) =>
    n === 1 ? '原文' : JSON.stringify({ revise: false, reading: '合适' })
  );
  const run = await launch('B');
  expect(run.state).toBe('completed');
  expect(calls).toHaveLength(2);
  expect(run.finalHash).toBe(run.steps[1].reviewedHash);
});
it.each([true, false])('随机交换后仍然只接受有明确收益且无风险的修改 %s', (flip) => {
  const check = revisionChoice('初', '改', '原始资料', flip);
  const pos = flip ? 'left' : 'right';
  const v = (choice: string, risk = '') => vote(flip ? '改' : '初', flip ? '初' : '改', choice, risk);
  expect(check.parse(v(pos)).adopt).toBe(true);
  expect(check.parse(v(pos, '遗漏')).adopt).toBe(false);
  for (const x of ['mixed', 'tie', 'neither', flip ? 'right' : 'left'])
    expect(check.parse(v(x)).adopt).toBe(false);
  expect(() => check.parse(vote('缺', '失'))).toThrow();
});

it.each([false,true])('长篇查找已结束但正文没回来时，两次启动均有存档。先等查找 %s',async delayed=>{
  const prompt = '【试写】X 试读\n【要求】往下写\n' + Array.from({length:51},(_,i)=>
    '【前文】'+(i===1?'提到小巷。':'今天。')+'日常'.repeat(260)).join('\n');
  let found!:(s:string)=>void, draft!:(s:string)=>void;
  const result='{"terms":["小巷"],"chapters":[2],"order":"first"}';
  const lookup=new Promise<string>(resolve=>{found=resolve;});
  const writing=new Promise<string>(resolve=>{draft=resolve;});
  const {base,id,calls,service,launch}=await fixture(n=>n===1?(delayed?lookup:result):writing,prompt);
  const running=launch('D');
  const stored=async()=>JSON.parse(await readFile(path.join(base,id+'.json'),'utf8')).items[0].attempts[0];
  try{
    if(delayed) {
      await vi.waitFor(async()=>expect((await stored()).stage).toBe('正在查找前文'),{timeout:3000});
      expect(calls).toHaveLength(1);
      expect((await stored()).steps[0].task.calls).toHaveLength(1);
      found(result);
    }
    await vi.waitFor(async()=>expect((await stored()).stage).toBe('已查前文，正在写作'),{timeout:3000});
    const step=(await stored()).steps[0];
    expect(step.task).toMatchObject({state:'running',usage:{inputTokens:4,outputTokens:5},
      calls:[{phase:'查找前文',metered:true,usage:{inputTokens:4,outputTokens:5}},{phase:'写作交付',metered:false}],
      historyReading:{requestHash:hashText(calls[0].prompt),terms:['小巷']}});
    expect(step.task.promptDigest).toBe(hashText(calls[1].prompt));
    expect(step.task.calls[1].endedAt).toBeUndefined();
    expect(step.text).toBeUndefined();
    expect((await service.state()).book!.items[0].attempts[0].steps[0].task).toEqual(step.task);
  } finally {
    found(result);
    draft('{"action":"write","text":"测试正文。"}');
    await running;
  }
  expect(calls).toHaveLength(2);
  const done=await stored();
  expect(done.state).toBe('completed');
  expect(done.steps[0].task.usage).toMatchObject({inputTokens:8,outputTokens:10});
  expect(done.steps[0].task.calls[1].metered).toBe(true);
  expect(done.steps[0].task.calls[1].usage).toMatchObject({inputTokens:4,outputTokens:5});
});

it('同一长篇原件，双方都有一次点选前文的机会，并可另测关闭主动检索的初稿', async () => {
  const history = Array.from(
    { length: 51 },
    (_, i) =>
      '【前文】' +
      (i === 1 ? '远处特写甲。' : i === 50 ? '停笔处乙。' : '材料' + (i + 1) + '。') +
      '日常'.repeat(260)
  ).join('\n');
  const prompt = '【试写】X 长篇\n【要求】往下写\n【资料】共同设定原文。\n' + history;
  const b = await fixture(
    (n) =>
      [
        '{"terms":["远处特写"],"chapters":[2],"order":"first"}',
        '通用测试结果。',
        '{"revise":false,"reading":"保留。"}',
      ][n - 1],
    prompt
  );
  const d = await fixture(
    (_, question) =>
      question.includes('这里只点要看的内容')
        ? '{"terms":["远处特写"],"chapters":[2],"order":"first"}'
        : '{"action":"write","text":"写作测试结果。"}',
    prompt
  );
  const runB = await b.launch('B');
  const runD = await d.launch('D');
  expect(runB.state, runB.problem).toBe('completed');
  expect(runD.state, runD.problem).toBe('completed');
  expect(b.calls).toHaveLength(3);
  expect(d.calls).toHaveLength(2);
  for (const calls of [b.calls, d.calls]) {
    expect(calls[0].prompt).toContain('1–51');
    expect(calls[1].prompt).toContain('共同设定原文');
    expect(calls[1].prompt).toContain('远处特写甲');
    expect(calls[1].prompt).toContain('停笔处乙');
  }
  expect(runB.steps[0].task.promptVersion).toBe('read-2');
  expect(runD.steps[0].task.promptVersion).toMatch(/\/read-2$/);
  expect(runB.steps[0].task.historyReading?.pages).toEqual(runD.steps[0].task.historyReading?.pages);
  const ablation = await d.launch('noLookup');
  expect(ablation.state, ablation.problem).toBe('completed');
  expect(d.calls).toHaveLength(3);
  expect(d.calls[2].prompt).not.toContain('远处特写甲');
}, 20000);

it('两组共享确认过的写法和原句。删除一项记忆的对照仍保留其余材料，隔离副本互不继承', async () => {
  const brief =
    '【试写】X 书名\n【要求】写程雪取物\n【本书偏好】让动作带出人物的迟疑。\n【前文】钥匙落在小仓库了。\n【原句记录】1｜知情范围｜程雪｜当晚｜程雪｜小田\n钥匙落在小仓库了。\n仓管只告诉了一个人。';
  const d = await fixture(() => JSON.stringify({ action: 'write', text: '测试交稿。' }), brief);
  for (const method of ['D', 'noPreference', 'noMemory'] as const) {
    const result = await d.launch(method);
    expect(result.state, result.problem).toBe('completed');
  }
  const b = await fixture((n) => (n === 1 ? '通用交稿。' : '{"revise":false,"reading":"保留"}'), brief);
  expect((await b.launch('B')).state).toBe('completed');
  for (const call of [...b.calls, d.calls[0]]) {
    expect(call.prompt).toContain('动作带出人物的迟疑');
    expect(call.prompt).toContain('只告诉了一个人');
    expect(call.prompt).toContain('此时不知情 · 小田');
  }
  expect(d.calls[1].prompt).not.toContain('动作带出人物的迟疑');
  expect(d.calls[1].prompt).toContain('此时不知情 · 小田');
  expect(d.calls[2].prompt).toContain('动作带出人物的迟疑');
  expect(d.calls[2].prompt).not.toContain('只告诉了一个人');
  for (const c of d.calls) expect(c.prompt).toContain('钥匙落在小仓库了。');
});

const firstDraft = JSON.stringify({ action: 'write', text: '改句。' });
const opinion = {
  kind: 'reading',
  quote: '改句。',
  evidence: '',
  impact: '卡顿',
  cause: '用词不当',
  direction: '调整',
};
const report = (issues: unknown[] = [], keep = '改句。') =>
  JSON.stringify({ reading: '阅读体验', keep, why: '原因', issues });

const serialSelf = ['【连载】分线', opening, '【试写】Y 续章', '【要求】写第二章。', '【资料】背景甲'].join('\n');
it('本书偏好可留到自修才看，其他材料、定稿和下章用法不变', async () => {
  const { serialRun } = await import('../src/shared/study-batches');
  const preference = '想听出她俩的年纪。';
  const source = serialSelf.replace(opening, opening + '\n【资料】背景乙\n【本书偏好】' + preference);
  const reply = (n: number) => ['旧句。', '改句。', report(), '再来。', '沿用这章', report([], '再来。')][n - 1];
  const early = await fixture(reply, source);
  const late = await fixture(reply, source);
  const silent = await fixture(reply, source.replace('\n【本书偏好】' + preference, ''));
  for (const d of [early, late, silent]) {
    const method = d === late ? 'laterPreference' : 'wholeSelf';
    const before = (await d.service.state()).book!;
    expect(serialRun(before, method, 'mock', 'medium').choices.map(x => x.maximum)).toEqual([3, 6]);
    await d.service.start({ id: d.id, method, observer: true, model: 'mock', effort: 'medium', numbers: ['X','Y'] });
    await d.service.idle();
    const [x, y] = (await d.service.state()).book!.items.map(i => i.attempts[0]);
    expect(x.state, x.problem).toBe('completed');
    expect(y.state, y.problem).toBe('completed');
    expect(y.priorChapters).toEqual([{ number: 'X', method, attempt: x.id, hash: x.finalHash }]);
    expect(x.steps[2].reviewedHash).toBe(x.steps[1].hash);
    expect(x.steps[0].task.promptVersion).toBe(d === late ? 'serial-late-preference-1' : 'serial-whole-1');
    expect(d.calls).toHaveLength(6);
    for (const c of d.calls.slice(3)) expect(c.prompt).toContain('改句。');
  }
  expect(early.calls[0].prompt).toContain(preference);
  expect(late.calls[0].prompt).not.toContain(preference);
  expect(late.calls[0].prompt).toContain('背景乙');
  expect(late.calls[0].prompt).toEqual(silent.calls[0].prompt);
  expect(late.calls.slice(1).map(c => c.prompt)).toEqual(early.calls.slice(1).map(c => c.prompt));
  expect(late.calls.map(c => c.prompt.includes(preference))).toEqual([false, true, true, false, false, false]);
});

it('迟给偏好时重试仍用既有初稿，仅重发缺失的自修请求和试读', async () => {
  const source = serialSelf.replace(opening, opening + '\n【本书偏好】请读出年纪。');
  const { launch, calls } = await fixture(n => ['旧句。', '沿用这章，另附说明', '改句。', report()][n-1], source);
  const x = await launch('laterPreference');
  expect(x.state).toBe('failed');
  const y = await launch('laterPreference', true);
  expect(y.state, y.problem).toBe('completed');
  expect(y.steps[0].inherited).toBe(x.steps[0].task.id);
  expect(calls).toHaveLength(4);
  expect(calls[0].prompt).not.toContain('请读出年纪');
  expect(calls[1].prompt).toContain('请读出年纪');
  expect(calls[1].prompt).toEqual(calls[2].prompt);
});

it('沿用说明不能误作小说定稿，重试仍是同一初稿', async () => {
  const { launch, calls } = await fixture(n => ['旧句。', '沿用这章。\n我认为应该保留。', '沿用这章。', report([], '旧句。')][n-1], serialSelf);
  const a = await launch('wholeSelf');
  expect(a.state).toBe('failed');
  expect(a.finalHash).toBeUndefined();
  const b = await launch('wholeSelf',true);
  expect(b.state,b.problem).toBe('completed');
  expect(b.finalHash).toBe(a.steps[0].hash);
  expect(calls).toHaveLength(4);
});
it('分线通读只沿用核实过的同组定稿，试读不改写，保留两份原件', async () => {
  const { serialRun } = await import('../src/shared/study-batches');
  const { service, calls, id, base } = await fixture(n => [
    '旧句。', '改句。', report([opinion]), '再来。', '沿用这章', report([], '再来。'),
  ][n - 1], serialSelf);
  const order = { id, method: 'wholeSelf', observer: true, model: 'mock', effort: 'medium', numbers: ['X','Y'] } as const;
  expect(serialRun((await service.state()).book!, 'wholeSelf','mock','medium').choices.map(x=>x.maximum)).toEqual([3,6]);
  await service.start({ ...order, numbers: [...order.numbers] });
  await service.idle();
  const [x,y] = (await service.state()).book!.items.map(i => i.attempts[0]);
  expect(x.state, x.problem).toBe('completed');
  expect(y.state, y.problem).toBe('completed');
  expect(calls).toHaveLength(6);
  expect(x.steps[2]).toMatchObject({ reviewedHash: x.finalHash, issues: { accepted: 0, total: 1 } });
  expect(x.steps[2].explanation).toContain('仅记录意见');
  expect(x.steps[2].explanation).not.toContain('送一次试改');
  expect(x.steps[0].hash).not.toBe(x.finalHash);
  expect(x.steps[1].hash).toBe(x.finalHash);
  expect(y.steps[0].hash).toBe(y.finalHash);
  expect(y.steps[1].hash).toBe(y.finalHash);
  expect(y.steps[1].copy).not.toBe(y.steps[0].copy);
  expect(y.priorChapters).toEqual([{ number:'X',method:'wholeSelf',attempt:x.id,hash:x.finalHash }]);
  expect(calls[1].prompt).toContain('旧句。');
  expect(calls[2].prompt).not.toContain('旧句。');
  for (const call of calls.slice(3)) {
    expect(call.prompt).toContain('改句。');
    expect(call.prompt).toContain('背景甲');
    expect(call.prompt).not.toMatch(/旧句|用词不当|阅读体验/);
  }
  for (const step of x.steps.slice(0,2))
    expect(await readFile(path.join(base,'copies',step.copyFolder!,'manuscript/第一章.md'),'utf8')).toBe(step.text);
});

it('分线通读重试只读缺失的定稿试读，已交付的初稿和定稿都不得重写', async () => {
  const { launch, calls } = await fixture(n => ['旧句。', '改句。', report([], '旧句。'), report()][n-1], serialSelf);
  const x = await launch('wholeSelf');
  expect(x.state).toBe('failed');
  expect(x.problem).toContain('试读摘句');
  expect(x.steps[2].reviewedHash).toBeUndefined();
  const y = await launch('wholeSelf', true);
  expect(y.state, y.problem).toBe('completed');
  expect(y.finalHash).toBe(x.finalHash);
  expect(y.steps[2].reviewedHash).toBe(x.finalHash);
  expect(y.steps.slice(0,2).map(s=>s.inherited)).toEqual(x.steps.slice(0,2).map(s=>s.task.id));
  expect(calls).toHaveLength(4);
  expect(calls[3].prompt).toEqual(calls[2].prompt);
  await expect(launch('wholeSelf', true)).rejects.toThrow();
});

it.each([0,1])('分线通读发现第 %i 份稿被替换，保留失败且不重试', async index => {
  const { launch, base, calls } = await fixture(n => ['旧句。','改句。','?'][n-1], serialSelf);
  const x = await launch('wholeSelf');
  await writeFile(path.join(base,'copies',x.steps[index].copyFolder!,'manuscript/第一章.md'),'换过的稿件。');
  const y = await launch('wholeSelf',true);
  expect(y.state).toBe('failed');
  expect(y.problem).toContain('副本');
  expect(calls).toHaveLength(3);
});

it('整读保留八万字符以前的原文，超过明示上限时不裁切', async () => {
  const { wholeMaterials, rawMaterials } = await import('../electron/main/study/manuscript');
  const { parseBriefs } = await import('../src/shared/writing-study');
  const b = parseBriefs(serialSelf)[1];
  b.history = ['第一天。', '旧事'.repeat(40200)];
  expect(rawMaterials(b)).not.toContain('第一天。');
  expect(wholeMaterials(b)).toContain('前文 1\n第一天。');
  b.history.push('其余'.repeat(71000));
  expect(()=>wholeMaterials(b)).toThrow('22 万');
});

it.each(['wholeSelf','laterPreference'] as const)('独立题、共同前史和分段不能混入整读 %s', async method => {
  for (const input of [opening, serialSelf.replace('分线','共同前史 1'), serialSelf]) {
    const { service, calls, id } = await fixture(()=>'',input);
    await expect(service.start({ id, method, observer:true, model:'mock', effort:'medium',
      numbers:['X'], splitDelivery: input === serialSelf })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  }
});

it('界面明确确认后整组保留两版，核对原件与同一初稿，保留失败，原版只读且不能再次封存', async () => {
  const { baselineManifest } = await import('../src/shared/writing-study');
  const { pairOf, readingPasses } = await import('../src/shared/study-reading');
  const { launch, id, service, calls, base } = await fixture((n) =>
    ['', firstDraft, report(), JSON.stringify({ action: 'write', text: '另文。' }), report([], '另文。')][n - 1]);
  expect((await launch('D')).state).toBe('failed');
  const old = await launch('D', true);
  expect(baselineManifest((await service.state()).book!)).toBeUndefined();
  expect((await launch('E')).state).toBe('completed');
  const book = (await service.state()).book!;
  const raw = await readFile(path.join(base, id + '.json'), 'utf8');
  const manifest = baselineManifest(book)!;
  expect(manifest).toHaveLength(1);
  await expect(service.freeze(id, [])).rejects.toThrow();
  const result = await service.freeze(id, manifest);
  expect(calls).toHaveLength(3);
  expect(result.book!.items[0].attempts.map(x => x.method)).toEqual(['C', 'C', 'frozenFinal']);
  expect(result.book!.items[0].attempts[0].state).toBe('failed');
  expect(result.available).not.toContain('frozenFinal');
  expect(result.available).not.toContain('C');
  expect(result.book!.frozen?.digest).toBe(hashText(raw));
  const snap = path.join(base, id + '-' + hashText(raw) + '.edition');
  expect(await readFile(snap, 'utf8')).toBe(raw);
  await expect(service.freeze(id, manifest)).rejects.toThrow();
  expect((await launch('D')).state).toBe('completed');
  const newer = await launch('E');
  expect(newer.state, newer.problem).toBe('completed');
  const row = (await service.state()).book!.items[0];
  expect(pairOf(row, 'edition')?.map(p => p.hash)).toEqual([old.finalHash, newer.finalHash]);
  expect(newer.finalHash).not.toBe(old.finalHash);
  expect(readingPasses('edition')).toBe(2);
  const updated = JSON.parse(await readFile(path.join(base, id + '.json'), 'utf8'));
  updated.items[0].attempts[0].problem = '改过记录';
  await writeFile(path.join(base, id + '.json'), JSON.stringify(updated));
  await expect(service.state(id)).rejects.toThrow();
});

it('旧条件已经过对读、稿件来源有变或副本损坏，整组不作改动', async () => {
  const { baselineManifest } = await import('../src/shared/writing-study');
  const { launch, id, service, base } = await fixture(n => n === 1 ? firstDraft : report());
  await launch('D');
  await launch('E');
  const book = (await service.state()).book!;
  const manifest = baselineManifest(book)!;
  const item = book.items[0];
  item.judgments = [{} as never];
  expect(baselineManifest(book)).toBeUndefined();
  delete item.judgments;
  const first = item.attempts[1].steps[0];
  first.inherited = 'changed';
  expect(baselineManifest(book)).toBeUndefined();
  await writeFile(path.join(base, 'copies', first.copyFolder!, 'manuscript', '第2章.md'), '损坏');
  await expect(service.freeze(id, manifest)).rejects.toThrow(/副本/);
  expect((await service.state()).book!.frozen).toBeUndefined();
});

it.each(['通过', '拦截', '未改'] as const)('通读自修只用同一初稿与授权资料，两次内读回对应版本 · %s', async (result) => {
  const { pairOf, sampleOf } = await import('../src/shared/study-reading');
  const { calls, launch, service, id } = await fixture((n, prompt) => {
    if (n === 1) return firstDraft;
    if (n === 2) return report([opinion]).replace('阅读体验', '普通审改专属读感');
    if (n === 3) return '改句。';
    if (n === 4) return result === '未改' ? '改句。' : '另文。';
    if (result === '未改') return report([opinion]);
    const newerLeft = prompt.indexOf('另文。') < prompt.indexOf('改句。');
    const risk = result === '拦截' ? '时间可疑' : '';
    return newerLeft ? vote('另文。', '改句。', 'left', risk) : vote('改句。', '另文。', 'right', risk);
  });
  await expect(launch('freeEdit')).rejects.toThrow('相同模型');
  const draft = await launch('D');
  const regular = await launch('E');
  expect(regular.state, regular.problem).toBe('completed');
  expect(calls).toHaveLength(3);
  const done = await launch('freeEdit');
  expect(done.state, done.problem).toBe('completed');
  expect(done.steps[0]).toMatchObject({ hash: draft.finalHash, inherited: draft.steps[0].task.id });
  expect(new Set([draft, regular, done].map((a) => a.steps[0].copy)).size).toBe(3);
  expect(done.steps[1].text).toBe('# 第2章\n\n前缀' + (result === '未改' ? '改句。' : '另文。') + '后缀');
  expect(calls).toHaveLength(5);
  expect(new Set(calls.map((x) => x.root)).size).toBe(5);
  expect(calls[3].prompt).toContain('通读、自查');
  for (const entry of calls.slice(3)) {
    expect(entry.prompt).toContain('外部资料甲');
    expect(entry.prompt).toContain('前文乙');
    expect(entry.prompt).not.toMatch(/用词不当|测试建议|写作与审改|通读自修|普通审改专属读感/);
  }
  expect(done.steps[2].reviewedHash).toBe(done.finalHash);
  expect(done.finalHash).toBe(result === '通过' ? done.steps[1].hash : draft.finalHash);
  expect(!!done.steps[2].comparison).toBe(result !== '未改');
  expect(done.steps[2].task.role).toBe(result === '未改' ? 'observer' : 'editor');
  const row = (await service.state(id)).book!.items[0];
  expect(pairOf(row, 'editPath')?.map((x) => x.hash)).toEqual([regular.finalHash, done.finalHash]);
  expect(sampleOf(row, 'freeTrial')?.hash).toBe(done.steps[1].hash);
  const changed = row.attempts.at(-1)!;
  changed.steps[2].reviewedHash = 'wrong';
  expect(pairOf(row, 'editPath')).toBeUndefined();
  changed.steps[2].reviewedHash = done.finalHash;
  changed.steps[0].inherited = 'wrong';
  expect(pairOf(row, 'editPath')).toBeUndefined();
  expect(pairOf(row, 'freeInitial')).toBeUndefined();
  await expect(launch('freeEdit', true)).rejects.toThrow('重抽');
});

it.each(['试改', '不改', '存疑', '原句在范围外'])('试笔必须从同一助手初稿另存，编辑的信不进两稿复核 · %s', async state => {
  const { pairOf, sampleOf, readingPasses } = await import('../src/shared/study-reading');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { calls, launch, service, id } = await fixture((n, prompt) => {
    if (n === 1) return firstDraft;
    if (n === 2) return report();
    if (n === 3) return '改句。';
    if (n === 4) return report();
    if (n === 5) return JSON.stringify({ reading: '那一下还没看到', anchor: state === '原句在范围外' ? '前缀' : '改句。', sample: '单写一笔。' });
    if (n === 6) return state === '不改' ? '改句。' : '再看一眼。';
    const risk = state === '存疑' ? '关系有疑问' : '';
    return prompt.indexOf('再看一眼。') < prompt.indexOf('改句。')
      ? vote('再看一眼。', '改句。', 'left', risk) : vote('改句。', '再看一眼。', 'right', risk);
  });
  const plan = async () => batchPlan((await service.state(id)).book!, 'sketch', 'mock', 'medium');
  await expect(plan()).rejects.toThrow('初稿');
  await expect(launch('sketchEdit')).rejects.toThrow('相同模型');
  const first = await launch('D');
  await launch('E');
  await launch('freeEdit');
  expect((await plan()).maximum).toBe(3);
  const done = await launch('sketchEdit');
  expect(done.state, done.problem).toBe('completed');
  expect(done.steps[0]).toMatchObject({ hash: first.finalHash, inherited: first.steps[0].task.id });
  expect(done.steps[0].copy).not.toBe(first.steps[0].copy);
  expect(done.steps[1].reviewedHash).toBe(first.finalHash);
  expect(calls).toHaveLength(state === '不改' ? 6 : 7);
  expect(calls[4].prompt).toContain('外部资料甲');
  expect(calls[5].prompt).toContain('全章实计 6 个汉字');
  expect(calls[5].prompt.includes('单写一笔')).toBe(state !== '原句在范围外');
  expect(done.steps[2].text).toBe('# 第2章\n\n前缀' + (state === '不改' ? '改句。' : '再看一眼。') + '后缀');
  if (state !== '不改') {
    expect(calls[6].prompt).not.toMatch(/单写一笔|那一下还没看到|试笔/);
    expect(done.steps[3].reviewedHash).toBe(done.finalHash);
  }
  expect(done.finalHash).toBe(['不改', '存疑'].includes(state) ? first.finalHash : done.steps[2].hash);
  const item = (await service.state(id)).book!.items[0];
  expect((await plan()).jobs).toHaveLength(0);
  for (const key of ['sketchPath', 'sketchFree'] as const) {
    expect(pairOf(item, key)?.[1].hash).toBe(done.finalHash);
    expect(readingPasses(key)).toBe(2);
  }
  expect(readingPasses('sketchMain')).toBe(2);
  item.attempts.at(-1)!.steps[0].inherited = 'other';
  expect(sampleOf(item, 'sketchEdit')).toBeUndefined();
  await expect(launch('sketchEdit', true)).rejects.toThrow('重抽');
});

it('通读自修预览按题交错，同稿与定稿换序、初稿单读，连载分线不能借用另一条线', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { readingPasses } = await import('../src/shared/study-reading');
  const { service, id } = await fixture(() => '', [1, 2, 3, 4].map(n => '【试写】' + n + ' 题\n【要求】写。').join('\n'));
  const book = (await service.state(id)).book!;
  const plan = batchPlan(book, 'editExperiment', 'mock', 'medium');
  expect(plan.maximum).toBe(40);
  expect(plan.manifest.slice(0, 8).map((x) => x.split('/').at(-1))).toEqual(['B','D','E','freeEdit','D','freeEdit','E','B']);
  expect(readingPasses('editPath') + readingPasses('freeMain') + readingPasses('freeInitial')).toBe(5);
  expect(readingPasses('freeCandidate')).toBe(1);
  book.items[0].brief.series = { chapter: 1, common: 0 };
  expect(() => batchPlan(book, 'editExperiment', 'mock', 'medium')).toThrow('连载');
});

it.each(['freeSwapped', 'freeInitial'] as const)('同一初稿自修前后，事先选择的阅读次数不能事后更改 · %s', async pairing => {
  const { pairingLabel, pairOf } = await import('../src/shared/study-reading');
  const { service, id, calls, launch, base } = await fixture((n,prompt) => {
    if (n === 1) return firstDraft;
    if (n === 2) return '另文。';
    if (n === 3) return prompt.indexOf('另文。') < prompt.indexOf('改句。')
      ? vote('另文。', '改句。') : vote('改句。', '另文。', 'right');
    return decision(prompt);
  });
  const draft = await launch('D');
  const final = await launch('freeEdit');
  expect(draft.finalHash).not.toEqual(final.finalHash);
  const order = { id, model: 'mock', effort: 'medium' as const, numbers: ['X'], pairing };
  const other = pairing === 'freeSwapped' ? 'freeInitial' : 'freeSwapped';
  expect(pairingLabel('freeSwapped')).toContain('换序');
  expect(pairingLabel(pairing)).not.toEqual(pairingLabel(other));
  await service.judge(order);
  await service.idle();
  const row = (await new Notebooks(base).get(id)).items[0];
  const result = row.judgments![0];
  const count = pairing === 'freeSwapped' ? 2 : 1;
  expect(result.state, result.problem).toBe('completed');
  expect(result.sourceHashes).toEqual([draft.finalHash, final.finalHash]);
  expect(new Set(result.readings.map(r => r.side)).size).toBe(count);
  expect(pairOf(row, other)).toBeDefined(); // Personal reading is always available.
  const { checkJudgments } = await import('../electron/main/study/judgment');
  expect(() => checkJudgments({ ...row, judgments: [result, { ...result, pairing: other }] })).toThrow(/记录/);
  await expect(service.judge({ ...order, pairing: other })).rejects.toThrow(/次数/);
  await expect(service.judge({ ...order, pairing: other, retry: true })).rejects.toThrow(/次数/);
  expect(calls).toHaveLength(3 + count);
});

it('通读自修复核中断不重写，两次取舍核对的是同一份候选', async () => {
  const { calls, launch } = await fixture((n) => [firstDraft, '另文。', '', vote('前缀', '前缀', 'tie')][n - 1]);
  const original = await launch('D');
  const failure = await launch('freeEdit');
  expect(failure.state).toBe('failed');
  const completed = await launch('freeEdit', true);
  expect(completed.state, completed.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(calls[3].prompt).toBe(calls[2].prompt);
  expect(completed.steps[1].inherited).toBe(failure.steps[1].task.id);
  expect(completed.steps[1].hash).toBe(failure.steps[1].hash);
  expect(completed.finalHash).toBe(original.finalHash);
  expect(completed.steps[2].reviewedHash).toBe(original.finalHash);
});

it.each(['distinct','same','bad'])('单章试读 %s 与两稿比较隔离，分开核对存稿、引文、首次失败和实耗',async mode=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const review='{"revise":false,"reading":"普通组专属读感"}';
  const {service,base,id,calls}=await fixture((n,prompt)=>{
    if(n<=4)return [mode==='same'?'改句。':'别句。',review,firstDraft,report()][n-1];
    return JSON.stringify({
      quote:mode==='bad'?'资料甲':prompt.includes('别句。')?'别句。':'改句。',
      letter:'只看这一页。',readOn:'enough',follow:'drop',fatigue:'some',
    });
  });
  const book=async()=>(await service.state(id)).book!;
  const begin=async(name:'core'|'letters')=>{
    const current=await book();
    const {manifest,maximum}=batchPlan(current,name,'mock','medium');
    const order={id,name,model:'mock',effort:'medium' as const,observer:true as const,manifest,maximum};
    if(name==='letters'){
      expect(maximum).toBe(mode==='same'?1:2);
      await expect(service.combine({...order,manifest:manifest.map(t=>'x'+t)})).rejects.toThrow('重新预览');
      expect(()=>batchPlan(current,name,'another','medium')).toThrow('不一致');
    }
    await service.combine(order);
    await service.idle();
  };
  await begin('core');
  expect(calls).toHaveLength(4);
  await begin('letters');
  const row=(await book()).items[0];
  const sole=row.letters!;
  expect(sole).toHaveLength(mode==='distinct'?2:1);
  const remaining=batchPlan(await book(),'letters','mock','medium');
  expect(remaining.maximum).toBe(mode==='bad'?1:0);
  expect(row.judgments).toBeUndefined();
  for (const r of sole){
    expect(r.task.calls).toHaveLength(1);
    expect(r.hash).toBe(row.attempts.find(a=>a.method===r.source)!.finalHash);
    if(mode==='bad'){
      expect(r.problem).toContain('引文');
      expect(r.impression).toBeUndefined();
      expect(r.response).toContain('资料甲');
    } else expect(r.impression).toMatchObject({readOn:'enough',follow:'drop',fatigue:'some'});
  }
  expect(calls).toHaveLength(4+sole.length);
  for (const c of calls.slice(4)){
    expect(c.prompt).not.toMatch(/普通组专属读感|外部资料|题目|前文乙|改动文字|通用深写|只看这一页/);
    expect(c.prompt.includes('别句。')).not.toBe(c.prompt.includes('改句。'));
    expect(c).toMatchObject({isolateTools:true,readOnly:true,ignoreUserConfig:true,networkAccess:false});
  }
  const f=path.join(base,id+'.json');
  const data=JSON.parse(await readFile(f,'utf8'));
  const x=data.items[0].letters[0];
  if(mode==='bad')x.response+='篡改';
  else x.impression.readOn='next';
  await writeFile(f,JSON.stringify(data));
  await expect(new Notebooks(base).get(id)).rejects.toThrow('读后感');
});

it('通读自修与原审改、通用和初稿按同一预览完整盲读，不泄露来源', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { checkJudgments, prepareJudging } = await import('../electron/main/study/judgment');
  const restore = (p: string) =>
    p.replace(/(右稿全文\n[\s\S]*?)\n\n(左稿全文\n[\s\S]*?)\n\n核对材料\n/, '$2\n\n$1\n\n核对材料\n');
  const { service, id, calls } = await fixture((n, prompt) => {
    if (n <= 5) return ['改句。', '{"revise":false,"reading":"普通组专属读感"}', firstDraft, report(), '另文。'][n - 1];
    if (n === 6) return prompt.indexOf('另文。') < prompt.indexOf('改句。')
      ? vote('另文。', '改句。') : vote('改句。', '另文。', 'right');
    return decision(restore(prompt));
  });
  const batch = async (name: 'editExperiment' | 'editReadings' | 'positionReading', maximum: number) => {
    const plan = batchPlan((await service.state(id)).book!, name, 'mock', 'medium');
    expect(plan.maximum).toBe(maximum);
    await service.combine({ name, id, model: 'mock', effort: 'medium', observer: true, maximum, manifest: plan.manifest });
    await service.idle();
  };
  await batch('editExperiment', 10);
  const unjudged = (await service.state(id)).book!;
  expect(() => batchPlan(unjudged, 'positionReading', 'mock', 'medium')).toThrow('原两读');
  const req = { pairing: 'reverseFree', numbers: ['X'], id, model: 'mock', effort: 'medium', observer: true } as const;
  expect(() => prepareJudging(unjudged, { ...req, numbers: ['X'] })).toThrow('原两读');
  await batch('editReadings', 5);
  const row = (await service.state(id)).book!.items[0];
  expect(row.judgments?.map(j => [j.pairing, j.state, j.readings.length])).toEqual([
    ['editPath', 'completed', 2], ['freeMain', 'completed', 2], ['freeInitial', 'completed', 1],
  ]);
  expect(calls).toHaveLength(11);
  await batch('positionReading', 2);
  const diagnosed = (await service.state(id)).book!;
  const entries = diagnosed.items[0].judgments!;
  expect(entries.slice(0, 3)).toEqual(row.judgments);
  expect(entries[3]).toMatchObject({ pairing: 'reverseFree', firstSide: entries[1].firstSide, state: 'completed' });
  expect(entries[3].sourceHashes).toEqual(entries[1].sourceHashes);
  for (const [i, step] of entries[3].readings.entries()) {
    const prompt = calls[11 + i].prompt;
    expect(prompt.indexOf('右稿全文')).toBeLessThan(prompt.indexOf('左稿全文'));
    expect(restore(prompt)).toEqual(calls[8 + i].prompt);
    expect(step.vote).toEqual(entries[1].readings[i].vote);
    expect(step.task.promptVersion).toBe('paired-reader-5-right-first');
  }
  expect(batchPlan(diagnosed, 'positionReading', 'mock', 'medium').maximum).toBe(0);
  expect(() => prepareJudging(diagnosed, { ...req, numbers: ['X'], retry: true })).toThrow('重抽');
  entries[3].readings[0].task.promptVersion = 'paired-reader-5';
  expect(() => checkJudgments(diagnosed.items[0])).toThrow('评阅记录');
  const reread = (await service.state(id)).book!;
  reread.items[0].judgments!.at(-1)!.pairing = 'freeSwapped';
  expect(() => batchPlan(reread, 'editReadings', 'mock', 'medium')).toThrow(/阅读次数/);
  for (const turn of calls.slice(6)) {
    expect(turn.prompt).not.toMatch(/普通组专属读感|通读自修|通用深写|写作与审改|这条理由不会/);
    expect(turn.prompt).toContain('前文乙');
  }
});
it('按预览把试笔送给作者，三组定稿各换序两读，独立读者和复核都看不到试笔', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { service, id, calls } = await fixture((n, prompt) => {
    if (n <= 6) return ['改句。', '{"revise":false,"reading":"普通组专属读感"}', firstDraft, report(), '改句。', report()][n - 1];
    if (n === 7) return JSON.stringify({ reading: '读完停了好一会儿', anchor: '改句。', sample: '未入选的细部。' });
    if (n === 8) return '另文。';
    if (n === 9) return prompt.indexOf('另文。') < prompt.indexOf('改句。')
      ? vote('另文。', '改句。') : vote('改句。', '另文。', 'right');
    return decision(prompt);
  });
  const run = async (name: 'editExperiment' | 'sketch' | 'sketchReadings', maximum: number) => {
    const plan = batchPlan((await service.state(id)).book!, name, 'mock', 'medium');
    expect(plan.maximum).toBe(maximum);
    await service.combine({ name, id, model: 'mock', effort: 'medium', observer: true, maximum, manifest: plan.manifest });
    await service.idle();
  };
  await run('editExperiment', 10);
  await run('sketch', 3);
  await run('sketchReadings', 6);
  expect(calls).toHaveLength(15);
  expect(calls[7].prompt).toContain('未入选的细部');
  for (const turn of calls.slice(8)) {
    expect(turn.prompt).toContain('前文乙');
    expect(turn.prompt).not.toMatch(/普通组专属读感|通读自修|试笔|未入选的细部|读完停了好一会儿|这条理由不会/);
  }
  const row = (await service.state(id)).book!.items[0];
  expect(row.judgments?.map(j => [j.pairing, j.state, j.readings.length])).toEqual([
    ['sketchFree', 'completed', 2], ['sketchPath', 'completed', 2], ['sketchMain', 'completed', 2],
  ]);
  for (const j of row.judgments!) expect(j.readings[0].side).not.toBe(j.readings[1].side);
});

it.each(['采用', '原文', '反向引句', '未核准'])('从读者的期待回头看全章 · %s', async mode => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { sampleOf, pairOf, readingPasses } = await import('../src/shared/study-reading');
  const { service, id, calls, launch } = await fixture((n, prompt) => {
    if (n === 1) return firstDraft;
    if (n === 2) return '改句。';
    if (n === 3) return report();
    if (n === 4) return JSON.stringify({
      before: mode === '反向引句' ? '后缀' : '前缀',
      after: mode === '反向引句' ? '前缀' : mode === '未核准' ? '外部资料甲' : '后缀',
      reading: '我想知道那句话后来算不算数。', option: '或许可以让他自己来问。',
    });
    if (n === 5) return mode === '原文' ? '改句。' : '他没问。';
    return prompt.indexOf('他没问。') < prompt.indexOf('改句。')
      ? vote('他没问。', '改句。') : vote('改句。', '他没问。', 'right');
  });
  const plan = async () => batchPlan((await service.state(id)).book!, 'arc', 'mock', 'medium');
  await expect(plan()).rejects.toThrow('初稿');
  const d = await launch('D');
  await launch('freeEdit');
  const {maximum, manifest} = await plan();
  expect(maximum).toBe(3);
  await service.combine({id, name:'arc', model:'mock', effort:'medium', observer:true, maximum, manifest});
  await service.idle();
  const row = (await service.state(id)).book!.items[0];
  const h = row.attempts.at(-1)!;
  expect(h.state, h.problem).toBe('completed');
  expect(h.steps[0].inherited).toBe(d.steps[0].task.id);
  expect(h.steps[1].reviewedHash).toBe(d.finalHash);
  expect(calls[3].prompt).toContain('前缀改句。后缀');
  expect(calls[3].prompt).toContain('前文乙');
  expect(calls[4].prompt).toContain('全章实计 6 个汉字');
  expect(calls[4].prompt.includes('或许可以让他自己来问')).toBe(['采用', '原文'].includes(mode));
  expect(h.steps[2].text).toBe('# 第2章\n\n前缀' + (mode === '原文' ? '改句。' : '他没问。') + '后缀');
  expect(calls).toHaveLength(mode === '原文' ? 5 : 6);
  if (mode !== '原文') expect(calls[5].prompt).not.toMatch(/来问|算不算数|读完全章来信/);
  expect(pairOf(row, 'arcFree')?.[1].hash).toBe(h.finalHash);
  expect((await plan()).jobs).toHaveLength(0);
  for (const key of ['arcFree', 'arcMain', 'arcSketch'] as const) expect(readingPasses(key)).toBe(2);
  h.steps[0].inherited = 'elsewhere';
  expect(sampleOf(row, 'arcEdit')).toBeUndefined();
  await expect(launch('arcEdit', true)).rejects.toThrow('重抽');
});

it('三组全章来信对照保留初稿与两遍次序，不把读者猜想带进选稿或评审', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { service, id, calls } = await fixture((n, prompt) => {
    if (n <= 6) return ['改句。', '{"revise":false,"reading":"普通组专属读感"}', firstDraft, report(), '改句。', report()][n - 1];
    if (n === 7) return JSON.stringify({ reading:'略过', anchor:'', sample:'' });
    if (n === 8) return '改句。';
    if (n === 9) return JSON.stringify({ before:'前缀', after:'后缀', reading:'先笑后听', option:'把窗子留下。' });
    if (n === 10) return '另文。';
    if (n === 11) return prompt.indexOf('另文。') < prompt.indexOf('改句。')
      ? vote('另文。', '改句。') : vote('改句。', '另文。', 'right');
    return decision(prompt);
  });
  for (const [name, maximum] of [['editExperiment', 10], ['sketch', 3], ['arc', 3], ['arcReadings', 6]] as const) {
    const plan = batchPlan((await service.state(id)).book!, name, 'mock', 'medium');
    expect(plan.maximum).toBe(maximum);
    await service.combine({id, name, model:'mock', effort:'medium', observer:true, maximum, manifest: plan.manifest});
    await service.idle();
  }
  expect(calls).toHaveLength(17);
  expect(calls[9].prompt).toContain('把窗子留下');
  for (const call of calls.slice(10)) expect(call.prompt).not.toMatch(/把窗子留下|先笑后听|全章来信|普通组专属读感/);
  const row = (await service.state(id)).book!.items[0];
  expect(row.judgments?.map(j => j.pairing)).toEqual(['arcFree','arcMain','arcSketch']);
  for (const j of row.judgments!) {
    expect(j.state).toBe('completed');
    expect(j.readings).toHaveLength(2);
    expect(j.readings[0].side).not.toBe(j.readings[1].side);
  }
});

it('审改复用同条件首次交稿，独立副本上试改并核对判断与最新保存版本', async () => {
  const { calls, launch } = await fixture((n, prompt) => {
    if (n === 1) return firstDraft;
    if (n === 2) return report([opinion]);
    if (n === 3) return '复句。';
    return prompt.indexOf('改句。') < prompt.indexOf('复句。')
      ? vote('改句。', '复句。', 'right')
      : vote('复句。', '改句。');
  });
  await expect(launch('E')).rejects.toThrow('相同模型');
  const draft = await launch('D');
  const done = await launch('E');
  expect(draft.state, draft.problem).toBe('completed');
  expect(done.state, done.problem).toBe('completed');
  expect(calls).toHaveLength(4);
  expect(done.steps[0]).toMatchObject({ hash: draft.finalHash, inherited: draft.steps[0].task.id });
  expect(done.steps[0].copy).not.toBe(draft.steps[0].copy);
  expect(done.steps[1]).toMatchObject({ reviewedHash: draft.finalHash, issues: { accepted: 1, total: 1 } });
  expect(done.steps[3]).toMatchObject({
    hash: done.finalHash,
    reviewedHash: done.finalHash,
    text: '# 第2章\n\n前缀复句。后缀',
  });
  expect(calls[1].prompt).toContain('外部资料甲');
  expect(calls[2].prompt).toContain('用词不当');
  expect(calls[3].prompt).not.toContain('用词不当');
});
it('两处相隔的章内旁证不随换行丢失，送一次试改，复核仍可因风险保留旧稿', async () => {
  const text = '甲处。\n\n改句。\n\n乙处。';
  const { launch, calls } = await fixture((n, prompt) => [
    JSON.stringify({ action: 'write', text }),
    report([{ ...opinion, kind: 'continuity', evidence: '甲处。\n乙处。' }], '甲处。'),
    text.replace('改句。', '复句。'),
    prompt.indexOf('改句。') < prompt.indexOf('复句。')
      ? vote('改句。', '复句。', 'right', '还有未解风险')
      : vote('复句。', '改句。', 'left', '还有未解风险'),
  ][n - 1], '【试写】X 测试\n【要求】新章。');
  const first = await launch('D');
  const edited = await launch('E');
  expect(edited.state, edited.problem).toBe('completed');
  expect(edited.steps[1].issues).toEqual({ accepted: 1, total: 1 });
  expect(calls[2].prompt).toContain('旁证 · 甲处。\n旁证 · 乙处。');
  expect(calls[3].prompt).not.toContain('用词不当');
  expect(calls).toHaveLength(4);
  expect(edited.finalHash).toBe(first.finalHash);
  expect(edited.steps[3].reviewedHash).toBe(first.finalHash);
});
it('新开篇只发送正文，不把作者的剧情计划交给试读者', async () => {
  const { calls, launch } = await fixture(
    (n) => (n === 1 ? firstDraft : report()),
    '【试写】X 题\n【要求】尚未公开的创作意图'
  );
  await launch('D');
  const done = await launch('E');
  expect(done.state, done.problem).toBe('completed');
  expect(calls[1].prompt).not.toContain('尚未公开');
  expect(calls).toHaveLength(2);
  expect(done.steps[1].reviewedHash).toBe(done.finalHash);
});
it.each([{ kind: 'uncertain' }, { kind: 'continuity' }, { evidence: '别的资料' }, { quote: '后缀' }])(
  '拿不准、没有旁证、范围外只留给作者 %o',
  async (modifier) => {
    const { calls, launch } = await fixture((n) =>
      n === 1 ? firstDraft : report([{ ...opinion, ...modifier }])
    );
    await launch('D');
    const result = await launch('E');
    expect(result.state, result.problem).toBe('completed');
    expect(result.steps[1].explanation).toContain('留给作者');
    expect(calls).toHaveLength(2);
  }
);
it('选段可以用本章另一处作旁证，试改仍只能动选段，保留现稿复核', async () => {
  const excerpt = '另有依据。';
  const { calls, launch } = await fixture(
    (n, prompt) =>
      [
        JSON.stringify({ action: 'write', text: excerpt + '改句。' }),
        report([{ ...opinion, kind: 'continuity', evidence: excerpt }]),
        excerpt + '复句。',
        prompt.indexOf('改句。') < prompt.indexOf('复句。')
          ? vote('改句。', '复句。', 'tie')
          : vote('复句。', '改句。', 'tie'),
      ][n - 1],
    local
  );
  const initial = await launch('D');
  const done = await launch('E');
  expect(done.steps[1].issues).toEqual({ accepted: 1, total: 1 });
  expect(calls[2].prompt).toContain('旁证 · ' + excerpt);
  expect(calls[2].prompt.endsWith(excerpt + '改句。')).toBe(true);
  expect(done.state, done.problem).toBe('completed');
  expect(done.steps[2].text).toContain('前缀' + excerpt + '复句。后缀');
  expect(done.finalHash).toBe(initial.finalHash);
  expect(done.steps[3].reviewedHash).toBe(done.finalHash);
});
it('没有核实到原句不能算已审阅', async () => {
  const { launch } = await fixture((n) => (n === 1 ? firstDraft : report([], '缺少')));
  await launch('D');
  const result = await launch('E');
  expect(result.state).toBe('failed');
  expect(result.steps[1].reviewedHash).toBeUndefined();
});
it('现场核对原稿，被外部修改时不发送旧版本', async () => {
  const { calls, launch, base } = await fixture(() => firstDraft);
  const d = await launch('D');
  await writeFile(path.join(base, 'copies', d.steps[0].copyFolder!, 'manuscript', '第2章.md'), '已更新');
  const result = await launch('E');
  expect(result.state).toBe('failed');
  expect(result.problem).toContain('副本不符');
  expect(calls).toHaveLength(1);
});

const pair = '\n【试写】X 甲\n【要求】开篇\n【试写】Y 乙\n【要求】接写';
const start = { observer: true, model: 'mock', effort: 'medium' as const, numbers: ['X', 'Y'] };
it('独立分段续写沿用收到的前段，只把合成稿交编辑，不能顶替同条件初稿', async()=>{
  const lead = '雨丝落在茶桌上。';
  const {service,id,calls,launch}=await fixture(n=>[lead,'',firstDraft,report()][n-1],nextDay);
  const failed=await launch('splitEdit');
  expect(failed.state).toBe('failed');
  expect(failed.steps[0]).toMatchObject({stage:'初稿前段',answer:lead});
  expect(failed.finalHash).toBeUndefined();
  const done=await launch('splitEdit',true);
  expect(done.state,done.problem).toBe('completed');
  expect(done.splitDelivery).toBe(true);
  expect(done.steps[0].inherited).toBe(failed.steps[0].task.id);
  const saved=done.steps.find(s=>s.stage==='初稿');
  expect(saved?.text).toContain(lead+'\n\n改句。');
  expect(done.finalHash).toBe(saved?.hash);
  expect(done.steps.at(-1)).toMatchObject({stage:'编辑与前文核对',reviewedHash:done.finalHash});
  for(const n of [0,2]) {
    expect(calls[n].prompt).toContain('最后一章。');
    expect(calls[n].prompt).toContain('作者本轮来意。');
  }
  expect(calls[3].prompt).toContain(lead);
  expect(calls[3].prompt).toContain('改句。');
  const {sampleOf}=await import('../src/shared/study-reading');
  const row=(await service.state()).book!.items[0];
  expect(sampleOf(row,'splitEdit')?.text).toBe(lead+'\n\n改句。');
  expect(sampleOf(row,'E')).toBeUndefined();
  row.attempts[1].steps[0].explanation='不是原来的前段。';
  expect(sampleOf(row,'splitEdit')).toBeUndefined();
  await expect(launch('splitEdit',true)).rejects.toThrow('重抽');
  await expect(launch('E')).rejects.toThrow('助手初稿');
  await expect(service.start({...start,id,numbers:['X'],method:'D',splitDelivery:true})).rejects.toThrow('分段');
  expect(calls).toHaveLength(4);
});
it('独立分段续写的整章已交付，复核中断时只补读，不另写任何一段',async()=>{
  const {launch,calls,service}=await fixture(n=>['小屋里没人。',firstDraft,'',report()][n-1],nextDay);
  const failed=await launch('splitEdit');
  expect(failed.state).toBe('failed');
  const retry=await launch('splitEdit',true);
  expect(retry.state,retry.problem).toBe('completed');
  expect(retry.steps[0].inherited).toBe(failed.steps[1].task.id);
  expect(retry.finalHash).toBe(failed.steps[1].hash);
  expect(calls).toHaveLength(4);
  const {sampleOf}=await import('../src/shared/study-reading');
  const row=(await service.state()).book!.items[0];
  expect(sampleOf(row,'splitEdit')?.hash).toBe(retry.finalHash);
  row.attempts[1].steps.at(-1)!.reviewedHash='别的版本';
  expect(sampleOf(row,'splitEdit')).toBeUndefined();
});
it('独立分段续写试改后最多五次请求，保存采用稿和对应的真实复核',async()=>{
  const {launch,calls,service}=await fixture((n,prompt)=>n<5
    ? ['东门没人。',firstDraft,report([opinion]),'另文。'][n-1]
    : prompt.indexOf('另文。') < prompt.indexOf('改句。') ? vote('另文。','改句。') : vote('改句。','另文。','right'),nextDay);
  const result=await launch('splitEdit');
  expect(result.state,result.problem).toBe('completed');
  expect(calls).toHaveLength(5);
  const {sampleOf}=await import('../src/shared/study-reading');
  const row=(await service.state()).book!.items[0];
  expect(result.steps.at(-1)?.reviewedHash).toBe(result.finalHash);
  expect(sampleOf(row,'splitEdit')?.text).toBe('另文。');
});
it('空白开头、连载、改原稿、需补读及混合选题一律不能误发分段续章',async()=>{
  for (const source of [opening,local,intent,'【连载】分线'+pair,nextDay+'\n【前文】'+'甲'.repeat(24001),
    nextDay+'\n【前文】这是前文。'.repeat(6),
    nextDay+'\n【试写】Y 不续写\n【要求】写开头']){
    const {service,id,calls}=await fixture(()=>'不应调用',source);
    await expect(service.start({...start,id,method:'splitEdit',
      numbers:source.includes('【试写】Y')?['X','Y']:['X']})).rejects.toThrow('独立续章');
    expect(calls).toHaveLength(0);
  }
});
it('独立分段续写不接受两个彼此矛盾的交付选项',async()=>{
  const {service,id,calls}=await fixture(()=>'不应调用',nextDay);
  await expect(service.start({...start,id,numbers:['X'],method:'splitEdit',splitDelivery:false})).rejects.toThrow('分段交稿');
  expect(calls).toHaveLength(0);
});
it.each(['B','E'] as const)('连载 %s 的前段只能合成一稿，后段中断保留原段，审读整章才可续写',async method=>{
  const studio = method==='E';
  const reviewOnly = studio ? report() : '{"revise":false,"reading":"保留"}';
  const tail = studio ? firstDraft : '改句。';
  const lead = '过了桥，他们认出一座旧水塔。';
  const {service,id,calls}=await fixture(n=>[lead,'',tail,reviewOnly,'雨停了。',tail,reviewOnly][n-1],
    '【连载】分线'+pair);
  const order = {...start,method,id,splitDelivery:true};
  await service.start(order);
  await service.idle();
  const first = (await service.state(id)).book!.items[0].attempts[0];
  expect(first.state).toBe('failed');
  expect(first.finalHash).toBeUndefined();
  expect(first.steps[0]).toMatchObject({stage:'初稿前段',answer:lead});
  expect(first.steps[0].hash).toBeUndefined();
  expect(calls[1].prompt).toContain(lead);
  await expect(service.start({...order,numbers:['Y']})).rejects.toThrow('顺序');
  const retry = {...order,numbers:['X'],retry:true};
  await expect(service.start({...retry,splitDelivery:false})).rejects.toThrow('前段');
  await service.start(retry);
  await service.idle();
  const draft = (await service.state(id)).book!.items[0].attempts[1];
  expect(draft.state,draft.problem).toBe('completed');
  expect(draft.steps[0].inherited).toBe(first.steps[0].task.id);
  const saved = draft.steps.find(s=>s.stage==='初稿');
  expect(saved?.text).toContain(lead+'\n\n改句。');
  expect(saved?.hash).toBe(draft.finalHash);
  expect(draft.steps.some(s=>s.reviewedHash===draft.finalHash)).toBe(true);
  expect(calls[3].prompt).toContain(lead);
  expect(calls[3].prompt).toContain('改句。');
  await service.start({...order,numbers:['Y']});
  await service.idle();
  const last = (await service.state(id)).book!.items[1].attempts.at(-1)!;
  expect(last.state,last.problem).toBe('completed');
  expect(last.priorChapters?.[0].hash).toBe(saved?.hash);
  expect(calls[4].prompt).toContain(lead);
  expect(calls[5].prompt).toContain('雨停了。');
  expect(calls).toHaveLength(7);
});
it.each(['B','E'] as const)('连载 %s 后段夹带格式自检时只留前段，不进编辑和下章',async method=>{
  const lead='一支粉笔掉到了地下。';
  const tail='他接着写。}]} (Malformed JSON in response) [END] {';
  const reply=method==='E' ? JSON.stringify({action:'write',text:tail}) : tail;
  const {service,id,calls}=await fixture(n=>[lead,reply][n-1], '【连载】分线'+pair);
  const order={...start,method,id,splitDelivery:true};
  await service.start(order);
  await service.idle();
  const [x,y]=(await service.state(id)).book!.items;
  const attempt=x.attempts[0];
  expect(attempt.state).toBe('failed');
  expect(attempt.problem).toContain('控制标记');
  expect(attempt.finalHash).toBeUndefined();
  expect(attempt.steps[0]).toMatchObject({stage:'初稿前段',answer:lead});
  expect(attempt.steps[1].rejected?.hash).toBe(hashText(reply));
  expect(attempt.steps[1].text).toBeUndefined();
  expect(y.attempts).toHaveLength(0);
  await expect(service.start({...order,numbers:['Y']})).rejects.toThrow('顺序');
  expect(calls).toHaveLength(2);
});
it('普通深写只能在分线连载中分段，不能让后段抄回前段或把试写片段当成初稿',async()=>{
  const lead='街尾的小卖部交了新的电费单。';
  const {service,id,calls}=await fixture(n=>[lead,lead+'它被吹跑了。'][n-1],'【连载】分线'+pair);
  const order = {...start,method:'B' as const,id,splitDelivery:true};
  await expect(service.start({...order,method:'D'})).rejects.toThrow('连载');
  const other=await fixture(()=>'',opening);
  await expect(other.service.start({...order,id:other.id,numbers:['X']})).rejects.toThrow('连载');
  await service.start(order);
  await service.idle();
  const fail=(await service.state(id)).book!.items[0].attempts[0];
  expect(fail.state).toBe('failed');
  expect(fail.problem).toContain('前段');
  expect(fail.finalHash).toBeUndefined();
  expect(calls).toHaveLength(2);
});
it('连载只准单独复查现稿的疑问。重看时核原章和旁证，后文与旧审改不随试改变化',async()=>{
  const {pairOf, readingPasses} = await import('../src/shared/study-reading');
  const {service,id,calls} = await fixture((n,prompt)=>{
    if(n===1) return JSON.stringify({action:'write',text:'前一天。'});
    if(n===2) return report([],'前一天。');
    if(n===3) return firstDraft;
    if(n===4) return report([{...opinion,kind:'continuity',evidence:'前文 9：“前一天。”'}]);
    if(n===5) return JSON.stringify({action:'write',text:'未发生的事。'});
    if(n===6) return report([],'未发生的事。');
    if(n===7) return report([{...opinion,kind:'continuity',evidence:'前文 1：“前一天。”'}]);
    if(n===8) return '复句。';
    return prompt.indexOf('改句。') < prompt.indexOf('复句。')
      ? vote('改句。','复句。','right') : vote('复句。','改句。');
  }, '【连载】分线'+pair+'\n【试写】Z 丙\n【要求】继续');
  const ret = {...start,id,method:'revisit' as const,numbers:['Y']};
  await expect(service.start(ret)).rejects.toThrow('现稿');
  await service.start({...start,id,method:'E',numbers:['X','Y','Z']});
  await service.idle();
  const before=(await service.state(id)).book!.items;
  expect(before[2].attempts[0]?.state).toBe('completed');
  await expect(service.start({...ret, numbers:['X','Y']})).rejects.toThrow('只选一章');
  await expect(service.start({...ret, numbers:['X']})).rejects.toThrow('现稿');
  await expect(service.start({...ret, effort:'high'})).rejects.toThrow('现稿');
  expect(calls).toHaveLength(6);
  await service.start(ret); await service.idle();
  const after=(await service.state(id)).book!.items;
  const a=after[1].attempts[1];
  expect(a.state,a.problem).toBe('completed');
  expect(a.priorChapters).toEqual(before[1].attempts[0].priorChapters);
  expect(after.map(r=>r.attempts[0])).toEqual(before.map(r=>r.attempts[0]));
  expect(calls).toHaveLength(9);
  expect(calls[6].prompt).toContain('前文 9');
  expect(calls[6].prompt).toContain('前一天。');
  expect(calls[7].prompt).toContain('前文 1 · 前一天。');
  for(const t of calls.slice(6))expect(t.prompt).not.toContain('未发生的事');
  expect(calls[8].prompt).not.toContain('前文 9');
  expect(readingPasses('revisited')).toBe(2);
  expect(pairOf(after[1],'revisited')?.map(x=>x.text)).toEqual(['改句。','复句。']);
  a.steps[0].inherited='other';
  expect(pairOf(after[1],'revisited')).toBeUndefined();
  await expect(service.start(ret)).rejects.toThrow('重抽');
});
it('两稿复核留下风险时先核实，独立复读可不改，不能因另一稿的问题强制送改',async()=>{
  const {service,id,calls} = await fixture((n,prompt)=>{
    if(n===1)return firstDraft;
    if(n===2)return report([opinion]);
    if(n===3)return '换句。';
    if(n===4)return prompt.indexOf('改句。')<prompt.indexOf('换句。')?
      vote('改句。','换句。','right','两稿的左右次序有疑问'):
      vote('换句。','改句。','left','两稿的左右次序有疑问');
    return report();
  }, '【连载】分线'+pair);
  const order={...start,id,numbers:['X']};
  await service.start({...order,method:'E'});await service.idle();
  await service.start({...order,method:'revisit'});await service.idle();
  const [a,b]=(await service.state(id)).book!.items[0].attempts;
  expect(b.state,b.problem).toBe('completed');
  expect(b.finalHash).toBe(a.finalHash);
  expect(b.steps[0].copy).not.toBe(a.steps[0].copy);
  expect(b.steps.at(-1)?.reviewedHash).toBe(a.finalHash);
  expect(b.stage).toBe('已读现稿，没有提出修改意见');
  expect(calls).toHaveLength(5);
  expect(calls[4].prompt).toContain('两稿的左右次序有疑问');
  expect(calls[4].prompt).toContain('用词不当');
  expect(calls[4].prompt).toContain('先前的试改没有采用');
  expect(b.steps.at(-1)?.task.promptVersion).toContain('/revisit-2');
  expect(calls[4].prompt).not.toContain('换句。');
  const { openReading } = await import('../src/shared/writing-study');
  const item = (await service.state(id)).book!.items[0];
  const steps = item.attempts[0].steps;
  const old = steps.find(s => s.issues)!;
  const check = steps.find(s => s.comparison)!;
  const current = () => openReading(item, a.model, a.effort);
  expect(current()?.questions).toEqual([old,check]);
  const original = old.reviewedHash;
  old.reviewedHash = check.comparison!.candidate;
  expect(current()?.questions).toEqual([check]);
  expect(current()?.reviewBoth).toBe(false);
  old.reviewedHash = original;
  check.comparison!.vote.risk = '';
  expect(current()).toBeUndefined();
});
it.each(['原件','疑问数','前文'])('单独复查前核对%s，已不相符不发请求', async (where)=>{
  const {service,id,calls,base} = await fixture(n=>n===1?firstDraft:report([{...opinion,kind:'uncertain'}]),'【连载】分线'+pair);
  const order={...start,id,numbers:['X']};
  await service.start({...order,method:'E'});await service.idle();
  const book=(await service.state(id)).book!;
  const a=book.items[0].attempts[0];
  if(where==='原件')
    await writeFile(path.join(base,'copies',a.steps[0].copyFolder!,'manuscript','第一章.md'),'已变更');
  else {
    if(where==='疑问数')a.steps[2].issues!.total++;
    else a.priorChapters=undefined;
    await writeFile(path.join(base,id+'.json'),JSON.stringify(book));
  }
  const fresh = new WritingWorkshop(new Notebooks(base),{run:()=>{throw Error('不应运行模型')}} as unknown as AgentAdapter);
  await fresh.start({...order,method:'revisit'});await fresh.idle();
  const last=(await fresh.state(id)).book!.items[0].attempts.at(-1)!;
  expect(last.state).toBe('failed');
  expect(last.problem).toMatch(/副本不符|无法核对/);
  expect(calls).toHaveLength(2);
});
it('连载沿用各自的前章定稿并回读审阅，不串组也不能跳章', async () => {
  const { service, id, calls } = await fixture(
    (n) =>
      [
        '通用首章。',
        '{"revise":false,"reading":"保留"}',
        '通用二章。',
        '{"revise":false,"reading":"保留"}',
        firstDraft,
        report(),
        firstDraft,
        report(),
      ][n - 1],
    '【连载】分线' + pair
  );
  await expect(service.start({ ...start, id, method: 'B', numbers: ['Y'] })).rejects.toThrow('顺序');
  for (const method of ['B', 'E'] as const) {
    await service.start({ ...start, id, method });
    await service.idle();
    const items = (await service.state(id)).book!.items;
    const x = items[0].attempts.at(-1)!;
    const y = items[1].attempts.at(-1)!;
    expect(x.state, x.problem).toBe('completed');
    expect(y?.state, y?.problem).toBe('completed');
    expect(y.priorChapters).toEqual([{ number: 'X', method, attempt: x.id, hash: x.finalHash }]);
    expect(y.steps.some((s) => s.reviewedHash === y.finalHash)).toBe(true);
    expect(items[1].brief.history).toEqual([]);
  }
  expect(calls[2].prompt).toContain('通用首章');
  expect(calls[6].prompt).toContain('改句。');
  expect(calls[6].prompt).not.toContain('通用首章');
});
it('共同前史只存一次，分线首章共用 D 初稿，原始文件变化阻断后续分支', async () => {
  const { service, id, calls, base } = await fixture(
    (n) => (n === 3 ? report() : firstDraft),
    '【连载】共同前史 1' + pair
  );
  const fork = { ...start, id, numbers: ['Y'] };
  await expect(service.start({ ...start, id, method: 'D' })).rejects.toThrow('共同前史');
  await service.start({ ...start, id, numbers: ['X'], method: 'noLookup' });
  await service.idle();
  await expect(service.start({ ...fork, method: 'D', model: 'different' })).rejects.toThrow('顺序');
  for (const method of ['D', 'E'] as const) {
    await service.start({ ...fork, method });
    await service.idle();
  }
  const [x, y] = (await service.state(id)).book!.items;
  const [d, e] = y.attempts;
  expect(d.state, d.problem).toBe('completed');
  expect(e.state, e.problem).toBe('completed');
  expect(e.steps[0].inherited).toBe(d.steps[0].task.id);
  expect(e.priorChapters).toEqual(d.priorChapters);
  await writeFile(
    path.join(base, 'copies', x.attempts[0].steps[0].copyFolder!, 'manuscript', '第一章.md'),
    '已改变'
  );
  await service.start({ ...fork, method: 'B' });
  await service.idle();
  expect((await service.state(id)).book!.items[1].attempts[2].problem).toContain('副本不符');
  expect(calls.length).toBe(3);
});

const decision = (prompt: string, invalid = false) => {
  const [leftQuote, rightQuote] =
    prompt.indexOf('改句。') < prompt.indexOf('另文。') ? ['改句。', '另文。'] : ['另文。', '改句。'];
  const dimensions = Object.fromEntries(
    [
      'next',
      'appeal',
      'voice',
      'choice',
      'dialogue',
      'flow',
      'texture',
      'fresh',
      'detail',
      'emotion',
      'scene',
      'plot',
      'payoff',
      'continuity',
      'intent',
      'distinct',
    ].map((k) => [k, 'unknown'])
  );
  return JSON.stringify({
    readOn: { left: 'stop', right: 'stop' },
    assessment: {
      left: { follow: 'drop', fatigue: 'some', edit: 'rebuild' },
      right: { follow: 'sample', fatigue: 'fresh', edit: 'touch' },
    },
    choice: leftQuote === '改句。' ? 'left' : 'right',
    leftQuote: invalid ? '虚构引文。' : leftQuote,
    rightQuote,
    reason: '这条理由不会给另一位读者。',
    dimensions,
  });
};
async function readyToRead(kind = 'normal') {
  const env = await fixture((n, prompt) => {
    if (n <= 4)
      return [firstDraft, report(), '另文。', '{"revise":false,"reading":"不会给读者的意见"}'][n - 1];
    if (n === 6 && kind === 'interrupt') return '';
    return decision(prompt, kind === 'invalid');
  });
  for (const method of ['D', 'E', 'B'] as const) {
    const r = await env.launch(method);
    expect(r.state, r.problem).toBe('completed');
  }
  const { id, service } = env;
  const order = { id, model: 'mock', effort: 'medium' as const, numbers: ['X'], pairing: 'main' as const };
  const judge = async (retry?: true) => {
    await service.judge({ ...order, retry });
    await service.idle();
    return (await service.state(id)).book!.items[0].judgments!.at(-1)!;
  };
  return { ...env, judge, order };
}
it.each(['freeEdit','offstage'] as const)('单章试读与原生换序对读分开核验，重开不重抽 · %s', async mode => {
  const { randomUUID } = await import('node:crypto');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { sampleOf } = await import('../src/shared/study-reading');
  const extra = mode === 'offstage';
  const drafts=['另一册。','{"revise":false,"reading":"普通组专属读感"}',
    ...(extra ? ['想象的旧事。'] : []), firstDraft, ...(!extra ? [report()] : []), '改句。', report()];
  const {service,id,launch,calls}=await fixture((n,prompt)=>{
    if(n<=drafts.length)return drafts[n-1];
    if(n<=drafts.length+2)return JSON.stringify({
      quote:prompt.includes('另一册。')?'另一册。':'改句。',letter:'单独读感。',readOn:'enough',follow:'drop',fatigue:'fresh',
    });
    return decision(prompt);
  },opening);
  await launch('B');
  if(!extra) { await launch('D'); await launch('E'); }
  const saved=await launch(mode);
  expect(saved.state,saved.problem).toBe('completed');
  const book=async()=>(await service.state(id)).book!;
  const solo=extra?'lifeLetters':'freeLetters';
  const native=extra?'nativeLife':'nativeFree';
  const run=async(name:typeof solo|typeof native,maximum:number)=>{
    const data=await book(),plan=batchPlan(data,name,'mock','medium');
    expect(plan.maximum).toBe(maximum);
    expect(()=>batchPlan(data,name,'mock','high')).toThrow('不一致');
    await service.combine({name,id,model:'mock',effort:'medium',observer:true,maximum,manifest:plan.manifest});
    await service.idle();
    expect(batchPlan(await book(),name,'mock','medium').maximum).toBe(0);
  };
  const before=await book(),row=before.items[0];
  expect(()=>batchPlan(before,native,'mock','medium')).toThrow('不一致');
  const turns=['首轮另文。','次轮另文。'].map(text=>({
    id:randomUUID(),hash:hashText(text),text,model:'mock',effort:'medium',
  }));
  await service.attach(id,JSON.stringify([{number:'X',thread:randomUUID(),briefHash:row.hash,turns}]));
  await run(solo,2);
  const after=await book();
  expect(after.items[0].letters?.map(r=>r.source)).toEqual(['B',mode]);
  if(!extra) expect(batchPlan(after,'letters','mock','medium').maximum).toBe(0);
  await run(native,3);
  const [final,initial]=(await book()).items[0].judgments!;
  expect(final.readings).toHaveLength(2);
  expect(initial.readings).toHaveLength(1);
  expect(final.sourceHashes).toEqual([turns[1].hash,saved.finalHash]);
  expect(initial.sourceHashes).toEqual([turns[0].hash,sampleOf(row,extra?'offstageDraft':'D')?.hash]);
  const reads=calls.slice(drafts.length).map(c=>c.prompt);
  expect(reads).toHaveLength(5);
  expect(reads.join('')).not.toMatch(/想象的旧事|普通组专属读感|通读自修|原生客户端|单独读感/);
  expect(reads.slice(0,2).join('')).not.toMatch(/首轮另文|次轮另文|写第一章/);
  expect(reads.slice(2,4).map(p=>p.indexOf('次轮另文')<p.indexOf('改句。')).sort()).toEqual([false,true]);
  expect(reads.at(-1)).not.toContain('次轮另文');
});
it('同题三种不同定稿各单读一次。原先失败的通用稿不会再读，其他来信能重开',async()=>{
  const {batchPlan}=await import('../src/shared/study-batches');
  const {service,id,launch}=await fixture((n,prompt)=>{
    const replies=['通用稿。','{"revise":false,"reading":"试读"}',firstDraft,report(),'另文。',
      prompt.indexOf('另文。')<prompt.indexOf('改句。')?vote('另文。','改句。'):vote('改句。','另文。','right')];
    if(n<=replies.length)return replies[n-1];
    return JSON.stringify({quote:n===7?'不在该稿中。':prompt.includes('另文。')?'另文。':'改句。',
      letter:'先看到这里。',readOn:'stop',follow:'drop',fatigue:'some'});
  });
  for(const m of ['B','D','E','freeEdit'] as const) expect((await launch(m)).state).toBe('completed');
  const book=async()=>(await service.state(id)).book!;
  for(const name of ['letters','freeLetters','letters'] as const) {
    const plan=batchPlan(await book(),name,'mock','medium');
    await service.combine({name,id,model:'mock',effort:'medium',observer:true,maximum:plan.maximum,manifest:plan.manifest});
    await service.idle();
  }
  const current=await book();
  expect(current.items[0].letters?.map(l=>[l.source,!!l.impression])).toEqual([['B',false],['freeEdit',true],['E',true]]);
  expect(batchPlan(current,'freeLetters','mock','medium').maximum).toBe(0);
});
it('按初稿口径只读原生首轮和未审改的助手稿一次，不送入第二轮或要求先做审改', async () => {
  const { randomUUID } = await import('node:crypto');
  const { pairOf, judgeOutcome } = await import('../src/shared/study-reading');
  const { service, id, calls, launch } = await fixture(
    (n, prompt) => n === 1 ? firstDraft : decision(prompt),
    '【试写】X 测试\n【要求】接写。'
  );
  await launch('D');
  const item = async () => (await service.state(id)).book!.items[0];
  expect(pairOf(await item(), 'nativeInitial')).toBeUndefined();
  const briefHash = (await item()).hash;
  const turns = ['另文。', '第二轮的不同结尾。'].map((text) => ({
    id: randomUUID(), hash: hashText(text), text, model: 'mock', effort: 'medium',
  }));
  await service.attach(id, JSON.stringify([{ number: 'X', thread: randomUUID(), briefHash, turns }]));
  expect(pairOf(await item(), 'native')).toBeUndefined();
  const order = { id, model: 'mock', effort: 'medium' as const, numbers: ['X'], pairing: 'nativeInitial' as const };
  await service.judge(order);
  await service.idle();
  const row = await item();
  const pair = row.judgments![0];
  expect(pair.readings).toHaveLength(1);
  expect(judgeOutcome(pair)).toBe('win');
  expect(pair.sourceHashes).toEqual([turns[0].hash, row.attempts[0].finalHash]);
  expect(calls).toHaveLength(2);
  expect(calls[1].prompt).toContain('另文。');
  expect(calls[1].prompt).not.toMatch(/第二轮的不同结尾|原生客户端|写作助手/);
  await expect(service.judge(order)).rejects.toThrow('不能重抽');
});
it('新原生对照两次换序，旧版仍按一次验原件。缺少第二次判断不得拿第一票判胜', async () => {
  const { randomUUID } = await import('node:crypto');
  const { checkJudgments } = await import('../electron/main/study/judgment');
  const { judgeOutcome } = await import('../src/shared/study-reading');
  const { service, id, launch } = await fixture((n, prompt) =>
    n === 1 ? firstDraft : n === 2 ? report() : decision(prompt), '【试写】X 测试\n【要求】接写。'
  );
  await launch('D');
  await launch('E');
  const briefHash = (await service.state(id)).book!.items[0].hash;
  const turns = ['另稿。', '另文。'].map(text => ({
    id: randomUUID(), hash: hashText(text), text, model: 'mock', effort: 'medium',
  }));
  await service.attach(id, JSON.stringify([{ number: 'X', thread: randomUUID(), briefHash, turns }]));
  await service.judge({ id, model: 'mock', effort: 'medium', numbers: ['X'], pairing: 'native' });
  await service.idle();
  const row = (await service.state(id)).book!.items[0];
  const pair = row.judgments![0];
  expect(pair.readings).toHaveLength(2);
  expect(judgeOutcome(pair)).toBe('win');
  pair.readings.pop();
  expect(judgeOutcome(pair)).toBe('missing');
  expect(() => checkJudgments(row)).toThrow('评阅记录');
  const first = pair.readings[0];
  first.task.promptVersion = 'paired-reader-3';
  delete first.vote!.readOn;
  delete first.vote!.assessment;
  first.response = JSON.stringify({ ...JSON.parse(first.response!), readOn: undefined, assessment: undefined });
  first.responseHash = hashText(first.response);
  checkJudgments(row);
  expect(judgeOutcome(pair)).toBe('win');
});
it('四种材料只切换作者偏好和原句提示，保留相同前文与关系，四种比较各只变一项', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { pairings } = await import('../src/shared/study-reading');
  const source = '【试写】M 书\n【要求】跟着叙述人，写两个人见一面\n【资料】二人是校友。\n【前文】我把表停了。\n' +
    '【本书偏好】喜欢说话含糊些。\n【原句记录】1｜声音与文风｜叙述人\n我把表停了。\n留心收尾的语气。';
  const { service, id, calls } = await fixture((n,prompt) => n > 4 ? decision(prompt) :
    JSON.stringify({ action:'write', text:n % 2 ? '改句。' : '另文。' }),source);
  const book = (await service.state(id)).book!;
  const many = { ...book, items: Array.from({ length:4 }, () => book.items[0]) };
  const matrix = batchPlan(many, 'fourContexts', 'mock', 'medium');
  expect(matrix.maximum).toBe(16);
  const sequence = matrix.manifest.map(x=>x.split('/').at(-1));
  const adj = new Set<string>();
  for (let i = 0; i < 4; i++) {
    expect(new Set(sequence.filter((_, j) => j % 4 === i)).size).toBe(4);
    const order = sequence.slice(i*4,i*4+4);
    expect(new Set(order).size).toBe(4);
    for(let j = 1; j < 4; j++) adj.add(order[j-1]+' / '+order[j]);
  }
  expect(adj.size).toBe(12);
  expect(batchPlan(book,'memory','mock','medium').maximum).toBe(3);
  for (const name of ['fourContexts','contextReading'] as const) {
    const {manifest, maximum} = batchPlan((await service.state(id)).book!,name,'mock','medium');
    expect(maximum).toBe(4);
    await service.combine({id,name,manifest,maximum,model:'mock',effort:'medium',observer:true});
    await service.idle();
  }
  const {attempts,judgments} = (await service.state(id)).book!.items[0];
  const conditions = new Map(attempts.map(({method},i) => {
    const {prompt} = calls[i];
    expect(prompt).toContain('二人是校友。');
    expect(prompt).toContain('我把表停了。');
    return [method, [prompt.includes('喜欢说话含糊些'),prompt.includes('留心收尾的语气')]];
  }));
  expect(Object.fromEntries(conditions)).toEqual({
    D:[true,true],noPreference:[false,true],noNotes:[false,false],noMemory:[true,false],
  });
  expect(judgments).toHaveLength(4);
  for(const r of judgments!) {
    expect(r.state).toBe('completed');
    expect(r.readings).toHaveLength(1);
    const [x,y] = pairings[r.pairing].map(k => conditions.get(k as import('../src/shared/writing-study').Method)!);
    expect(y.map((v,i)=>Number(v)-Number(x[i]))).toEqual(r.pairing.startsWith('preference')?[1,0]:[0,1]);
  }
  for(const c of calls.slice(4)) {
    expect(c.prompt).toContain('留心收尾的语气');
    expect(c.prompt).toContain('喜欢说话含糊些');
    expect(c.prompt).not.toContain('noNotes');
  }
},20000);

it('助手两次没回原稿时不替它重起两份修订，其他题照原顺序继续', async () => {
  const {batchPlan} = await import('../src/shared/study-batches');
  const {launch,service,id} = await fixture(async () => { throw Error('没有收到初稿'); },opening);
  const state = async () => (await service.state(id)).book!;
  const plan = (b:Awaited<ReturnType<typeof state>>) => batchPlan(b,'editExperiment','mock','medium');
  await launch('D');
  const once=await state();
  expect(()=>plan(once)).toThrow('单独核对');
  await launch('D',true);
  const empty=await state(), row=empty.items[0];
  expect(row.attempts[0].steps[0].task.promptDigest).toBe(row.attempts[1].steps[0].task.promptDigest);
  expect(plan(empty).jobs.map(j=>'method' in j && j.method)).toEqual(['B']);
  expect(plan(empty).missing).toEqual([{number:'X',method:'D',failures:2}]);
  expect(plan(empty).maximum).toBe(4);
  const other=structuredClone(empty);
  other.items[0].attempts[0].steps[0].task.promptDigest='0'.repeat(64);
  expect(()=>plan(other)).toThrow('单独核对');
  const both=structuredClone(empty);
  await launch('B');
  await launch('B',true);
  both.items[0]=(await state()).items[0];
  expect(plan(both).jobs).toEqual([]);
  expect(plan(both).missing.map(s=>s.method)).toEqual(['B','D']);
  for (const name of ['primary','editReadings','positionReading'] as const) {
    const remaining=batchPlan(both,name,'mock','medium');
    expect(remaining.jobs).toEqual([]);
    expect(remaining.unpaired).toHaveLength(name==='positionReading'?1:3);
  }
  expect(batchPlan(both,'freeLetters','mock','medium').jobs).toEqual([]);
  both.items.push({...row,brief:{...row.brief,number:'Y'},hash:'a'.repeat(64),attempts:[]});
  expect(plan(both).jobs.map(j=>'method' in j&&j.method)).toEqual(['D','freeEdit','E','B']);
  expect(plan(both).manifest.slice(-2)).toEqual([row.hash+'/missing/B/2',row.hash+'/missing/D/2']);
},20000);

it('助手两次未交时通用仍可单读，不能补出自修稿或重配换序票', async () => {
  const {batchPlan}=await import('../src/shared/study-batches');
  const {launch,service,id}=await fixture(async n=>{
    if(n<=2)throw Error('无回复');
    return n===3?'新稿。':JSON.stringify({revise:false,reading:'不动。'});
  },opening);
  await launch('D');
  await launch('D',true);
  const original=await launch('B');
  expect(original.state,original.problem).toBe('completed');
  const b=(await service.state(id)).book!;
  const plan=batchPlan(b,'freeLetters','mock','medium');
  expect(plan.jobs).toEqual([{item:b.items[0],solo:'B',hash:original.finalHash}]);
  expect(plan.maximum).toBe(1);
  expect(batchPlan(b,'editExperiment','mock','medium').jobs).toEqual([]);
  for(const name of ['editReadings','primary','positionReading'] as const){
    const p=batchPlan(b,name,'mock','medium');
    expect(p.maximum).toBe(0);
    expect(p.unpaired).toHaveLength(name==='positionReading'?1:3);
  }
  const item=b.items[0];
  item.attempts.push({...original,method:'freeEdit'});
  expect(()=>batchPlan(b,'editReadings','mock','medium')).toThrow('单独核对');
},20000);

it('独立开篇两次无回只留通用稿缺口，后续照常交错，仍可读改前改后和单稿', async () => {
  const {batchPlan} = await import('../src/shared/study-batches');
  const {launch,service,id,calls} = await fixture(async n => {
    if(n<=2) throw Error('未收到回复');
    return [firstDraft,report(),'改句。',report()][n-3];
  }, opening);
  const state = async () => (await service.state(id)).book!;
  const plan = (b: Awaited<ReturnType<typeof state>>) => batchPlan(b,'editExperiment','mock','medium');
  await launch('B');
  const first = await state();
  expect(() => plan(first)).toThrow('单独核对');
  await launch('B',true);
  const empty = await state();
  const p = plan(empty);
  expect(p.jobs.map(j=>'method' in j && j.method)).toEqual(['D','E','freeEdit']);
  expect(p.missing).toEqual([{number:'X',method:'B',failures:2}]);
  expect(p.maximum).toBe(6);
  const copy=structuredClone(empty);
  const next=structuredClone(first.items[0]);
  next.brief.number='Y';next.hash='f'.repeat(64);next.attempts=[];copy.items.push(next);
  expect(plan(copy).jobs.slice(-4).map(j=>'method' in j && j.method)).toEqual(['D','freeEdit','E','B']);
  for (const mutate of ['running','different','text','rejected','duplicate','incomplete','history','paid']) {
    const sample=structuredClone(empty), i=sample.items[0], a=i.attempts[1], s=a.steps[0];
    if (mutate==='running') a.state='running';
    if (mutate==='different') s.task.inputHash='other';
    if (mutate==='text') s.text='收到原文';
    if (mutate==='rejected') s.rejected={hash:'a',characters:2};
    if (mutate==='duplicate') s.task.id=i.attempts[0].steps[0].task.id;
    if (mutate==='incomplete') s.task.calls=[];
    if (mutate==='history') i.brief.manuscript='上文';
    if (mutate==='paid') s.task.calls![0].metered=true;
    expect(()=>plan(sample)).toThrow('单独核对');
  }
  const request={id,model:'mock',effort:'medium',observer:true,name:'editExperiment',manifest:p.manifest,maximum:p.maximum} as const;
  await expect(service.combine({...request,manifest:p.manifest.slice(0,-1)})).rejects.toThrow('重新预览');
  await service.combine(request);
  await service.idle();
  const b=await state();
  expect(b.items[0].attempts.map(a=>a.state),b.items[0].attempts.at(-1)?.problem).toEqual(['failed','failed','completed','completed','completed']);
  expect(calls).toHaveLength(6);
  expect(plan(b).jobs).toEqual([]);
  expect(batchPlan(b,'primary','mock','medium').unpaired.map(e=>e.pairing)).toEqual(['main','initial']);
  expect(batchPlan(b,'editReadings','mock','medium').unpaired.map(e=>e.pairing)).toEqual(['freeMain']);
  const solo=batchPlan(b,'freeLetters','mock','medium');
  expect(solo.jobs.map(j=>'solo' in j&&j.solo)).toEqual(['freeEdit']);
  expect(solo.maximum).toBe(1);
},20000);

it('四种材料中一格没有交稿，保留失败，只排余稿和确实能读的配对', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const source='【试写】X 书\n【要求】跟着叙述人，顺着前文写下去\n【资料】二人是校友。\n【前文】我把表停了。\n'+
    '【本书偏好】喜欢说话含糊些。\n【原句记录】1｜声音与文风｜叙述人\n我把表停了。\n留心收尾的语气。';
  const { service, id, calls }=await fixture(async(n,prompt)=>{
    if(n===3) throw Error('未收到回复');
    return n>4 ? decision(prompt) : JSON.stringify({action:'write',text:n===1?'改句。':'另文。'});
  },source);
  const read=async()=>(await service.state(id)).book!;
  const run=async(name:'fourContexts'|'contextReading')=>{
    const {manifest,maximum}=batchPlan(await read(),name,'mock','medium');
    await service.combine({id,name,manifest,maximum,model:'mock',effort:'medium',observer:true});
    await service.idle();
  };
  await run('fourContexts');
  const failed=await read();
  expect(failed.items[0].attempts.map(x=>x.state),failed.items[0].attempts[0].problem).toEqual(['completed','completed','failed']);
  const resume=batchPlan(failed,'fourContexts','mock','medium');
  expect(resume.missing).toEqual([{number:'X',method:'noNotes',failures:1}]);
  expect(resume.maximum).toBe(1);
  expect(resume.jobs.map(x=>'method' in x&&x.method)).toEqual(['noMemory']);
  expect(()=>batchPlan(failed,'contextReading','mock','medium')).toThrow('单独核对');
  expect(()=>batchPlan(failed,'fourContexts','mock','high')).toThrow('单独核对');
  for(const change of [{state:'interrupted'},{briefHash:'other'},{finalHash:'stored'},{steps:[]}]){
    const copy=structuredClone(failed);
    Object.assign(copy.items[0].attempts[2],change);
    expect(()=>batchPlan(copy,'fourContexts','mock','medium')).toThrow('单独核对');
  }
  const noReceipt=structuredClone(failed);
  noReceipt.items[0].attempts[2].steps[0].task.calls=[];
  expect(()=>batchPlan(noReceipt,'fourContexts','mock','medium')).toThrow('单独核对');
  await run('fourContexts');
  const plan=batchPlan(await read(),'contextReading','mock','medium');
  expect(plan.unpaired.map(x=>x.pairing)).toEqual(['preferenceAlone','memoryAlone']);
  expect(plan.maximum).toBe(2);
  expect(plan.jobs.map(x=>'pairing' in x&&x.pairing)).toEqual(['preference','memory']);
  await expect(service.combine({id,name:'contextReading',model:'mock',effort:'medium',observer:true,
    manifest:plan.manifest.filter(x=>!x.includes('/missing/')),maximum:2})).rejects.toThrow('重新预览');
  await run('contextReading');
  expect(calls).toHaveLength(6);
  const after=await read();
  expect(after.items[0].judgments?.map(j=>j.state)).toEqual(['completed','completed']);
  const closed=batchPlan(after,'contextReading','mock','medium');
  expect(closed.jobs).toEqual([]);
  expect(closed.unpaired).toHaveLength(2);
  expect(after.items[0].attempts[2]).toEqual(failed.items[0].attempts[2]);
},20000);

it('原题缺少一项时不允许把它记作关闭两项的实验', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const {service,id,launch,calls} = await fixture(()=>'','【试写】X 书\n【要求】接着写\n【本书偏好】短些。');
  const book = (await service.state(id)).book!;
  expect(()=>batchPlan(book,'fourContexts','mock','medium')).toThrow('同时提供');
  await expect(launch('noNotes')).rejects.toThrow('没有这类记忆');
  expect(calls).toHaveLength(0);
});

it('写手实际没拿到指定原句时，保留缺项，不能耗用请求或视为有效对照', async () => {
  const source = '【试写】X 书\n【要求】让两个人见一面\n【资料】二人是校友。\n【前文】我把表停了。\n' +
    '【本书偏好】喜欢说话含糊些。\n【原句记录】1｜声音与文风｜叙述人\n我把表停了。\n留心收尾的语气。';
  const {launch,calls} = await fixture(()=>'',source);
  const failed = await launch('D');
  expect(failed.state).toBe('failed');
  expect(failed.problem).toContain('实际选中的原句记录');
  expect(calls).toHaveLength(0);
});

it('三种技法轮换全部顺序，独立试写，按实发差异和新旧版本核对票数', async () => {
  const { batchPlan } = await import('../src/shared/study-batches');
  const { readingPasses } = await import('../src/shared/study-reading');
  const template = (n: number) => '【试写】' + n + ' 题\n【要求】第一人称，科幻，安静的日常。';
  const { service, id, calls } = await fixture((n, prompt) =>
    n < 4 ? JSON.stringify({ action: 'write', text: n === 2 ? '另文。' : '改句。' }) : decision(prompt), template(1));
  const book = (await service.state(id)).book!;
  const many = { ...book, items: Array.from({ length: 6 }, () => book.items[0]) };
  const plans = batchPlan(many, 'skillTrial', 'mock', 'medium');
  const methods = plans.manifest.map(x => x.split('/').at(-1));
  expect(new Set(Array.from({ length: 6 }, (_, i) => methods.slice(3*i, 3*i+3).join()))).toHaveLength(6);
  expect(plans.maximum).toBe(18);
  for (const name of ['skillTrial', 'skillReadings'] as const) {
    const { manifest, maximum } = batchPlan((await service.state(id)).book!, name, 'mock', 'medium');
    expect(maximum).toBe(name === 'skillTrial' ? 3 : 4);
    await service.combine({ id, name, manifest, maximum, model: 'mock', effort: 'medium', observer: true });
    await service.idle();
  }
  const row = (await service.state(id)).book!.items[0];
  expect(row.attempts.map(a => a.steps[0].task.appliedSkills)).toEqual([
    ['视角限制', '世界与代价', '日常与留白'],
    [], ['日常与留白'],
  ]);
  expect(new Set(calls.slice(0, 3).map(c => c.prompt))).toHaveLength(3);
  expect(row.judgments?.map(j => j.readings.length)).toEqual([2, 2, 0]);
  expect(row.judgments?.every(j => j.state === 'completed')).toBe(true);
  expect(readingPasses('craft', 'paired-reader-4')).toBe(1);
  expect(readingPasses('craft')).toBe(2);
  const prepared = batchPlan((await service.state(id)).book!, 'afterward', 'mock', 'medium');
  expect(prepared.maximum).toBe(1);
  expect(prepared.manifest[0]).toMatch(/write\/afterward$/);
  expect(readingPasses('aftermath')).toBe(2);
  expect(readingPasses('aftermathBare')).toBe(2);
});
it('两次首次阅读交换次序、隐藏来源和其他判断。同文保留为相当，不重复收费', async () => {
  const { calls, judge, service, order } = await readyToRead();
  const { judgeOutcome } = await import('../src/shared/study-reading');
  const pair = await judge();
  expect(pair.state, pair.problem).toBe('completed');
  expect(judgeOutcome(pair)).toBe('win');
  expect(pair.readings).toHaveLength(2);
  const [a, b] = calls.slice(4);
  expect(a.root).not.toBe(b.root);
  expect(a.prompt.indexOf('改句。') < a.prompt.indexOf('另文。')).not.toBe(
    b.prompt.indexOf('改句。') < b.prompt.indexOf('另文。')
  );
  for (const call of [a, b]) {
    expect(call.isolateTools).toBe(true);
    expect(call.prompt).not.toMatch(/不会给读者|不会给另一位|叙舟|Codex|Writer|审改组|mock/);
    expect(call.prompt).toContain('前缀改句。后缀');
    expect(call.prompt).toContain('前缀另文。后缀');
    expect(call.prompt).toContain('前文乙');
  }
  await expect(service.judge(order)).rejects.toThrow('不能重抽');
  await expect(service.judge({ ...order, retry: true })).rejects.toThrow('不能重抽');
  await service.judge({ ...order, pairing: 'edit' });
  await service.idle();
  const records = (await service.state(order.id)).book!.items[0].judgments!;
  expect(records[1].identical).toBe(true);
  expect(judgeOutcome(records[1])).toBe('tie');
  expect(calls.length).toBe(6);
});
it('阅读中断只续缺失的一票，沿用已经生成的判断及次序', async () => {
  const { judge, calls } = await readyToRead('interrupt');
  const first = await judge();
  expect(first.state).toBe('failed');
  expect(first.readings[0].vote).toBeTruthy();
  const second = await judge(true);
  expect(second.state, second.problem).toBe('completed');
  expect(second.readings[0].task.id).toBe(first.readings[0].task.id);
  expect(second.readings[0].task.calls).toEqual([]);
  expect(calls[5].prompt).toBe(calls[6].prompt);
  expect(calls).toHaveLength(7);
});
it('原句不匹配不能判胜或重抽，修改过的投票记录不能读取', async () => {
  const { judge, base, id, service } = await readyToRead('invalid');
  const read = await judge();
  expect(read.state).toBe('failed');
  expect(read.problem).toContain('左右稿引文');
  await expect(judge(true)).rejects.toThrow('不能重抽');
  const book = (await service.state(id)).book!;
  book.items[0].judgments![0].readings[0].response = '改写判断';
  await writeFile(path.join(base, id + '.json'), JSON.stringify(book));
  await expect(service.state(id)).rejects.toThrow('原始答复');
});

it('盲读错引不补抽，按原次序完成反向读票及其他独立项目，不把错引判为通过', async () => {
  const { service, id, calls, judge } = await readyToRead('invalid');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { judgeOutcome } = await import('../src/shared/study-reading');
  const preview = async () => batchPlan((await service.state(id)).book!, 'primary', 'mock', 'medium');
  const { maximum, manifest } = await preview();
  await service.combine({
    id,
    name: 'primary',
    model: 'mock',
    effort: 'medium',
    observer: true,
    maximum,
    manifest,
  });
  await service.idle();
  const s = await service.state(id);
  const [first, second, third] = s.book!.items[0].judgments!;
  expect(first.readings).toHaveLength(2);
  expect(first.readings[0].side).not.toBe(first.readings[1].side);
  expect(first.readings.every((x) => !!x.response && !x.vote)).toBe(true);
  expect([first, second, third].map(judgeOutcome)).toEqual(['failed', 'failed', 'tie']);
  expect(s.warning).toContain('左右稿引文');
  expect(calls).toHaveLength(4 + maximum);
  expect(await preview()).toMatchObject({
    jobs: [],
    maximum: 0,
    invalid: [
      { number: 'X', pairing: 'main' },
      { number: 'X', pairing: 'initial' },
    ],
  });
  await expect(judge(true)).rejects.toThrow('不能重抽');
});
it('运行中断与无效判断分开，未收到回复时停下并保留其余项目', async () => {
  const { service, id, calls } = await readyToRead('interrupt');
  const { batchPlan } = await import('../src/shared/study-batches');
  const { maximum, manifest } = batchPlan((await service.state(id)).book!, 'primary', 'mock', 'medium');
  await service.combine({
    id,
    name: 'primary',
    model: 'mock',
    effort: 'medium',
    observer: true,
    maximum,
    manifest,
  });
  await service.idle();
  const s = await service.state(id);
  expect(s.book!.items[0].judgments).toHaveLength(1);
  expect(calls).toHaveLength(6);
  expect(() => batchPlan(s.book!, 'primary', 'mock', 'medium')).toThrow('单独核对');
});

it('核对组合计划与上限后逐项试写，偏好独立换序评阅，已完成的项目不能重抽', async () => {
  const env = await fixture((n, prompt) =>
    n <= 4 ? ['另文。', '{"revise":false,"reading":"读完了"}', firstDraft, report()][n - 1] : decision(prompt)
  );
  const { service, id, calls } = env;
  const { batchPlan } = await import('../src/shared/study-batches');
  const preview = async (name: 'core' | 'primary') => {
    const { maximum, manifest } = batchPlan((await service.state(id)).book!, name, 'mock', 'medium');
    return { name, id, model: 'mock', effort: 'medium' as const, observer: true, maximum, manifest };
  };
  const write = await preview('core');
  expect(write.maximum).toBe(8);
  await expect(service.combine({ ...write, maximum: 7 })).rejects.toThrow('重新预览');
  await expect(service.combine({ ...write, observer: false })).rejects.toThrow('上限');
  await expect(service.combine({ ...write, manifest: write.manifest.slice(1) })).rejects.toThrow('重新预览');
  expect(calls.length).toBe(0);
  await service.combine(write);
  await expect(service.combine(write)).rejects.toThrow();
  await service.idle();
  expect(calls.length).toBe(4);
  await expect(service.combine(write)).rejects.toThrow();
  const read = await preview('primary');
  expect(read.maximum).toBe(3);
  await service.combine(read);
  await service.idle();
  expect(calls).toHaveLength(7);
  const row = (await service.state(id)).book!.items[0];
  const previous = structuredClone(row.attempts.find(a => a.method === 'B')!);
  previous.method = 'previous';
  row.attempts.push(previous);
  const follow = batchPlan({ ...(await service.state(id)).book!, items: [row] }, 'followup', 'mock', 'medium');
  expect(follow.maximum).toBe(2);
  expect(follow.manifest).toEqual([row.hash + '/read/upgrade']);
  expect(row.judgments?.map((x) => [x.pairing, x.readings.length])).toEqual([
    ['main', 2],
    ['initial', 1],
    ['edit', 0],
  ]);
  expect((await preview('core')).manifest).toHaveLength(0);
  expect((await preview('primary')).manifest).toHaveLength(0);
});

it.each(['A', 'D'] as const)('格式失败仍保存回复证据和用量，不能冒充可读稿件 %s', async (method) => {
  const invalid = '# 标题未按要求去掉';
  const { launch, base, id, calls } = await fixture(() => invalid);
  const run = await launch(method);
  expect(run.state).toBe('failed');
  expect(calls).toHaveLength(1);
  expect(run.finalHash).toBeUndefined();
  expect(run.steps[0].hash).toBeUndefined();
  expect(run.steps[0].text).toBeUndefined();
  expect(run.steps[0].task.usage?.outputTokens).toBe(5);
  expect(run.steps[0].rejected).toEqual({ text: invalid, hash: hashText(invalid), characters: invalid.length });
  const store = new Notebooks(base);
  const book = await store.get(id);
  const step = book.items[0].attempts[0].steps[0];
  expect(step.rejected?.text).toBe(invalid);
  expect(step.answer).toBeUndefined();
  step.rejected!.text = '内容变化';
  await store.save(book);
  await expect(store.get(id)).rejects.toThrow('核对');
});
it('拒收记录不含原始诊断或失败进程输出，超长回复只有摘要', async () => {
  const { observeAnswer, rejectedAnswer } = await import('../electron/main/study/rejected');
  const monitor = observeAnswer({
    id: 'codex',
    info: async () => ({} as never),
    run: () => ({
      process: {} as never,
      completed: Promise.resolve({ finalMessage: '不可采用', raw: ['诊断'], exitCode: 1 }),
    }),
  });
  await monitor.observed.run({} as never).completed;
  expect(monitor.rejected()).toBeUndefined();
  const large = '测'.repeat(100_001);
  expect(rejectedAnswer(large)).toEqual({ characters: large.length, hash: hashText(large) });
});

it('独立阅读恢复原段，原始票仍可验，旧版引文按字面读取', async () => {
  const { pairedReader, readVote } = await import('../electron/main/study/reader');
  const left = '一句。\n左侧有 L1 字样。';
  const right = '别句。\n右侧有 R2 字样。';
  const raw = JSON.stringify({ ...JSON.parse(decision('')), leftQuote: 'L1', rightQuote: 'R2' });
  expect(pairedReader(left, right, '').parse(raw)).toMatchObject({
    leftQuote: '一句。',
    rightQuote: '右侧有 R2 字样。',
  });
  const fourth = JSON.stringify({ ...JSON.parse(raw), assessment: undefined });
  expect(readVote(fourth, left, right, 'paired-reader-4').readOn?.left).toBe('stop');
  expect(() => pairedReader(left, right, '').parse(fourth)).toThrow('完整');
  expect(() => pairedReader(left, right, '').parse(raw.replace('rebuild', 'none'))).toThrow('完整');
  const old = JSON.stringify({ ...JSON.parse(fourth), readOn: undefined });
  expect(readVote(old, left, right, 'paired-reader-2')).toMatchObject({ leftQuote: 'L1', rightQuote: 'R2' });
  expect(readVote(old, left, right, 'paired-reader-3')).toMatchObject({ leftQuote: '一句。' });
  expect(() => pairedReader(left, right, '').parse(old)).toThrow('完整');
  expect(() => pairedReader(left, right, '').parse(raw.replace('stop', 'side'))).toThrow('完整');
  expect(() => readVote(raw, left, right, 'paired-reader-3')).toThrow('完整');
  expect(() => pairedReader(left, right, '').parse(raw.replace('L1', 'R1'))).toThrow('左右稿引文');
  expect(() => pairedReader(left, right, '').parse(raw.replace('R2', 'R3'))).toThrow('左右稿引文');
});

it(
  '共同前史连续运行，失败停在原题并沿用已交稿，盲读从两边核验来源',
  async () => {
    const { batchPlan } = await import('../src/shared/study-batches');
    // The default exercises the joint chain and a restart past ten chapters.
    // Run the longer version explicitly to cover clipping in both contexts.
    const last = process.env.XUZHOU_LONG_TEST === '1' ? 51 : 12;
    const serial =
      '【连载】共同前史 ' +
      last +
      '\n' +
      Array.from(
        { length: last + 1 },
        (_, i) => '【试写】N' + (i + 1) + ' 批次测试\n【资料】工程代号' + (i + 1) + '\n【要求】测试'
      ).join('\n');
    const page = (i: number) =>
      JSON.stringify({
        action: 'write',
        text: '锚点编号' + i + '甲。\n\n' + ('夹具占位符' + String(i).padStart(2, '0')).repeat(363) + '。',
      });
    const lookup = JSON.stringify({ terms: ['锚点编号1甲'], chapters: [1], order: 'first' });
    const afterFork = [
      lookup,
      '另文。',
      JSON.stringify({ revise: false, reading: '读完了' }),
      lookup,
      firstDraft,
      report(),
    ];
    const { service, base, id, calls } = await fixture((n, prompt) => {
      if (n === 11) return 'invalid';
      if (n <= last + 1) return page(n > 11 ? n - 1 : n);
      return afterFork[n - last - 2] ?? decision(prompt);
    }, serial);
    const book = async () => new Notebooks(base).get(id);
    const batch = async (name: 'common' | 'core' | 'primary') => {
      const { maximum, manifest } = batchPlan(await book(), name, 'mock', 'medium');
      const order = { name, id, model: 'mock', effort: 'medium' as const, observer: true, maximum, manifest };
      await service.combine(order);
      await service.idle();
      return maximum;
    };
    expect(await batch('common')).toBe(last);
    const warning = async () => (await service.state(id)).warning;
    expect(calls.length, await warning()).toBe(11);
    expect((await book()).items[10].attempts[0].state).toBe('failed');
    expect((await book()).items[11].attempts).toHaveLength(0);
    await service.start({
      id,
      method: 'noLookup',
      observer: true,
      model: 'mock',
      effort: 'medium',
      numbers: ['N11'],
      retry: true,
    });
    await service.idle();
    expect(calls.length, await warning()).toBe(12);
    expect(await batch('common')).toBe(last - 11);
    expect(calls.length, await warning()).toBe(last + 1);
    expect(await batch('core')).toBe(10);
    expect(calls.length, await warning()).toBe(last + 7);
    const items = (await book()).items;
    expect(items.slice(0, last).map((i) => i.attempts.length)).toEqual(
      Array.from({ length: last }, (_, i) => (i === 10 ? 2 : 1))
    );
    expect(items[10].attempts[0].finalHash).toBeUndefined();
    const trio = items[last].attempts;
    expect(
      trio.map((a) => a.state),
      await warning()
    ).toEqual(['completed', 'completed', 'completed']);
    for (const a of trio) {
      expect(a.priorChapters).toEqual(
        items.slice(0, last).map((i) => {
          const y = i.attempts.at(-1)!;
          return { number: i.brief.number, hash: y.finalHash, method: 'noLookup', attempt: y.id };
        })
      );
    }
    for (const i of [last + 2, last + 5]) {
      expect(calls[i].prompt).toContain('锚点编号1甲');
      expect(calls[i].prompt).toContain('锚点编号' + last + '甲');
    }
    expect(calls[last + 6].prompt.includes('锚点编号1甲')).toBe(true);
    expect(await batch('primary')).toBe(3);
    expect(calls.length, await warning()).toBe(last + 10);
    expect(
      (await book()).items[last].judgments!.map((j) => j.state),
      await warning()
    ).toEqual(['completed', 'completed', 'completed']);
  },
  180_000
);

it('前文超过通读容量，审改只继承这次初稿实际补读的字句，也能逐字核实旁证', async () => {
  const signal = '校验词甲在这里。';
  const history = Array.from(
    { length: 12 },
    (_, i) =>
      '【前文】' + (i === 0 ? signal : '页码' + i) + '夹具'.repeat(3640) + (i === 0 ? '未选中区域乙。' : '。')
  ).join('\n');
  const notes = [signal, '未选中区域乙。'].map((evidence) => ({ ...opinion, kind: 'continuity', evidence }));
  const { launch, calls, service, id } = await fixture(
    (n, prompt) =>
      [
        '{"terms":["校验词甲"],"chapters":[1],"order":"first"}',
        firstDraft,
        report(notes),
        '复句。',
        prompt.indexOf('改句。') < prompt.indexOf('复句。')
          ? vote('改句。', '复句。')
          : vote('复句。', '改句。'),
      ][n - 1],
    '【试写】X 章\n【要求】继续\n' + history
  );
  const draft = await launch('D');
  expect(draft.state, draft.problem).toBe('completed');
  expect(calls[1].prompt.includes(signal)).toBe(true);
  const { editorMaterials } = await import('../electron/main/study/edited');
  const task = draft.steps[0].task;
  const brief = (await service.state(id)).book!.items[0].brief;
  const proof = task.historyReading!;
  expect(() => editorMaterials(brief, { ...task, historyReading: undefined })).toThrow('补读');
  for (const changed of [
    { ...proof, requestHash: 'other' },
    { ...proof, pages: [] },
    { ...proof, pages: [{ ...proof.pages[0], source: 'manuscript/第4章.md' }] },
    { ...proof, pages: [{ ...proof.pages[0], end: proof.pages[0].end + 1 }] },
  ])
    expect(() => editorMaterials(brief, { ...task, historyReading: changed })).toThrow('补读');
  const altered = { ...brief, history: brief.history.map((t, i) => (i ? t : t + '!')) };
  expect(() => editorMaterials(altered, task)).toThrow('补读');
  const edited = await launch('E');
  expect(edited.state, edited.problem).toBe('completed');
  expect(calls[2].prompt.includes(signal)).toBe(true);
  expect(edited.steps[1].task.promptVersion).toBe('quick-read-19/read-2');
  expect(calls[2].prompt).toContain('最想看的那一下');
  const ranges = editorMaterials(brief, task).chapters.filter((p) => p.number === 1);
  expect(ranges.map(({ start, end }) => [start, end])).toEqual(
    proof.pages.filter((p) => p.source === 'manuscript/第1章.md').map((p) => [p.start, p.end])
  );
  expect(edited.steps[1].issues).toEqual({ total: 2, accepted: 1 });
  expect(calls).toHaveLength(5);
  for (const call of calls.slice(2)) {
    expect(call.prompt.includes(signal)).toBe(true);
    expect(call.prompt.includes('未选中区域乙。')).toBe(false);
  }
});

it.each(['A', 'B', 'D'] as const)(
  '模型控制标记在编辑前拒收 %s，保留独立失败、用量与原始答复',
  async (method) => {
    const text = '测试内容。' + (method === 'D' ? '</think> 模拟标记' : method === 'A' ? '[im_end] 停顿 [im_sep]' : 'analysis channel invalid');
    const reply = method === 'D' ? JSON.stringify({ action: 'write', text }) : text;
    const { launch, calls } = await fixture(() => reply);
    const task = await launch(method);
    expect(task.state).toBe('failed');
    expect(task.problem).toContain('控制标记');
    expect(task.problem).not.toContain('测试内容');
    expect(calls).toHaveLength(1);
    expect(task.finalHash).toBeUndefined();
    expect(task.steps[0].task.usage?.outputTokens).toBe(5);
    expect(task.steps[0].rejected?.hash).toBe(hashText(reply));
    expect(task.steps[0].text).toBeUndefined();
  }
);
it('试改夹带模型标记时仍保留经通读的初稿，不送污染稿去匿名取舍', async () => {
  const { launch, calls } = await fixture((n) => ['修改', review, '二次[im_start]'][n - 1]);
  const run = await launch('B');
  expect(run.state).toBe('failed');
  expect(run.finalHash).toEqual(run.steps[0].hash);
  expect(run.steps[1].reviewedHash).toEqual(run.finalHash);
  expect(run.steps[2].rejected?.text).toBe('二次[im_start]');
  expect(calls).toHaveLength(3);
});
