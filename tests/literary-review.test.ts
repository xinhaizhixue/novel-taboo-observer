import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectService } from '../electron/main/project.js';
import { deliveryGroups } from '../src/shared/review-plan.js';
import { addReviewReferences, buildReviewBundle, finishReview, pendingReview, validateReviewQuotes, writerReviewOutcome } from '../electron/main/literary-review.js';
import { hashText } from '../electron/main/utils.js';
import { REVIEW_DIMENSIONS } from '../src/shared/constants.js';
import { reviewPins, reviewVersions } from '../src/shared/review-selection.js';
import { coldReadingPrompt, contextualReading } from '../electron/main/agents/review-instructions.js';
import { isFullReading, latestReadingByChapter } from '../src/shared/review-state.js';
import type { ObserverRunRequest } from '../src/shared/types.js';
import { normalizeReviewQuotes } from '../electron/main/review-quotes.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'literary-review-')); roots.push(root);
  const project = new ProjectService('review-test');
  await project.create({ root, title: '审阅测试', kind: 'novel' });
  for (const [name, text] of [['第一章', '她把杯子放下。'], ['第2章', '杯子仍在桌上。'], ['第三章', '他问她要去哪里。'], ['第4章', '她没有回答，推门走了。'], ['第五章', '门外的街道空了。'], ['第6章', '另一段故事。']]) await project.writeFile(`manuscript/${name}.md`, `# ${name}\n${text}`);
  const file = await project.readFile('manuscript/第五章.md');
  const input: ObserverRunRequest = { adapterId: 'codex', mode: 'manual', reviewScope: 'sequence', reviewWindow: 5, reportId: 'test-report', snapshot: { id: 'snapshot', filePath: file.path, hash: file.hash, content: file.content, editorVersion: 1, createdAt: new Date().toISOString() } };
  const bundle = await buildReviewBundle(project, input);
  input.coldReading = { readings: bundle.sources.map(s => ({filePath:s.filePath,quote:s.content,understanding:'本段交代人物的眼前行动，并为后续场景提供衔接。',sceneTrace:[{windowIndex:1,quote:s.content,placeAndPeople:'人物位于当前场景',immediateGoal:'完成眼前行动',actionAndResult:'动作引出下一状态',bridge:'与相邻段落继续衔接',clarity:'clear' as const,readerQuestion:''}],frictions:[]})) };
  return { project, input: { ...input, bundle }, bundle };
}
function chapterReadings(input: ObserverRunRequest) { return input.bundle!.sources.map((source) => ({ filePath: source.filePath, change: '本章的场景推进。', evidence: [{ filePath: source.filePath, quote: source.content }] })); }
function completeAssessments(input: ObserverRunRequest) {
  return Object.keys(REVIEW_DIMENSIONS).map((dimension) => ({ dimension, status: 'clear', finding: '已检查此段动作与回应。', evidence: [{ filePath: input.snapshot.filePath, quote: '门外的街道空了。' }, { filePath: input.bundle!.sources[0].filePath, quote: '她把杯子放下。' }] }));
}
describe('有证据的文学审阅', () => {
  it('额外对照仅在第二遍进入，须有两章的原句，不把对照章或中间章记作已审', async () => {
    const { project, input } = await fixture();
    const main = input.snapshot.filePath;
    const extra = 'manuscript/第一章.md';
    const files = (await project.state()).files;
    const marker = reviewVersions(files, main, 'chapter', [main], extra);
    expect(Object.keys(marker.referenceHashes)).toEqual(['manuscript/第4章.md', 'manuscript/第6章.md', extra]);
    const request: ObserverRunRequest = {
      ...input, ...marker, reviewScope: 'chapter', earlierReference: extra, reviewPaths: [main],
      coldReading: { readings: input.coldReading!.readings.filter((row) => row.filePath === main) },
    };
    expect(reviewPins(request)).toEqual(marker);
    const bundle = await buildReviewBundle(project, request);
    request.bundle = bundle;
    expect(bundle.requestedPaths).toEqual([extra, 'manuscript/第4章.md', main, 'manuscript/第6章.md']);
    expect(bundle.sources.filter((row) => !row.referenceOnly).map((row) => row.filePath)).toEqual([main]);
    expect(coldReadingPrompt(request)).not.toContain('她把杯子放下');
    expect(contextualReading(request, '')).toContain('她把杯子放下');
    expect(validateReviewQuotes(bundle, { filePath: extra, quote: '她把杯子放下。' }).reason).toBeTruthy();
    const pending = pendingReview(request, 'selected');
    const data = {
      chapterReadings: chapterReadings(request).filter((row) => row.filePath === main),
      assessments: completeAssessments(request),
    };
    const result = finishReview(pending, bundle, data, [], []);
    expect(result.status).toBe('clear');
    expect(isFullReading(result)).toBe(true);
    expect([...latestReadingByChapter([result]).keys()]).toEqual([main]);
    const world = data.assessments.find((row) => row.dimension === 'world')!;
    world.evidence = world.evidence.slice(0, 1);
    const gap = finishReview(pending, bundle, data, [], []);
    expect(gap.status).toBe('incomplete');
    expect(gap.gaps.join('')).toContain('对照章');
    expect(isFullReading({ ...result, assessments: gap.assessments })).toBe(false);
    for (const patch of [
      { mode: 'automatic' as const }, { reviewScope: 'sequence' as const }, { earlierReference: main },
      { referenceHashes: {} }, { earlierReference: 'manuscript/第4章.md' },
      { earlierReference: 'manuscript/第6章.md' }, { earlierReference: 'planning/备忘.md' },
    ]) await expect(buildReviewBundle(project, { ...request, ...patch })).rejects.toThrow('对照章');
    expect(() => reviewPins({ ...request, referenceHashes: {} })).toThrow('对照章');
    expect(() => reviewPins({ ...request, mode: 'review' })).toThrow('对照章');
    expect(() => reviewVersions(files, main, 'chapter', [main], 'manuscript/第4章.md')).toThrow('对照章');
    expect(() => reviewVersions(files.map((r) => r.path === extra ? { ...r, textLength: 48000 } : r),
      main, 'chapter', [main], extra)).toThrow('48,000');
    await expect(buildReviewBundle(project, request, bundle.characters - 1)).rejects.toThrow('对照章');
    await project.writeFile(extra, '前文已经换了一稿。');
    await expect(buildReviewBundle(project, request)).rejects.toThrow('对照章');
  });
  it('格式处理后的证据仍须通过完整六项、逐章与错章校验', async () => {
    const { input, bundle } = await fixture();
    const report = pendingReview(input, 'quoted-evidence');
    const parsed = {
      comments: [],
      assessments: completeAssessments(input).map((row) => ({ ...row, evidence: row.evidence.map((item) => ({ ...item, quote: `“${item.quote}”` })) })),
      chapterReadings: chapterReadings(input).map((row) => ({ ...row, evidence: row.evidence.map((item) => ({ ...item, quote: `“${item.quote}”` })) }))
    };
    expect(finishReview(report, bundle, parsed, [], []).status).toBe('incomplete');
    const normalized = normalizeReviewQuotes(parsed, bundle.sources, 'context');
    expect(normalized.normalizations.length).toBeGreaterThan(0);
    expect(finishReview(report, bundle, normalized.value, [], []).status).toBe('clear');
    parsed.chapterReadings[1].evidence[0].filePath = parsed.chapterReadings[0].filePath;
    expect(finishReview(report, bundle, normalizeReviewQuotes(parsed, bundle.sources, 'context').value, [], []).status).toBe('incomplete');
  });
  it('混合中文数字章节按自然顺序读取连续五章全文，不把后一章误纳入', async () => {
    const { bundle } = await fixture();
    expect(bundle.sources.map((source) => source.filePath)).toEqual(['manuscript/第一章.md', 'manuscript/第2章.md', 'manuscript/第三章.md', 'manuscript/第4章.md', 'manuscript/第五章.md']);
    expect(bundle.sources[0].content).toContain('她把杯子放下。');
    expect(bundle.gaps).toEqual([]);
  });
  it('两章联合审读只要求已选两章的完整比较，单章仍不能冒充跨章审读', async () => {
    const { project, input } = await fixture();
    const second = await project.readFile('manuscript/第2章.md');
    const request = { ...input, reviewWindow: 2, snapshot: { ...input.snapshot, filePath: second.path, content: second.content, hash: second.hash } };
    const bundle = await buildReviewBundle(project, request);
    expect(bundle.sources.map((source) => source.filePath)).toEqual(['manuscript/第一章.md', 'manuscript/第2章.md']);
    expect(bundle.gaps).toEqual([]);
    const evidence = bundle.sources.map((source) => ({ filePath: source.filePath, quote: source.content }));
    const review = { ...request, bundle, coldReading: { readings: input.coldReading!.readings.filter((reading) => bundle.sources.some((source) => source.filePath === reading.filePath)) } };
    const parsed = { assessments: Object.keys(REVIEW_DIMENSIONS).map((dimension) => ({ dimension, status: 'clear', finding: '仅比较这两章的衔接与推进。', evidence })), chapterReadings: chapterReadings(review) };
    expect(finishReview(pendingReview(review, 'two-chapter-review'), bundle, parsed, [], []).status).toBe('clear');
    const first = bundle.sources[0];
    const single = await buildReviewBundle(project, { ...request, snapshot: first });
    expect(single.sources).toHaveLength(1);
    expect(single.gaps.some((gap) => gap.includes('无法完成跨章比较'))).toBe(true);
  });
  it('当前未保存快照优先，超预算整章明确列缺口，拒绝伪造快照哈希', async () => {
    const { project, input } = await fixture();
    const content = '# 第五章\n作者尚未保存的新句。';
    const next = { ...input, snapshot: { ...input.snapshot, content, hash: hashText(content) } };
    const bundle = await buildReviewBundle(project, next, content.length + 1);
    expect(bundle.sources).toHaveLength(1); expect(bundle.sources[0].content).toBe(content);
    expect(bundle.omittedPaths).toHaveLength(4); expect(bundle.gaps.length).toBeGreaterThan(0);
    await expect(buildReviewBundle(project, { ...next, snapshot: { ...next.snapshot, hash: 'fabricated' } })).rejects.toThrow('哈希');
  });
  it('空评论、缺维度、重复维度、虚构证据均不能被标成已完整检查', async () => {
    const { input, bundle } = await fixture(); const report = pendingReview(input, 'task');
    expect(finishReview(report, bundle, { comments: [], summary: '没问题' }, [], []).status).toBe('incomplete');
    const assessments = completeAssessments(input);
    expect(finishReview(report, bundle, { assessments, chapterReadings: chapterReadings(input) }, [], []).status).toBe('clear');
    expect(finishReview(report, bundle, { assessments: [...assessments, assessments[0]] }, [], []).status).toBe('incomplete');
    assessments[0].evidence[0].quote = '正文里没有这句话';
    expect(finishReview(report, bundle, { assessments, chapterReadings: chapterReadings(input) }, [], []).status).toBe('incomplete');
  });
  it('跨章证据逐字验证，无法定位的意见保留，重复短引文不任意选第一处', async () => {
    const { input, bundle } = await fixture();
    expect(validateReviewQuotes(bundle, { filePath: bundle.sources[0].filePath, quote: '她把杯子放下。', evidenceQuotes: [{ filePath: bundle.sources[1].filePath, quote: '杯子仍在桌上。' }] }).reason).toBe('');
    expect(validateReviewQuotes(bundle, { filePath: bundle.sources[0].filePath, quote: '她把杯子放下。', evidenceQuotes: [{ filePath: bundle.sources[1].filePath, quote: '不存在' }] }).reason).toContain('辅助');
    const missing = [{ filePath: 'manuscript/第五章.md', quote: '不存在', summary: '一条未定位意见', reason: '引文不匹配' }];
    const report = finishReview(pendingReview(input, 'task'), bundle, { assessments: completeAssessments(input), chapterReadings: chapterReadings(input) }, [], missing);
    expect(report.unanchored).toEqual(missing); expect(report.status).toBe('incomplete');
    const repeated = { ...bundle, sources: [{ ...input.snapshot, content: '嗯。嗯。' }] };
    expect(validateReviewQuotes(repeated, { filePath: input.snapshot.filePath, quote: '嗯。', start: 8, end: 10 }).reason).toContain('重复');
  });
  it('报告落盘后，任一被引用章节改变或删除都会使整份报告过期', async () => {
    const { project, input, bundle } = await fixture();
    await project.eventStore.append('review.report', finishReview(pendingReview(input, 'task'), bundle, { assessments: completeAssessments(input), chapterReadings: chapterReadings(input) }, [], []) as never, 'observer');
    expect((await project.state()).reviews?.[0].stale).toBe(false);
    await project.writeFile('manuscript/第2章.md', '杯子已经被拿走。');
    expect((await project.state()).reviews?.[0].stale).toBe(true);
  });
  it('批量重写按窗口覆盖每个实际改动文件，单文件正常精读', () => {
    const files = Array.from({ length: 15 }, (_, index) => `manuscript/第${index + 1}章.md`);
    const changed = files.filter((_, index) => [0, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14].includes(index));
    const chapters=files.map(path=>({path,bodyCharacters:1000,category:'manuscript',textLength:1200} as import('../src/shared/types.js').ProjectFile));
    const targets=deliveryGroups(chapters,changed,false);
    expect(targets.groups.flat()).toEqual(changed);
    expect(deliveryGroups(chapters,[files[0]],false).groups).toEqual([[files[0]]]);
  });
});

