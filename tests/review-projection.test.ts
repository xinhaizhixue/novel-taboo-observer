import { expect, it } from 'vitest';
import { reusableReading } from '../src/shared/reused-reading';
import { readingFixture } from './reading-fixture';
import { projectReview } from '../electron/main/review-projection';
import { firstReadingDigest } from '../electron/main/reading-recovery';
import type { AgentTaskRecord } from '../src/shared/types';
const file = 'manuscript/1.md';
const body = '她打开门，收了伞。';
function fixture() {
  const report = readingFixture([file], 'h', body);
  const call = { phase: '独立阅读', startedAt: '2', endedAt: '3', promptCharacters: 120 };
  const reader = {
    id: 'reader',
    role: 'observer',
    state: 'completed',
    snapshotHash: 'h',
    endedAt: '3',
    calls: [call, { ...call, phase: '依据复核' }],
  } as AgentTaskRecord;
  const context = {
    tasks: new Map([[reader.id, reader]]),
    texts: new Map([[file, body]]),
    positions: new Map([[file, 0]]),
    hashes: { [file]: 'h' },
  };
  return { report, reader, context };
}
it('复原的报告须逐字验证逐章引文和判断，不修改磁盘原件', () => {
  const { report, context } = fixture();
  report.assessments[0].evidence = [{ filePath: file, quote: '她并没有开门。' }];
  const projected = projectReview(report, context);
  expect(projected.status).toBe('incomplete');
  expect(projected.gaps.join('')).toContain('正文证据');
  expect(report.status).toBe('clear');
  expect(report.gaps).toEqual([]);
});
it('任务状态和正文版本独立校验，后来的中断与改稿不能沿用之前的已读', () => {
  const { report, reader, context } = fixture();
  expect(projectReview(report, context).status).toBe('clear');
  reader.state = 'failed';
  expect(projectReview(report, context).status).toBe('incomplete');
  reader.state = 'completed';
  reader.calls!.pop();
  expect(projectReview(report, context).status).toBe('incomplete');
  context.hashes[file] = 'next';
  expect(projectReview(report, context).stale).toBe(true);
});
it('复查引文即使存在，失效坐标或缺失的旧意见也不能自动归档作者的待办', () => {
  const { report, context } = fixture();
  const quote = '开门';
  const target = { filePath: file, commentId: 'opinion', version: 'accept' };
  const result = {
    ...target,
    result: 'resolved' as const,
    reason: '开门的动作已经出现了。',
    quote,
    anchor: {
      filePath: file,
      quote,
      snapshotId: '1',
      snapshotHash: 'h',
      start: 2,
      end: 4,
      prefix: '她打',
      suffix: '，',
    },
  };
  report.recheckTargets = [{ ...target, quote: '门', summary: '动作缺失', suggestion: '补足' }];
  report.rechecks = [result];
  expect(projectReview(report, context).rechecks?.[0].result).toBe('resolved');
  const assumed = projectReview({...report, status:'incomplete',coldResolutions:[{
    filePath:file,quote:'收了伞。',decision:'author-choice',reason:'有意保留',evidence:[],
  }]},context);
  expect(assumed.status).toBe('incomplete');
  expect(assumed.reuseBlocked).toBe(true);
  expect(assumed.rechecks?.[0].result).toBe('unknown');
  expect(assumed.rechecks?.[0].reason).toContain('原句可以定位');
  expect(assumed.gaps.join()).not.toContain('无法在当前正文中唯一定位');
  for (const changed of [
    { ...report, recheckTargets: [] },
    { ...report, recheckTargets: [...report.recheckTargets,...report.recheckTargets] },
    { ...report, rechecks: [result,{...result,result:'unresolved' as const}] },
    { ...report, sources: [{...report.sources[0],referenceOnly:true}] },
    { ...report, rechecks: [{ ...result, anchor: { ...result.anchor, start: 3 } }] },
  ]) {
    const projected = projectReview(changed, context);
    expect(projected.rechecks?.[0].result).toBe('unknown');
    expect(projected.status).toBe('incomplete');
  }
});
it('盲读证据全部集中在一段，不能算全章', () => {
  const { report, context } = fixture();
  context.texts.set(file, body.repeat(200));
  report.coldReading!.readings[0].understanding = body.repeat(10);
  const gap = projectReview(report, context);
  expect(gap.gaps.join('')).toContain('覆盖全部');
});
it('早期任务没有反向关联时，核对原报告点名的 Writer、交付版本、任务范围与两次阅读，绝不借用另一轮', () => {
  const { report, reader, context } = fixture();
  const writer = {
    id: 'writer',
    role: 'writer',
    state: 'completed',
    workId: 'part',
    deliveryHashes: { [file]: 'h' },
    changedFiles: [file],
  } as AgentTaskRecord;
  report.sourceWriterTaskId = writer.id;
  reader.workId = 'part';
  reader.scope = [file];
  delete reader.snapshotHash;
  expect(projectReview(report, context).status).toBe('incomplete');
  context.tasks.set(writer.id, writer);
  expect(projectReview(report, context).status).toBe('clear');
  writer.deliveryHashes![file] = 'changed';
  expect(projectReview(report, context).status).toBe('incomplete');
  writer.deliveryHashes![file] = 'h';
  reader.checkedWriterId = 'someone-else';
  expect(projectReview(report, context).status).toBe('incomplete');
  delete reader.checkedWriterId;
  reader.workId = 'other';
  expect(projectReview(report, context).status).toBe('incomplete');
});
it('未送审的任务单独记录预期版本，不把申请当已读。旧记录从交付稿找回版本', () => {
  const { report, context } = fixture();
  const attempt = {...report, taskId:'',status:'failed' as const,sources:[],sourceWriterTaskId:'draft',omittedPaths:[file]};
  const writer = {id:'draft',role:'writer',state:'completed',changedFiles:[file],deliveryHashes:{[file]:'h'}} as AgentTaskRecord;
  context.tasks.set('draft',writer);
  const projected = projectReview(attempt,context);
  expect(projected).toMatchObject({status:'failed',stale:false,sources:[],requestedHashes:{[file]:'h'}});
  expect(attempt.requestedHashes).toBeUndefined();
  context.hashes[file]='author';
  expect(projectReview(attempt,context).stale).toBe(true);
  const current={...attempt,requestedHashes:{[file]:'author'}};
  expect(projectReview(current,context).stale).toBe(false);
  context.hashes[file]='removed';
  expect(projectReview(current,context).stale).toBe(true);
});
it('连读未发起时参考的前一章变动或中途插章，失败只在历史可见',()=>{
  const {report,context}=fixture();
  const before='manuscript/0.md';
  const ctx={...context,hashes:{[before]:'head',[file]:'h'},positions:new Map([[before,0],[file,1]])};
  const attempt={...report,taskId:'',scope:'sequence' as const,status:'failed' as const,sources:[],requestedPaths:[before,file],requestedHashes:{...ctx.hashes}};
  expect(projectReview(attempt,ctx).stale).toBe(false);
  ctx.positions.set(file,2);
  expect(projectReview(attempt,ctx).stale).toBe(true);
  ctx.positions.set(file,1);
  ctx.hashes[before]='next';
  expect(projectReview(attempt,ctx).stale).toBe(true);
});
it('手动改稿后可明确复核原任务。关联任务必须真实交付且包含所核对章节',()=>{
  const {report,reader,context}=fixture();
  const writer = {id:'writer',role:'writer',state:'completed',changedFiles:[file],deliveryHashes:{[file]:'earlier'}} as AgentTaskRecord;
  reader.checkedWriterId=report.sourceWriterTaskId=writer.id;
  reader.scope=[file];
  expect(projectReview(report,context).status).toBe('incomplete');
  context.tasks.set(writer.id,writer);
  expect(projectReview(report,context).status).toBe('clear');
  writer.changedFiles=['manuscript/2.md'];
  expect(projectReview(report,context).status).toBe('incomplete');
  writer.changedFiles=[file];
  writer.state='failed';
  expect(projectReview(report,context).status).toBe('incomplete');
});

