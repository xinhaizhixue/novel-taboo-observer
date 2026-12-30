import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectService } from '../electron/main/project.js';
import { ContextAssembler } from '../electron/main/context.js';
import { excludeAutomaticChapters, writerReferences } from '../src/lib/context-pack.js';
import type { ObserverComment } from '../src/shared/types.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('任务上下文中的研究资料', () => {
  it('优先纳入任务点名的章节范围和当前计划，不被旧规划与长工作台历史挤掉', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-context-explicit-range-'));
    roots.push(root);
    const project = new ProjectService('context-explicit-range');
    await project.create({ root, title: '续写资料选择', kind: 'novel' });
    await project.writeFile('planning/滚动规划.md', '历史快照。\n' + '人物计划和当前情节。'.repeat(400));
    await project.writeFile('planning/current-plan.md', '这里是目前有效的计划，旧规划仅供追溯。');
    for (let chapter = 23; chapter <= 26; chapter += 1) {
      await project.writeFile(`manuscript/第${chapter}章.md`, chapter === 26 ? '# 第26章' : `# 第${chapter}章\n${'相邻场景人物行动。'.repeat(330)}`);
    }
    const timestamp = '2026-09-20T00:00:00.000Z';
    const comment: ObserverComment = {
      id: 'large-open-comment', issueType: '衔接', severity: 'suggestion', summary: '尚待处理的历史问题。'.repeat(1700), evidence: '正文', suggestedAction: '结合具体场景判断', status: 'open', reviewCount: 0,
      anchor: { filePath: 'manuscript/第一章.md', start: 0, end: 1, quote: '#', prefix: '', suffix: '', snapshotId: 'snapshot', snapshotHash: 'hash' },
      messages: [], createdAt: timestamp, updatedAt: timestamp
    };
    await project.eventStore.append('comment.created', comment as never, 'observer');
    const pack = await new ContextAssembler(project).build({ task: '续写第26章，先阅读第23—25章和 planning/current-plan.md。', filePath: 'manuscript/第26章.md', content: '# 第26章', budget: 28_000 });
    for (const source of ['manuscript/第23章.md', 'manuscript/第24章.md', 'manuscript/第25章.md', 'planning/current-plan.md']) {
      expect(pack.items.find((item) => item.source === source)).toMatchObject({ included: true, reason: expect.stringContaining('本次任务明确引用') });
    }
    expect(pack.characters).toBeLessThanOrEqual(pack.budget);
  });

  it('引用远处资料时优先选择，并在预算不足时明确列出未纳入的引用', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-context-explicit-gap-'));
    roots.push(root);
    const project = new ProjectService('context-explicit-gap');
    await project.create({ root, title: '引用预算', kind: 'novel' });
    await project.writeFile('research/人物原型.txt', '原型访谈。'.repeat(350));
    await project.writeFile('manuscript/第101章.md', '最后一次会面。'.repeat(500));
    const assembler = new ContextAssembler(project);
    const enough = await assembler.build({ task: '对照 research/人物原型.txt 和第101章，检查当前人物动机。', filePath: 'manuscript/第200章.md', content: '# 第200章', budget: 12_000 });
    expect(enough.items.find((item) => item.source === 'research/人物原型.txt')?.included).toBe(true);
    expect(enough.items.find((item) => item.source === 'manuscript/第101章.md')?.included).toBe(true);
    const limited = await assembler.build({ task: enough.task, filePath: 'manuscript/第200章.md', content: '# 第200章\n' + '当前正文'.repeat(850), budget: 4_000 });
    expect(limited.items.find((item) => item.kind === 'current-buffer')?.included).toBe(true);
    expect(limited.gaps.some((gap) => gap.includes('research/人物原型.txt') && gap.includes('预算'))).toBe(true);
    expect(limited.gaps.some((gap) => gap.includes('manuscript/第101章.md') && gap.includes('预算'))).toBe(true);
    expect(limited.characters).toBeLessThanOrEqual(limited.budget);
  });

  it('把旧评论的新理由连同适用范围带入后续 Agent 上下文', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-context-feedback-'));
    roots.push(root);
    const project = new ProjectService('context-feedback');
    await project.create({ root, title: '反馈上下文', kind: 'novel' });
    for (let index = 0; index < 5; index += 1) {
      const timestamp = `2026-08-30T00:00:0${index}.000Z`;
      const comment: ObserverComment = {
        id: `feedback-${index}`, issueType: '节奏', severity: 'suggestion', summary: '节奏建议', evidence: '原文证据', suggestedAction: '调整节奏', status: 'intentional', reviewCount: 0,
        anchor: { filePath: 'manuscript/第一章.md', start: 0, end: 1, quote: '#', prefix: '', suffix: '', snapshotId: 'snapshot', snapshotHash: 'hash' },
        messages: [{ id: `reason-${index}`, source: 'author', body: '有意保留', createdAt: timestamp }], createdAt: timestamp, updatedAt: timestamp
      };
      await project.eventStore.append('comment.created', comment as never, 'observer');
    }
    const first = (await project.state()).comments[0];
    const reason = '本章保留安静收束；仅适用于这次场景，不是全书通用规则。';
    await project.eventStore.append('comment.updated', { ...first, messages: [...first.messages, { id: 'supplement', source: 'author', body: reason, createdAt: '2026-08-31T00:00:00.000Z' }, { id: 'review-1', source: 'observer', body: '解释一', createdAt: '2026-08-31T00:00:01.000Z' }, { id: 'review-2', source: 'observer', body: '解释二', createdAt: '2026-08-31T00:00:02.000Z' }] } as never, 'author');
    const pack = await new ContextAssembler(project).build({ task: '继续下一场景', budget: 12_000 });
    const item = pack.items.find(({ kind, included }) => kind === 'author-feedback' && included);
    expect(item?.included).toBe(true);
    const state = JSON.parse(item!.content);
    expect(state.recentAuthorFeedback.map((comment: { id: string }) => comment.id)).toEqual(['feedback-0', 'feedback-4', 'feedback-3']);
    expect(state.recentAuthorFeedback[0].latestAuthorFeedback.body).toBe(reason);
    expect(state.recentAuthorFeedback[0].status).toBe('intentional');
  });

  it('Researcher 产物可被相关任务选入，并明确不等于正典', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-context-research-'));
    roots.push(root);
    const project = new ProjectService('context-research');
    await project.create({ root, title: '研究上下文', kind: 'novel' });
    await project.writeFile('research/栖山城档案.md', '# 栖山城档案\n\n五十三年前发生碑型协议事故，来源仍待交叉验证。');
    for (let index = 0; index < 12; index += 1) await project.writeFile(`manuscript/资料干扰-${index}.md`, `# 干扰正文\n\n栖山城事故相关讨论 ${'普通正文'.repeat(180)}`);
    const file = (await project.state()).files.find((item) => item.path === 'research/栖山城档案.md');
    expect(file?.category).toBe('research');
    const pack = await new ContextAssembler(project).build({ task: '核对栖山城碑型协议事故', budget: 4_000 });
    const research = pack.items.find((item) => item.source === 'research/栖山城档案.md');
    expect(research).toMatchObject({ included: true, kind: 'research' });
    expect(research?.reason).toContain('尚不等于正典');
  });

  it('大量高相关研究资料不会把正典、规划和工作台状态全部挤出预算', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-context-essential-'));
    roots.push(root);
    const project = new ProjectService('context-essential');
    await project.create({ root, title: '长篇上下文', kind: 'novel', idea: '冷点群与回程节点' });
    await project.writeFile('canon/故事正典.md', '回程节点只能供一人使用。');
    for (let index = 0; index < 18; index += 1) await project.writeFile(`research/冷点研究-${index}.md`, `# 冷点研究\n\n冷点群 回程节点 多目标谱 ${'相关研究'.repeat(220)}`);
    const pack = await new ContextAssembler(project).build({ task: '核对冷点群与回程节点多目标谱', budget: 4_000 });
    expect(pack.items.some((item) => item.included && item.kind === 'canon')).toBe(true);
    expect(pack.items.some((item) => item.included && item.kind === 'planning')).toBe(true);
    expect(pack.items.some((item) => item.included && item.kind === 'workbench-state')).toBe(true);
    expect(pack.characters).toBeLessThanOrEqual(pack.budget);
  });

  it('超长结构化状态不会挤掉当前章之前的两章正文', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-context-recent-chapters-'));
    roots.push(root);
    const project = new ProjectService('context-recent-chapters');
    await project.create({ root, title: '长篇临近正文', kind: 'novel', idea: '临时上限与新额定' });
    await project.writeFile('manuscript/第405章.md', `# 第405章\n\n${'公开责任与历史批准。'.repeat(180)}`);
    await project.writeFile('manuscript/第406章.md', `# 第406章\n\n${'共同基金与先赔后归责。'.repeat(180)}`);
    await project.writeFile('manuscript/第407章.md', `# 第407章\n\n${'临时上限不能变成新额定。'.repeat(180)}`);
    await project.writeFile('manuscript/第三卷/第152章.md', `# 第152章\n\n${'完全无关的旧卷内容。'.repeat(180)}`);
    for (let index = 0; index < 24; index += 1) {
      await project.eventStore.append('fact.upsert', { id: `fact-long-${index}`, category: 'world-rule', subject: `临时上限规则${index}`, statement: `临时上限、当前额定、责任账与历史批准必须分开。${'结构化长事实'.repeat(40)}`, status: 'author-confirmed', evidence: [{ filePath: 'manuscript/第407章.md', quote: '临时上限不能变成新额定。' }], updatedAt: new Date().toISOString() }, 'author');
    }
    const current = await project.readFile('manuscript/第407章.md');
    const pack = await new ContextAssembler(project).build({ task: '续写标签模板把临时上限错写成新额定的召回', filePath: current.path, content: current.content, budget: 28_000 });
    expect(pack.items.find((item) => item.kind === 'workbench-state')?.characters).toBeLessThan(8_000);
    expect(pack.items.find((item) => item.source === 'manuscript/第405章.md')?.included).toBe(true);
    expect(pack.items.find((item) => item.source === 'manuscript/第406章.md')?.included).toBe(true);
    expect(pack.items.find((item) => item.source === 'manuscript/第三卷/第152章.md')?.included ?? false).toBe(false);
    expect(pack.characters).toBeLessThanOrEqual(pack.budget);
  });
});