it('逐章阅读证明不可缺失；联合判断不能只用最后一章替全段背书', async () => {
  const { input, bundle } = await fixture();
  const report = pendingReview(input, 'task');
  expect(finishReview(report, bundle, { assessments: completeAssessments(input) }, [], []).gaps.some((gap) => gap.includes('逐章阅读'))).toBe(true);
  const assessments = completeAssessments(input).map((row) => ({ ...row, evidence: row.evidence.slice(0, 1) }));
  const result = finishReview(report, bundle, { assessments, chapterReadings: chapterReadings(input) }, [], []);
  expect(result.status).toBe('incomplete');
  expect(result.assessments.find((row) => row.dimension === 'pacing')?.status).toBe('insufficient');
});

it('Writer交付不等于写作要求达成：未达成或漏检不能因空评论而通过', async () => {
  const { input, bundle } = await fixture();
  const report = pendingReview({ ...input, sourceWriterTaskId: 'writer', writingRequirements: '改变场景结构，而非新增解释。' }, 'task');
  const base = { assessments: completeAssessments(input), chapterReadings: chapterReadings(input) };
  expect(finishReview(report, bundle, base, [], []).status).toBe('incomplete');
  const evidence = [{ filePath: input.snapshot.filePath, quote: '门外的街道空了。' }];
  expect(finishReview(report, bundle, { ...base, taskAlignment: { status: 'unmet', finding: '场景结构尚未变化。', evidence } }, [], []).status).toBe('findings');
  expect(finishReview(report, bundle, { ...base, taskAlignment: { status: 'met', finding: '正文满足了约定要求。', evidence } }, [], []).status).toBe('clear');
});