it('旧报告缺失盲读疑点处理、有无关回复、保留却无对应意见或旁证不符时不显示完整',()=>{
 const {report,context}=fixture();
 const evidence={filePath:file,quote:'她打开门'};
 report.coldReading!.readings[0].frictions=[{quote:evidence.quote,difficulty:'谁打开了门',suggestion:'添加主语'}];
 const decision={...evidence,decision:'dismiss',reason:'已有主语'};
 const read=(replies:typeof report.coldResolutions)=>projectReview({...report,coldResolutions:replies},context);
 expect(read([decision]).status).toBe('clear');
 for(const answers of [[],[{...decision,decision:'retain'}],[decision,{...decision,quote:'收了伞。'}],[{...decision,reason:''}]]){
  expect(read(answers).status).toBe('incomplete');
 }
 const anchor={commentId:'op',...evidence,start:0,end:evidence.quote.length,evidence:[{filePath:file,quote:'她收好书。'}]};
 expect(projectReview({...report,status:'findings',commentIds:['op'],coldResolutions:[{...decision,decision:'retain'}],
   commentSources:[anchor]},context).status).toBe('incomplete');
});

it('单独复核的报告必须与原初读的任务、逐字范围、调用记录和内容相符，不能靠复用字段补造首遍',()=>{
 const {report,reader,context}=fixture();
 const base={...report,id:'first',status:'incomplete' as const,windowing:'prose-v1' as const,gaps:['缺证'],taskId:'old'};
 const origin={...reader,id:'old',workId:'w',scope:[file],promptVersion:'2026.12.16.14',materialSummary:[{source:file,hash:'h',characters:body.length,title:'审阅正文',truncated:false}]};
 reader.workId='w';reader.calls=reader.calls!.slice(1);reader.reusedReadingId=base.id;
 report.reusedReadingId=base.id;report.windowing='prose-v1';
 context.tasks.set(origin.id,origin);
 const scope={...context,reports:new Map([[base.id,base]])};
 expect(projectReview(report,scope).status).toBe('clear');
 expect(projectReview(report,context).status).toBe('incomplete');
 expect(projectReview({...report,coldReading:{readings:[]}},scope).status).toBe('incomplete');
 expect(projectReview({...report,coldReading:{readings:[{...report.coldReading!.readings[0],understanding:'另一份完整而不同的初读意见'}]}},scope).status).toBe('incomplete');
 for(const patch of [{workId:'else'},{calls:[]},{state:'failed' as const},{materialSummary:[]},{snapshotHash:'old'},{reusedReadingId:'x'}]){
   context.tasks.set(origin.id,{...origin,...patch});
   expect(projectReview(report,scope).status).toBe('incomplete');
 }
 context.tasks.set(origin.id,origin);
 for(const patch of [{stale:true},{sources:[{hash:'other',filePath:file}]},{sourceRemoved:true},{status:'clear' as const},{reusedReadingId:'x'}]){
   const reports=new Map([[base.id,{...base,...patch}]]);
   expect(projectReview(report,{...scope,reports}).status).toBe('incomplete');
 }
 expect(projectReview(report,scope).status).toBe('clear');
});