it('从一章改稿的预览移除额外正文，重新组装保留前后指定章和原稿，不新添正文', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'novel-pick-'));
  roots.push(root);
  const project = new ProjectService('writer-pick');
  await project.create({ root, title: '取材', kind: 'novel' });
  const paths = Array.from({ length: 8 }, (_, i) => `manuscript/第${i + 1}章.md`);
  for (const [i, file] of paths.entries()) await project.writeFile(file, '对照这些稿子。' + i);
  const filePath = paths[3];
  const input = {
    role: 'writer' as const, mode: 'compress' as const, task: '改短一些。',
    filePath, content: (await project.readFile(filePath)).content,
    writePaths: [filePath], readPaths: [paths[1], paths[2], paths[4]],
  };
  const assembler = new ContextAssembler(project);
  const preview = { ...await assembler.build(input), previewed: true };
  const before = writerReferences(preview)!;
  expect(before.extras.length).toBeGreaterThan(1);
  const edited = excludeAutomaticChapters(preview);
  const rebuilt = await assembler.build(input, edited);
  const selected = (pack: typeof rebuilt) => pack.items.filter(row =>
    row.included && row.source.startsWith('manuscript/')
  ).map(row => row.source).sort();
  expect(selected(rebuilt)).toEqual(paths.slice(1, 5));
  expect(rebuilt.writePaths).toEqual([filePath]);
  expect(selected(preview).length).toBeGreaterThan(4);
  expect(rebuilt.items.filter(t => t.kind === 'manuscript' && t.manual && !t.included)
    .map(t => t.source).sort()).toEqual(before.extras.map(t => t.source).sort());
});