it('手动复查和自动审阅共用完成条件，必须覆盖所有改动章且不能使用旧版报告', async () => {
  const { input, bundle } = await fixture();
  const report = finishReview(pendingReview({ ...input, sourceWriterTaskId: 'writer' }, 'review'), bundle, { assessments: completeAssessments(input), chapterReadings: chapterReadings(input), taskAlignment: { status: 'met', finding: '已核对', evidence: [{ filePath: input.snapshot.filePath, quote: '门外的街道空了。' }] } }, [], []);
  expect(writerReviewOutcome('writer', ['manuscript/第五章.md'], [report]).complete).toBe(true);
  expect(writerReviewOutcome('writer', ['manuscript/第五章.md'], [{ ...report, protocolVersion: 3 }]).complete).toBe(false);
  expect(writerReviewOutcome('writer', ['manuscript/第五章.md', 'manuscript/第6章.md'], [report]).complete).toBe(false);
  expect(writerReviewOutcome('writer', ['manuscript/第五章.md'], [{ ...report, stale: true }]).complete).toBe(false);
  expect(writerReviewOutcome('different-writer', ['manuscript/第五章.md'], [report]).complete).toBe(false);
});

it('任务要求核对中的补充引文按启动哈希核验，不能单靠参考材料代替本章依据', async () => {
  const { project, input, bundle } = await fixture();
  const hashes = await project.hashFiles(['manuscript/第6章.md']);
  const parsed = { taskAlignment: { status: 'met', finding: '已核对补充章', evidence: [{ filePath: 'manuscript/第6章.md', quote: '另一段故事。' }] } };
  await addReviewReferences(project, bundle, parsed, hashes,[{kind:'manuscript',included:true,source:'manuscript/第6章.md',
    hash:hashes['manuscript/第6章.md'],content:'另一段故事。',truncated:true} as never]);
  expect(bundle.sources.find((source) => source.filePath === 'manuscript/第6章.md')?.referenceOnly).toBe(true);
  const report = finishReview(pendingReview({ ...input, bundle, sourceWriterTaskId: 'writer' }, 'task'), bundle, { ...parsed, assessments: completeAssessments(input), chapterReadings: chapterReadings(input) }, [], []);
  expect(report.taskAlignment?.status).toBe('insufficient');
  parsed.taskAlignment.evidence.push({ filePath:input.snapshot.filePath,quote:'门外的街道空了。' });
  expect(finishReview(pendingReview({ ...input, bundle, sourceWriterTaskId:'writer' }, 'task'),bundle,{ ...parsed,assessments:completeAssessments(input),chapterReadings:chapterReadings(input) },[],[]).taskAlignment?.status).toBe('met');
});