it('超时的首读凭据须与原文、原报告及任务对应，原失败保留，冒用或替换会阻断复核',()=>{
  const {report,reader,context}=fixture();
  const base={...report,id:'initial',status:'failed' as const,windowing:'prose-v1' as const,taskId:'original'};
  const original={...reader,id:base.taskId,state:'failed' as const,workId:'w',scope:[file],promptVersion:'v',
    materialSummary:[{source:file,hash:'h',characters:body.length,title:'章',truncated:false}],
    coldReadAfterTimeout:firstReadingDigest(base)};
  context.tasks.set(original.id,original);
  const first=projectReview(base,context);
  expect(first.status).toBe('failed');
  expect(reusableReading(first,original,'w')).toBe(true);
  for(const patch of [{changedFiles:[file]},{finalMessage:'部分返回'},{coldReadAfterTimeout:undefined},
    {state:'cancelled' as const},{calls:original.calls!.slice(1)}])
    expect(reusableReading(first,{...original,...patch},'w')).toBe(false);
  reader.workId='w';
  reader.calls=reader.calls!.slice(1);
  reader.reusedReadingId=base.id;
  report.reusedReadingId=base.id;
  report.windowing='prose-v1';
  const scope={...context,reports:new Map([[base.id,base]])};
  expect(projectReview(report,scope).status).toBe('clear');
  const altered={...base,coldReading:{readings:[{...base.coldReading!.readings[0],understanding:'改写过的阅读意见'}]}};
  expect(projectReview(altered,context).reuseBlocked).toBe(true);
  scope.reports.set(base.id,altered);
  expect(projectReview({...report,coldReading:altered.coldReading},scope).status).toBe('incomplete');
});