it('分卷重编号时接写按目录先后取材，后卷正文和证据卡须由作者明确带入',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'novel-order-')); roots.push(root);
 const project=new ProjectService('order-test');
 await project.create({root,title:'顺序夹具',kind:'novel'});
 const prior='manuscript/第一卷/第十九章.md';
 const current='manuscript/第一卷/第二十章.md';
 const future='manuscript/第二卷/第一章.md';
 const quote='章青终于读到倒戳的日期。';
 await project.writeFile(prior,'章青还没收到样单。');
 await project.writeFile(current,'章青在等邮差。');
 await project.writeFile(future,quote);
 const file=await project.readFile(current);
 await project.eventStore.append('fact.upsert',{id:'later',category:'knowledge',subject:'章青',statement:'章青已经看出邮戳造假。',status:'text-explicit',evidence:[{filePath:future,quote}],updatedAt:'2026-01-02'} as never,'author');
 const input={role:'writer' as const,mode:'continue' as const,task:'接着写章青等信，先别揭晓。',filePath:current,content:file.content,writePaths:[current]};
 const assembler=new ContextAssembler(project);
 const pack=await assembler.build(input);
 const data=pack.items.filter(item=>item.included).map(item=>item.content).join('\n');
 expect(data).toContain('还没收到样单');
 expect(data).not.toContain('倒戳');
 expect(data).not.toContain('邮戳造假');
 const aware=await assembler.build({...input,readPaths:[future]});
 expect(aware.items.find(item=>item.source===future)?.included).toBe(true);
 expect(aware.items.find(item=>item.source===future)?.title).toContain('后文');
 expect(aware.items.find(item=>item.kind==='workbench-state')?.content).toContain('邮戳造假');
 const old=JSON.parse(aware.items.find(item=>item.kind==='workbench-state')!.content).relevantFacts[0];
 expect(old.status).toBe('unverified');
 expect(old.scope).toContain('不能当作事实');
 expect(aware.items.find(item=>item.kind==='workbench-state')?.content).toContain('后文');
 const option=aware.items.find(item=>item.source===future)!;
 option.manual=true;option.included=false;
 const removed=await assembler.build({...input,readPaths:[future]},aware);
 expect(removed.items.find(item=>item.source===future)?.included).toBe(false);
 expect(removed.items.filter(item=>item.included).map(item=>item.content).join('')).not.toMatch(/倒戳|邮戳造假/);
});