it('未打开的章节改稿后，旧引文评论立即失效，历史事件仍保留', async () => {
  const { project, input } = await fixture();
  const quote = '门外的街道空了。';
  await project.eventStore.append('comment.created', { id: 'old-comment', issueType: '连贯', severity: 'warning', summary: '旧问题', evidence: quote, suggestedAction: '调整', status: 'open', reviewCount: 0, messages: [], createdAt: '2026-09-08T00:00:00Z', updatedAt: '2026-09-08T00:00:00Z', anchor: { filePath: input.snapshot.filePath, start: input.snapshot.content.indexOf(quote), end: input.snapshot.content.length, quote, prefix: '', suffix: '', snapshotId: input.snapshot.id, snapshotHash: input.snapshot.hash } }, 'observer');
  await project.writeFile(input.snapshot.filePath, '# 第五章\n她走进了热闹的街市。');
  const first = (await project.state()).comments[0];
  const second = (await project.state()).comments[0];
  expect(first.status).toBe('stale');
  expect(second.updatedAt).toBe(first.updatedAt);
  const event = (await project.eventStore.all()).find((event) => event.type === 'comment.created');
  expect((event?.payload as { status: string }).status).toBe('open');
});

it('新的任务上下文包含有效审阅观察，并排除改稿后过期的摘要', async () => {
  const { ContextAssembler } = await import('../electron/main/context.js');
  const { project, input, bundle } = await fixture();
  const report = finishReview(pendingReview(input, 'task'), bundle, { assessments: completeAssessments(input), chapterReadings: chapterReadings(input), summary: '已经发生的场景变化' }, [], []);
  await project.eventStore.append('review.report', report as never, 'observer');
  const build = ()=>new ContextAssembler(project).build({ task:'继续下一章', budget:28000 });
  const unverified=await build();
  expect(unverified.items.filter(item=>item.kind==='workbench-state')).toEqual([]);
  await project.eventStore.append('agent.task',{id:'task',role:'observer',state:'completed',adapterId:'codex',startedAt:report.createdAt,endedAt:report.completedAt,objective:'阅读',changedFiles:[],scope:bundle.requestedPaths} as never,'observer');
  const pack = await build();
  const state = JSON.parse(pack.items.find((item) => item.kind === 'workbench-state')!.content);
  expect(state.literaryReviews[0]).toMatchObject({ sourceId: report.id, authority: 'review-observation' });
  const earlier=bundle.sources[0];
  const writing=await new ContextAssembler(project).build({task:'接着写',filePath:earlier.filePath,content:earlier.content,role:'writer',mode:'continue',writePaths:[earlier.filePath]});
  expect(writing.items.filter(item=>item.kind==='workbench-state')).toEqual([]);
  await project.writeFile(input.snapshot.filePath, '改稿后的新场景');
  const next = await new ContextAssembler(project).build({ task: '继续下一章', budget: 28000 });
  expect(next.items.filter(item=>item.kind==='workbench-state')).toEqual([]);
});

it('首次阅读疑点不能被第二遍静默丢弃，保留须有评论，排除须给理由', async () => {
 const {input,bundle}=await fixture();const report=pendingReview(input,'cold-test');
 const original=input.coldReading!.readings.find(r=>r.filePath===input.snapshot.filePath)!;
 report.coldReading={readings:[...input.coldReading!.readings.filter(r=>r.filePath!==input.snapshot.filePath),{...original,quote:'门外的街道空了。',frictions:[{quote:'门外的街道空了。',difficulty:'衔接有疑点',suggestion:'核对前文'}]}]};
 const parsed={assessments:completeAssessments(input),chapterReadings:chapterReadings(input)};
 expect(finishReview(report,bundle,parsed,[],[]).status).toBe('incomplete');
 const row={filePath:input.snapshot.filePath,quote:'门外的街道空了。',decision:'dismiss',reason:'前文已明确离开室内，没有缺少动作。'};
 expect(finishReview(report,bundle,{...parsed,coldResolutions:[row]},[],[]).status).toBe('clear');
 expect(finishReview(report,bundle,{...parsed,coldResolutions:[{...row,decision:'retain'}]},[],[]).status).toBe('incomplete');
});