it('完整报告因证据复原失败产生的缺口不能触发首读复用，原本缺资料的完整首遍仍可用', () => {
  const { report,reader,context }=fixture();
  Object.assign(reader,{workId:'w',scope:[file],promptVersion:'2026.12.16.14',
    materialSummary:[{source:file,hash:'h',characters:body.length,title:'审阅正文',truncated:false}]});
  report.windowing='prose-v1';
  const partial=projectReview({...report,status:'incomplete',gaps:['资料不足']},context);
  expect(reusableReading(partial,reader,'w')).toBe(true);
  for(const change of [{retiredScope:{scope:[file]}},{removedFiles:[file]}])
    expect(reusableReading(partial,{...reader,...change},'w')).toBe(false);
  report.assessments[0].evidence=[{filePath:file,quote:'不存在的原句'}];
  const projected=projectReview(report,context);
  expect(projected).toMatchObject({status:'incomplete',reuseBlocked:true});
  expect(reusableReading(projected,reader,'w')).toBe(false);
  expect(report.reuseBlocked).toBeUndefined();
});

import { projectReviewDesk } from '../electron/main/review-projection';
import { reviewTargets,verifyRechecks } from '../src/shared/recheck';
import type { ObserverComment,ReviewReport } from '../src/shared/types';
function changedAfterCheck(){
  const {report,context,reader}=fixture();
  const source={id:'after',createdAt:'2',editorVersion:0,filePath:file,hash:'h',content:body};
  const comment:ObserverComment={
    id:'old',taskId:'spot',status:'accepted',issueType:'衔接',severity:'suggestion',summary:'开门前后',
    suggestedAction:'让动作连起来',evidence:'动作缺失',reviewCount:0,createdAt:'1',updatedAt:'1',
    messages:[{id:'accepted1',source:'author',createdAt:'1',body:'采纳'}],
    anchor:{filePath:file,quote:'她先收了伞。',start:0,end:6,prefix:'',suffix:'',snapshotId:'before',snapshotHash:'before'}
  };
  const targets=reviewTargets([comment],[source]);
  report.recheckTargets=targets;
  report.rechecks=verifyRechecks(targets,[{commentId:comment.id,filePath:file,quote:'收了伞。',result:'resolved',reason:'顺序已经清楚。'}],[source]);
  context.hashes[file]='later';
  context.texts.set(file,'到了。'+body);
  const read=(records: ReviewReport[]=[report])=>projectReviewDesk([comment],records,context);
  return {comment,source,context,reader,report,read};
}