it('风格文档只使用生效段，停用、候选标题下的子段和行内候选不传给写作或审阅，磁盘原件保持可追溯',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'xuzhou-effective-style-'));roots.push(root);
 const project=new ProjectService('effective-style');
 await project.create({root,title:'测试',kind:'novel'});
 const source='canon/作品风格.md';
 const text=['# 风格','## 已确认规则','保留南方口音','## 候选规则（需作者确认）','第一人称','### 子段','戏谑',
  '## 角色声音','姐姐只叫小名','- [候选] 只说反话','  连带内容','- 奶奶说慢些','## 已拒绝','世界观碎片','## 临时例外','只有下雨时会说完整句。'].join('\r\n');
 const original=await project.writeFile(source,text);
 for(const role of ['writer','observer','editor'] as const){
   const pack=await new ContextAssembler(project).build({role,task:'检查风格',readPaths:[source],budget:28000});
   const item=pack.items.find(row=>row.source===source);
   expect(item).toMatchObject({included:true,hash:original.hash,reason:expect.stringContaining('生效部分')});
   expect(item!.content).toContain('保留南方口音');
   expect(item!.content).toContain('姐姐只叫小名');
   expect(item!.content).toContain('奶奶说慢些');
   expect(item!.content).toContain('只有下雨时');
   expect(item!.content).not.toMatch(/第一人称|戏谑|反话|连带内容|世界观碎片/);
   expect(item!.characters).toBe(item!.content.length);
 }
 expect((await project.readFile(source)).content).toBe(text);
});

it('不识别的作者档案不能把原文或内部字段作为风格指令发出，材料提示缺口',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'style-invalid-'));
  roots.push(root);
  const project=new ProjectService('invalid-guidance');
  await project.create({root,kind:'novel',title:'档案兼容性'});
  await project.linkAuthorProfile({schemaVersion:12,id:'later',name:'旧版作者',
    updatedAt:'2026',rules:[{id:'x',category:'voice',text:'不应带出此段',status:'confirmed',
      evidence:['正文痕迹'],createdAt:'2026',updatedAt:'2026'}]});
  const pack=await new ContextAssembler(project).build({task:'续写',role:'writer'});
  expect(pack.items.some(row=>row.kind==='author-profile')).toBe(false);
  expect(JSON.stringify(pack)).not.toMatch(/不应带出此段|正文痕迹/);
  expect(pack.gaps.join('')).toContain('作者档案无法读取');
});