function resolutionFixture(content = '“慢点！”她拉住同伴的袖口。\n“把包放下。”他指了指椅子。') {
  const filePath = 'manuscript/第一章.md';
  const snapshot = { filePath, content, id: 'draft', editorVersion: 1, hash: hashText(content), createdAt: new Date(0).toISOString() };
  const bundle = {
    sources: [snapshot], characters: content.length, budget: 8192, scope: 'chapter' as const,
    omittedPaths: [], requestedPaths: [filePath], gaps: []
  };
  const stops = ['慢点！', '把包放下。'];
  const evidence = [{ filePath, quote: content }];
  const report = pendingReview({
    snapshot, bundle, mode: 'manual', adapterId: 'codex', reportId: 'r1',
    coldReading: { readings: [{
      filePath, quote: content, understanding: '先叫同伴留步，又叫同伴把手里的包放下。',
      frictions: stops.map(quote => ({ quote, difficulty: '动作依据够不够？', suggestion: '核对上下句。' })),
      sceneTrace: [{ windowIndex: 1, quote: content, placeAndPeople: '同伴身边', immediateGoal: '叫停',
        actionAndResult: '一句话让对方停下', bridge: '随即提出要求', clarity: 'clear', readerQuestion: '' }]
    }] }
  }, 'read-test');
  const parsed = {
    chapterReadings: [{ filePath, change: '由叫停到提出具体要求。', evidence }],
    comments: [{ filePath, quote: '“把包放下。”' }],
    assessments: Object.keys(REVIEW_DIMENSIONS).map(dimension => ({
      dimension, status: 'clear', finding: '按本章原句核过。', evidence
    })),
    coldResolutions: [
      { filePath, quote: '“慢点！”她拉住同伴的袖口。', decision: 'dismiss', reason: '拉住袖口能说明叫停的意图。' },
      { filePath, quote: '“把包放下。”', decision: 'retain', reason: '没听出要放在哪里。' }
    ]
  };
  return { parsed, report, bundle };
}

it('审阅不能借补充证据读取同系列另一部或作品协作指令',async()=>{
  const {project,bundle}=await fixture();
  const from='manuscript/work-2/第一章.md';
  const saved=await project.writeFile(from,'隔离样品',undefined,true);
  const manifest={...project.activeManifest,kind:'series' as const,activeWorkId:'work-1',
    works:[{...project.activeManifest.works[0],id:'work-1',manuscriptRoot:'manuscript/work-1'}]};
  let reads=0;
  const scoped={activeManifest:manifest,readFile:async(path:string)=>{reads++;return project.readFile(path)}} as ProjectService;
  await addReviewReferences(scoped,bundle,{comments:[{filePath:from},{filePath:'AGENTS.md'}]},{[from]:saved.hash,'AGENTS.md':'test'});
  expect(reads).toBe(0);
  expect(bundle.sources.some(item=>item.filePath===from)).toBe(false);
  expect(bundle.gaps.join('')).toContain('可核对范围');
});

it('仓库里真实存在的原句，没送给审阅者也不能成为本次引文',async()=>{
  const {project,bundle}=await fixture();
  const filePath='manuscript/第6章.md';
  const hashes=await project.hashFiles([filePath]);
  await addReviewReferences(project,bundle,{comments:[{evidenceQuotes:[{filePath,quote:'另一段故事。'}]}]},hashes);
  expect(bundle.sources.some(row=>row.filePath===filePath)).toBe(false);
  expect(bundle.gaps.join('')).toContain('材料');
});
it('在已审范围中间新增一章实际正文，旧联合结论不再算作当前连读，只有章题时不受影响',async()=>{
  const {project,input,bundle}=await fixture();
  const report=finishReview(pendingReview(input,'test'),bundle,{assessments:completeAssessments(input),chapterReadings:chapterReadings(input)},[],[]);
  await project.eventStore.append('review.report',report as never,'observer');
  const extra='manuscript/第二章 续.md';
  await project.writeFile(extra,'# 插入段落\n');
  expect((await project.state()).reviews?.[0].stale).toBe(false);
  await project.writeFile(extra,'# 插入段落\n这里的动作发生在两章之间。');
  const changed=await project.state();
  expect(changed.files.filter(f=>f.category==='manuscript').map(f=>f.path).indexOf(extra)).toBeLessThan(5);
  expect(changed.reviews?.[0].stale).toBe(true);
});

it('风格文档可引用过滤后的多个生效段，不得用磁盘上候选段冒充已发证据',async()=>{
 const {project,bundle}=await fixture();
 const filePath='canon/作品风格.md';
 const active='## 已确认规则\n保留方言。\n## 角色声音\n只叫小名。';
 const saved=await project.writeFile(filePath,active.replace('## 角色声音','## 候选规则\n句尾押韵。\n## 角色声音'));
 const accept=(content:string)=>addReviewReferences(project,bundle,{comments:[{filePath}]},{[filePath]:saved.hash},[{kind:'canon',included:true,source:filePath,hash:saved.hash,content}] as never);
 await accept('句尾押韵。');
 expect(bundle.sources.some(row=>row.filePath===filePath)).toBe(false);
 await accept(active);
 expect(bundle.sources.find(row=>row.filePath===filePath)?.content).toBe(active);
});

import {reviewResult} from '../electron/main/agents/review-result';
import {EventChanges} from '../electron/main/events';