it('另改一句后，复查过且依据仍唯一的意见不回到待办，也不把新稿算作通过', () => {
  const { read, comment, source, context } = changedAfterCheck();
  const { comments, reviews } = read();
  expect(reviews[0].stale).toBe(true);
  expect(comments[0]).toMatchObject({
    status: 'accepted',
    version: 'historical',
    pastRecheck: { reportId: 'report', result: 'resolved', quote: '收了伞。' },
  });
  expect(comments[0].anchor).toEqual(comment.anchor);
  expect(comments[0].messages).toEqual(comment.messages);
  expect(reviewTargets(comments, [{ ...source, content: context.texts.get(file)!, hash: 'later' }])).toEqual(
    []
  );
  expect(comment.version).toBeUndefined();
  context.hashes[file] = 'before';
  context.texts.set(file, comment.anchor.quote);
  expect(read().comments[0].version).toBe('current');
});

it('只改相邻章，主章原句和较远的补叙一直同时存在，保留上一次解决记录但精读已过期', () => {
  const { comment, source, context, report, read } = changedAfterCheck();
  const next = 'manuscript/2.md';
  const passage = comment.anchor.quote + '她把书包挂在墙上。'.repeat(8) + body;
  source.content = passage;
  context.texts.set(file, passage);
  Object.assign(context.hashes, { [file]: source.hash, [next]: 'new' });
  context.positions.set(next, 1);
  report.sources.push({ filePath: next, referenceOnly: true, hash: 'old' });
  report.rechecks = verifyRechecks(report.recheckTargets!, [{...report.rechecks![0], quote:body}], [source]);
  expect(report.rechecks[0].result).toBe('resolved');
  const original: ReviewReport = {
    ...readingFixture([file], 'before'), id: 'opening', taskId: comment.taskId!, createdAt:'1',
    status: 'findings', commentIds: [comment.id],
    commentSources: [{ commentId:comment.id, filePath:file, quote:comment.anchor.quote,
      start:0, end:comment.anchor.quote.length, evidence:[{filePath:file,quote:'进门的时候。'}] }],
  };
  const inspect = () => read([original, report]);
  const projected = inspect();
  expect(projected.reviews[1].stale).toBe(true);
  expect(projected.comments[0]).toMatchObject({version:'historical',status:'accepted',
    pastRecheck:{reportId:report.id,result:'resolved'}});
  expect(read([report]).comments[0].version).toBe('needs-review');
  context.hashes[file]='rewritten';
  expect(inspect().comments[0].version).toBe('needs-review');
  context.hashes[file]=source.hash;
  context.texts.set(file,'变过。' + passage);
  expect(inspect().comments[0].version).toBe('needs-review');
  context.texts.set(file,passage);
  original.commentSources![0].evidence.push({filePath:next,quote:'她站在雨里。'});
  expect(inspect().comments[0].version).toBe('needs-review');
});

it('旧核实依据消失、重复、被注释，旧问题复现或作者后来改主意，绝不能沿用结束记录', () => {
  const { read, comment, context, report, reader } = changedAfterCheck();
  for (const text of ['她拿着伞。', body + body, '<!--' + body + '-->', comment.anchor.quote + body]) {
    context.texts.set(file, text);
    expect(read().comments[0].version).toBe('needs-review');
  }
  context.texts.set(file, body + '后一句。');
  const check = report.rechecks![0];
  for (const newer of [
    { ...check, result: 'unresolved' as const },
    { ...check, result: 'unknown' as const, quote: '', anchor: undefined },
  ])
    expect(
      read([report, { ...report, id: 'second', createdAt: '4', rechecks: [newer] }]).comments[0].version
    ).toBe('needs-review');
  for (const patch of [
    { sourceRemoved: true },
    { recheckTargets: [] },
    { gaps: ['不完整'] },
    { rechecks: [check, check] },
    {
      rechecks: [
        { ...check, anchor: { ...check.anchor!, start: check.anchor!.start + 1, end: check.anchor!.end + 1 } },
      ],
    },
  ]) {
    expect(read([{ ...report, ...patch }]).comments[0].version).toBe('needs-review');
  }
  reader.state = 'failed';
  expect(read().comments[0].version).toBe('needs-review');
  reader.state = 'completed';
  comment.messages.push({ id: 'later', source: 'author', createdAt: '5', body: '再改一次' });
  expect(read().comments[0].version).toBe('needs-review');
});