it('修在前句后，旧引文还在也不会把已解决、已失效或未选的问题再发给写手。保留反对和留白',async()=>{
 const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'novel-context-closed-'));
 roots.push(projectRoot);
 const project = new ProjectService('closed-feedback');
 await project.create({root:projectRoot,title:'取舍与旧意见',kind:'novel'});
 const filePath='manuscript/第五章.md',quote='她把它关上。',content='# 第五章\n叔叔推开窗。\n'+quote;
 await project.writeFile(filePath,content);
 const source=await project.readFile(filePath);
 const stamp='2026-10-04T01:05:00.000Z';
 const statuses=['resolved','obsolete','accepted','partial','unresolved','deferred','intentional','rejected'] as const;
 for(const [i,status] of statuses.entries()){
   const createdAt=stamp.replace(':00.',':0'+(8-i)+'.');
   const comment:ObserverComment={
    id:'note-'+i,status,summary:'曾有意见'+i,issueType:'动作',evidence:quote,suggestedAction:'交代位置',severity:'suggestion',
    anchor:{filePath,start:content.indexOf(quote),end:content.length,quote,prefix:'',suffix:'',snapshotId:'shot',snapshotHash:source.hash},
    reviewCount:0,createdAt,updatedAt:createdAt,messages:[{id:'entry-'+i,source:'author',intent:'decision',body:'取舍理由'+i,decisionQuote:quote,hasReason:true,createdAt}]
   };
   await project.eventStore.append('comment.created',comment as never,'author');
 }
 const assembler=new ContextAssembler(project);
 const choices=async(role:'observer'|'writer',mode?:'revise'|'continue',commentIds?:string[])=>{
    const pack=await assembler.build({role,mode,task:'理顺指代',filePath,content,writePaths:role==='writer'?[filePath]:[],intent:{adapterId:'codex',completionCriteria:[],commentIds}});
    return pack.items.filter(r=>r.included && r.kind==='author-feedback').flatMap(r=>JSON.parse(r.content).recentAuthorFeedback.map((f:{id:string})=>f.id));
 };
 for (const mode of ['revise','continue'] as const)expect(await choices('writer',mode)).toEqual(['note-6','note-7']);
 expect(await choices('writer','revise',['note-3'])).toEqual(['note-3','note-6','note-7']);
 const observed=await choices('observer');
 expect(observed).not.toContain('note-0');
 expect(observed).not.toContain('note-1');
 const delayed='叔叔回过头。\n'+content;
 await project.writeFile(filePath,delayed);
 const next=await assembler.build({role:'observer',task:'复查',content:delayed,filePath});
 const feedback=next.items.find(row=>row.kind==='author-feedback')!;
 expect(feedback.content).not.toMatch(/曾有意见[0-5]/);
 expect(feedback.content).toContain('取舍理由7');
});

it('准备材料就区分缺失的指定参考、只有章题的参考和可续写的空章', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-explicit-sources-'));
  roots.push(root);
  const project = new ProjectService('explicit-sources');
  await project.create({ root, title: '选章测试', kind: 'novel' }, [
    { path: '第一章.md', content: '# 第一章\n\n测试内容。' },
    { path: '第二章.md', content: '# 第二章 标题\n\n<!-- 仅有备注 -->' },
  ]);
  const filePath = 'manuscript/第一章.md',
    blank = 'manuscript/第二章.md';
  const assembler = new ContextAssembler(project);
  const input = {
    role: 'writer' as const,
    task: '只写本章',
    writePaths: [filePath],
    filePath,
    content: (await project.readFile(filePath)).content,
  };
  const missing = 'manuscript/第三章.md';
  await expect(assembler.build({ ...input, readPaths: [missing] })).rejects.toThrow(/找不到.*第三章/);
  await expect(
    assembler.build({ ...input, writePaths: [missing], filePath: missing, sourceKeys: { [missing]: missing } })
  ).rejects.toThrow(/找不到.*第三章/);
  await expect(assembler.build({ ...input, writePaths: [filePath, missing] })).rejects.toThrow(
    /找不到.*第三章/
  );
  await expect(assembler.build({ ...input, readPaths: [blank] })).rejects.toThrow(/第二章.*没有正文/);
  await expect(
    assembler.build({
      ...input,
      writePaths: [blank],
      filePath: blank,
      content: (await project.readFile(blank)).content,
    })
  ).resolves.toMatchObject({ writePaths: [blank] });
});