it('跨章旁证可以在报告中随意见核对，同一条证据不重复，原件不写额外内容',async()=>{
 const {project,input,bundle}=await fixture();
 const filePath=input.snapshot.filePath;
 const support={filePath:bundle.sources[3].filePath,quote:'她没有回答，推门走了。'};
 const note={filePath,quote:'门外的街道空了。',evidenceQuotes:[support,support,{filePath,quote:'门外的街道空了。'}],
   summary:'她在哪里停步',evidence:'未说明有没有走到门外',issueType:'衔接',suggestedAction:'确认需要交代的位置',severity:'suggestion'};
 const changes=new EventChanges();
 const {report}=await reviewResult(project,input,{summary:'这一处值得核对',comments:[note],
   assessments:completeAssessments(input),chapterReadings:chapterReadings(input)},'read-again',{},changes);
 expect(report?.status).toBe('findings');
 expect(report?.commentSources).toEqual([{commentId:report!.commentIds[0],filePath,quote:note.quote,
    start:input.snapshot.content.indexOf(note.quote),end:input.snapshot.content.indexOf(note.quote)+note.quote.length,evidence:[support]}]);
 await changes.commit(project.eventStore);
 expect((await project.state()).reviews.at(-1)?.commentSources).toEqual(report?.commentSources);
 expect((await project.readFile(filePath)).content).toBe(input.snapshot.content);
});

it('批注里的句子不能冒充逐章、意见、维度、交付或复查依据，同一句出现在两处也须核对偏移',()=>{
 const content='<!--她先离开。谁也没看见。-->她先离开。雨下了一夜。';
 const {report,bundle,parsed}=resolutionFixture(content);
 const filePath=report.primaryFile;
 const hidden={filePath,quote:'谁也没看见。'};
 const main={filePath,quote:'雨下了一夜。'};
 const same={filePath,quote:'她先离开。',start:4,end:9};
 expect(validateReviewQuotes(bundle,{...main,evidenceQuotes:[hidden]}).reason).toContain('辅助');
 expect(validateReviewQuotes(bundle,same).reason).not.toBe('');
 const start=content.lastIndexOf(same.quote);
 expect(validateReviewQuotes(bundle,{...same,start,end:start+same.quote.length}).reason).toBe('');
 const reading=report.coldReading!.readings[0];reading.quote=main.quote;reading.sceneTrace![0].quote=main.quote;reading.frictions=[];
 const clean={...parsed,comments:[],coldResolutions:[],assessments:parsed.assessments.map(row=>({...row,evidence:[main]})),
    chapterReadings:[{filePath,change:'她先行离开',evidence:[main]}]};
 expect(finishReview(report,bundle,clean,[],[]).status).toBe('clear');
 for(const patch of [
   {chapterReadings:[{...clean.chapterReadings[0],evidence:[hidden]}]},
   {assessments:clean.assessments.map((row,i)=>i?row:{...row,evidence:[hidden]})}
 ])expect(finishReview(report,bundle,{...clean,...patch},[],[]).status).toBe('incomplete');
 const writer={...report,sourceWriterTaskId:'writer'};
 expect(finishReview(writer,bundle,{...clean,taskAlignment:{status:'met',finding:'已写清楚',evidence:[hidden]}},[],[]).status).toBe('incomplete');
});

it('初读因果疑点可凭当时已经可见的线索排除，后文解释、重复原句和空回应不能替代依据',()=>{
 const content='她把伞递给小妹。小妹迎着雨跑了。半小时后才说伞没有撑开。';
 const {report,bundle,parsed}=resolutionFixture(content);
 const filePath=report.primaryFile;
 const question={filePath,quote:'小妹迎着雨跑了。'};
 const reading=report.coldReading!.readings[0];
 reading.frictions=[{quote:question.quote,difficulty:'她手里怎么有了伞',suggestion:'回看递伞动作'}];
 reading.sceneTrace![0]={...reading.sceneTrace![0],quote:question.quote,clarity:'unclear',readerQuestion:'伞从哪来？'};
 const reply={...question,decision:'dismiss',reason:'前一句已经把伞交到小妹手中',evidence:[{filePath,quote:'她把伞递给小妹。'}]};
 const resolve=(coldResolutions:unknown[])=>finishReview(report,bundle,{...parsed,comments:[],coldResolutions},[],[]);
 const result=resolve([reply]);
 expect(result.status).toBe('clear');
 expect(result.coldResolutions).toEqual([reply]);
 for(const evidence of [[],[question],[{filePath,quote:'伞没有撑开。'}],[{filePath,quote:'有人递了伞。'}]]){
  expect(resolve([{...reply,evidence}]).status).toBe('incomplete');
 }
 expect(resolve([reply,{...reply,quote:'她把伞递给小妹。'}]).status).toBe('incomplete');
});

it('同一句里动作、对白各有独立回答时，可共用一条准确定位的意见',()=>{
  const sentence='他接过伞，问她：“还去吗？”';
  const {report,bundle,parsed}=resolutionFixture(sentence+'\n她没动。');
  const reading=report.coldReading!.readings[0];
  const {filePath}=reading;
  const direct={filePath,quote:sentence};
  const questions=['他接过伞','还去吗？'];
  reading.frictions=questions.map(quote=>({quote,difficulty:'为什么',suggestion:'核查前因'}));
  const answers=questions.map(quote=>({filePath,quote,decision:'retain',reason:'缺少之前的约定'}));
  const review=(coldResolutions=answers,comments:unknown[]=[direct])=>finishReview(
    report,bundle,{...parsed,comments,coldResolutions},['op'],[]
  );
  expect(review().status).toBe('findings');
  expect(review(answers.slice(1)).status).toBe('incomplete');
  expect(review([{...answers[0],quote:sentence}]).status).toBe('incomplete');
  expect(review(answers,[{filePath,quote:sentence+'\n她没动。'}]).status).toBe('incomplete');
  expect(review(answers,[{filePath,quote:'她没动。',evidenceQuotes:[direct]}]).status).toBe('incomplete');
  report.commentSources=[{...direct,start:0,end:sentence.length,commentId:'op',evidence:[]}];
  expect(review().status).toBe('findings');
  reading.frictions[1].quote='接过伞';
  expect(review([answers[0],{...answers[1],quote:'接过伞'}]).status).toBe('incomplete');
});

it('初读认出仍未解决的旧问题，直接引用旧意见本次复查的证据，不要求新建一条重复意见',()=>{
  const { report, bundle, parsed }=resolutionFixture();
  const {filePath,quote}=parsed.comments[0];
  report.commentSources=[];
  report.recheckTargets=[{commentId:'issue',filePath,quote,version:'1',summary:'放在哪里',suggestion:'标出位置'}];
  const resolve=(result:string,q=quote)=>finishReview(report,bundle,{...parsed,comments:[],rechecks:[{commentId:'issue',filePath,quote:q,result,reason:'位置仍不明确'}]},[],[]);
  expect(resolve('unresolved').status).toBe('findings');
  expect(resolve('partial').status).toBe('findings');
  expect(resolve('partial','慢点！').status).toBe('incomplete');
  expect(resolve('resolved').status).toBe('incomplete');
});

it('只能靠下一句倒推的对白不能用改写建议或另一章的后果当排除依据',()=>{
  const {report,bundle,parsed}=resolutionFixture();
  const reading=report.coldReading!.readings[0];
  const {filePath}=reading;
  const quote=reading.frictions[1].quote;
  reading.dialogueChecks=[{quote,basis:'later-text',priorEvidence:'',intendedAction:'把包放在椅子上'}];
  const answer=(cue:string)=>finishReview(report,bundle,{...parsed,comments:[],coldResolutions:[
    parsed.coldResolutions[0],{...parsed.coldResolutions[1],decision:'dismiss',evidence:[{filePath,quote:cue}]}
  ]},[],[]);
  expect(answer('他指了指椅子。').status).toBe('incomplete');
});

import { RecoveryStore } from '../electron/main/recovery';
import { writerComparison } from '../electron/main/agents/writer-comparison';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { AgentTaskRecord } from '../src/shared/types';

it('交付对照只发送新旧正文，首次填空章不在差异里重复整章，恢复副本保持原样',async()=>{
  const {project,input,bundle}=await fixture();
  const base=await mkdtemp(path.join(os.tmpdir(),'review-comparison-'));roots.push(base);
  const store=new RecoveryStore(base,async()=>DEFAULT_SETTINGS);
  const {projectId}=project.activeManifest;
  const {filePath}=input.snapshot;
  const after='# 第五章\n<!--本周的想法-->\n门外的街道空了。';
  const diff=async (before:string)=>{
    await store.create(projectId,filePath,before,'before-writer',false,project.localCopyId);
    const writer={startHashes:{[filePath]:hashText(before)}} as AgentTaskRecord;
    return writerComparison(base,project,writer,[{...input.snapshot,content:after,hash:hashText(after)}],bundle);
  };
  const before='# 第五章\n<!--私下的想法-->\n街上全是人。';
  const revised=await diff(before);
  expect(revised).not.toContain('想法');
  expect(revised).toContain('-街上全是人。');
  expect(revised).toContain('+门外的街道空了。');
  const empty=await diff('# 第五章\n<!--不公开的备忘-->');
  expect(empty).toContain('没有改前正文');
  expect(empty).not.toMatch(/门外的街道空了|想法|备忘/);
  expect(bundle.comparisonGaps).toBeUndefined();
  expect(await (await store.comparisonReader(project))(filePath,hashText(before))).toBe(before);
});

it('写手交稿与后来改动分开核对，首次从空章开写也能认出交稿后的改动',async()=>{
  const {project,input,bundle}=await fixture();
  const base=await mkdtemp(path.join(os.tmpdir(),'review-after-'));roots.push(base);
  const store=new RecoveryStore(base,async()=>DEFAULT_SETTINGS);
  const {projectId}=project.activeManifest;
  const {filePath}=input.snapshot;
  const before='# 第五章\n<!--之前的批注-->\n窗开了。';
  const delivered='# 第五章\n<!--中间的批注-->\n他打开窗。';
  const current='# 第五章\n<!--现在的批注-->\n他推开窗。';
  const add=(t:string)=>store.create(projectId,filePath,t,'before-writer',false,project.localCopyId);
  await add(before);
  await add(delivered);
  const check=(start:string,final:string,now=current)=>{
    const writer={startHashes:{[filePath]:start},deliveryHashes:{[filePath]:hashText(final)}} as AgentTaskRecord;
    return writerComparison(base,project,writer,[{...input.snapshot,content:now,hash:hashText(now)}],bundle);
  };
  const split=await check(hashText(before),delivered);
  expect(split).not.toContain('批注');
  expect(split).toMatch(/-窗开了。[\s\S]*\+他打开窗。[\s\S]*交稿后[\s\S]*-他打开窗。[\s\S]*\+他推开窗。/);
  expect(split).toContain('不能归给写手');
  const plain=await check(hashText(before),delivered,delivered);
  expect(plain).not.toContain('交稿后');
  expect(plain).toContain('+他打开窗。');
  const empty='# 第五章\n';
  await add(empty);
  for(const start of ['missing',hashText(empty)]){
    const first=await check(start,delivered);
    expect(first).toContain('没有改前正文');
    expect(first).toContain('-他打开窗。');
    expect(first).not.toContain('批注');
  }
  expect(bundle.comparisonGaps).toBeUndefined();
  const missing=await check(hashText(before),'未存的交付');
  expect(missing).not.toContain('+他推开窗。');
  expect(bundle.comparisonGaps?.join('')).toContain('写手交稿');
});

import { projectReview as projectAuthorChoice } from '../electron/main/review-projection';
import type { AgentTaskRecord as ChoiceReader, ObserverComment as AuthorNote, ContextItem as ChoiceItem } from '../src/shared/types';

function decisionFixture(){
 const {report,bundle,parsed}=resolutionFixture();
 const current=parsed.coldResolutions[1];
 const anchor={filePath:current.filePath,quote:'“把包放下。”'};
 const latestAuthorFeedback={id:'choice',source:'author',hasReason:true,body:'拒绝建议：这里故意没让对方知道该放在哪。'};
 const entry={id:'original',status:'rejected',anchor,summary:'说话者没有指明放包的位置',latestAuthorFeedback};
 const comment={...entry,messages:[latestAuthorFeedback]} as unknown as AuthorNote;
 const material={kind:'author-feedback',source:'.novel/events/',included:true,content:JSON.stringify({recentAuthorFeedback:[entry]})} as ChoiceItem;
 const resolution={...current,decision:'author-choice',reason:'确有停顿，正是作者想保留的迟疑。',evidence:[anchor]};
 const response={...parsed,comments:[],coldResolutions:[parsed.coldResolutions[0],resolution]};
 return {report,bundle,response,material,comment,resolution};
}
it('只对本次实际给出的同一处作者取舍保留阅读分歧，不能消掉其他问题或在撤回后沿用',()=>{
 const {report,bundle,response,material,comment}=decisionFixture();
 const result=finishReview(report,bundle,response,[],[],{materials:[material],comments:[comment]});
 expect(result.gaps).toEqual([]);
 expect(result.status).toBe('clear');
 const proof=result.coldResolutions![1].choice;
 expect(proof).toMatchObject({commentId:'original',messageId:'choice'});
 expect(JSON.stringify(proof)).not.toContain('拒绝建议');
 const reader={id:result.taskId,role:'observer',state:'completed',endedAt:'4'} as ChoiceReader;
 const page=bundle.sources[0];
 const context={tasks:new Map([[reader.id,reader]]),comments:new Map([[comment.id,comment]]),texts:new Map([[page.filePath,page.content]]),
   hashes:{[page.filePath]:page.hash},positions:new Map([[page.filePath,0]])};
 expect(projectAuthorChoice(result,context).status).toBe('clear');
 const change={...comment,messages:[{...comment.messages[0],body:'拒绝建议：我另有理由。'}]};
 context.comments.set(change.id,change);
 expect(projectAuthorChoice(result,context).status).toBe('incomplete');
 context.comments.set(comment.id,{...comment,status:'open'});
 expect(projectAuthorChoice(result,context).gaps.join()).toContain('取舍');
 expect(result.status).toBe('clear');
 const issues=structuredClone(response);issues.assessments[0].status='issues';
 expect(finishReview(report,bundle,issues,[],[],{materials:[material],comments:[comment]}).status).toBe('incomplete');
});
it('未给出作者原话、同句多项、非本处、无理由、误引或助手自造凭据时不接受作者取舍',()=>{
 const {report,bundle,response,material,comment,resolution}=decisionFixture();
 const fake={commentId:comment.id,messageId:'choice',hash:'madeup'};
 for(const [materials,comments] of [
   [[],[comment]],[[{...material,included:false}],[comment]],[[material],[]],
   [[material],[{...comment,status:'deferred'}]],[[material],[{...comment,anchor:{...comment.anchor,quote:'慢点！'}}]],
   [[material],[{...comment,messages:[{...comment.messages[0],hasReason:false}]}]],
   [[material],[{...comment,messages:[{...comment.messages[0],body:'拒绝建议：别改语气。'}]}]],
   [[{...material,content:'bad'}],[comment]]
 ] as [ChoiceItem[],AuthorNote[]][]){
   const result=finishReview(report,bundle,{...response,coldResolutions:[response.coldResolutions[0],{...resolution,choice:fake}]},[],[],{materials,comments});
   expect(result.status).toBe('incomplete');
   expect(result.coldResolutions![1].choice).toBeUndefined();
 }
 for(const patch of [{evidence:[]},{evidence:[{...comment.anchor,quote:'慢点！'}]},{reason:''},{quote:'慢点！'}]){
   const parsed={...response,coldResolutions:[response.coldResolutions[0],{...resolution,...patch}]};
   expect(finishReview(report,bundle,parsed,[],[],{materials:[material],comments:[comment]}).status).toBe('incomplete');
 }
});

it('作者取舍只能回答其直接指向的疑点，不能把邻句取舍和另附的正文依据拼成证明',()=>{
 const {report,bundle,response,material,comment,resolution}=decisionFixture();
 const [row]=JSON.parse(material.content).recentAuthorFeedback;
 const checked=(notes:AuthorNote[],answer=resolution)=>finishReview(report,bundle,
   {...response,coldResolutions:[response.coldResolutions[0],answer]},[],[],
   {materials:[{...material,content:JSON.stringify({recentAuthorFeedback:notes.map(n=>({...row,id:n.id,anchor:n.anchor}))})}],comments:notes});
 expect(checked([comment,{...comment,id:'second'}]).status).toBe('incomplete');
 const next={...comment.anchor,quote:'他指了指椅子。'};
 const expanded={...resolution,quote:resolution.quote+next.quote,evidence:[next,comment.anchor]};
 expect(checked([{...comment,anchor:next}],expanded).status).toBe('incomplete');
 const accepted=checked([comment],expanded);
 expect(accepted.status).toBe('clear');
 expect(accepted.coldResolutions![1].choice).toMatchObject({evidenceIndex:1});
});
