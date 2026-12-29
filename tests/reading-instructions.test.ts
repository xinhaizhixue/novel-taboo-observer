import { expect, it } from 'vitest';
import { coldReadingPrompt, coldReadingSchema, observerPrompt, observerSchema, OBSERVER_SCHEMA, COLD_READING_SCHEMA } from '../electron/main/agents/prompts';
import type { ObserverRunRequest } from '../src/shared/types';
import { readingFixture } from './reading-fixture';
const primary = 'manuscript/第二章.md';
const intro = 'manuscript/第一章.md';
const main = {
  filePath: primary,
  content: '她收好伞。<!--余额为零。-->',
  id: 'snapshot-main',
  editorVersion: 1,
  createdAt: '1',
  hash: 'H1',
};
const prior = {
  ...main,
  filePath: intro,
  content: '她去过河边。',
  id: 'snapshot-prior',
  hash: 'H0',
  referenceOnly: true,
};
const input: ObserverRunRequest = {
  snapshot: main,
  mode: 'manual',
  adapterId: 'codex',
  bundle: {
    scope: 'chapter',
    sources: [prior, main],
    requestedPaths: [intro, primary],
    omittedPaths: [],
    characters: 16,
    budget: 500,
    gaps: [],
  },
  coldReading: readingFixture([primary], 'H1', '她收好伞。').coldReading,
};
it('只有联读多个正文时才提供跨章对白依据，单读带参考章仍按原范围阅读', () => {
  const group: ObserverRunRequest = {...input, bundle:{...input.bundle!, scope:'sequence', sources:[{...prior,referenceOnly:false},main]}};
  const bases = (request: ObserverRunRequest) =>
    coldReadingSchema(request).properties.readings.items.properties.dialogueChecks.items.properties.basis.enum;
  expect(bases(group)).toContain('previous-chapter');
  expect(bases(input)).not.toContain('previous-chapter');
  expect(coldReadingPrompt(group)).toMatch(/本章.*prior-text.*上一章.*previous-chapter/);
  expect(coldReadingPrompt(input)).not.toContain('previous-chapter');
  expect(readingVersion(group)).not.toBe(readingVersion(input));
});
it('单章首读区分对白依据和听者的理解，要求从前面的可见文字里摘一处连续原文', () => {
  for (const request of [input, {...input, bundle:undefined}]) {
    const prompt = coldReadingPrompt(request);
    expect(prompt).toMatch(/intendedAction.*priorEvidence.*本章.*这句之前.*逐字.*连续/);
    expect(prompt).toMatch(/不拼接.*其他情况该字段留空/);
    expect(prompt).not.toMatch(/previous-chapter|她去过河边|余额为零/);
  }
  const both = {...input, bundle:{...input.bundle!, sources:[{...prior,referenceOnly:false},main]}};
  expect(coldReadingPrompt(both)).toContain('priorEvidence 逐字摘录对应章的短引句');
  expect(readingVersion(both)).toBe('2026.12.28.72');
});
it('首遍保持读者视角，二遍按真实任务加载模块，不给日常场景附加账本或复查规则', () => {
  const first = coldReadingPrompt({ ...input, question: '作者问伞', writingRequirements: '兑现雨伞线索' });
  expect(first).toContain('她收好伞。');
  expect(first).not.toMatch(/作者问伞|兑现雨伞线索|她去过河边|余额为零/);
  expect(first).toContain('日常动作');
  expect(first).toContain('改变因果');
  const second = observerPrompt(input);
  expect(second).toContain('她去过河边。');
  expect(second).toContain('她收好伞。');
  expect(second).not.toMatch(/场次\/胜负|lastDecision|decisionQuote|两个不同主章|长篇网文|余额为零/);
  expect(second).toContain('coldResolutions');
  expect(second).toContain('无需');
  expect(second).toContain('把前后句连起来念');
  expect(second).toContain('重复句式有回响还是像在报步骤');
  expect(first).not.toContain('重复句式');
  expect(second.length).toBeLessThan(2000);
});
it('跨章比较、任务对照、旧意见与初读处理各用一份原始证据', () => {
  const target = {
    commentId: 'case-id',
    summary: '旧意见摘要',
    quote: '原来的句子',
    suggestion: '补一个动作',
    version: 'v',
    filePath: primary,
  };
  const reading = structuredClone(input.coldReading!);
  reading.readings[0].frictions.push({
    quote: '她收好伞。',
    difficulty: '不知伞从哪里来',
    suggestion: '检查前文',
  });
  const second = observerPrompt({
    ...input,
    writingRequirements: '兑现雨伞线索',
    writingComparison: '差异所在',
    recheckTargets: [target],
    coldReading: reading,
    bundle: { ...input.bundle!, scope: 'sequence', sources: [{ ...prior, referenceOnly: false }, main] },
  });
  for (const marker of [
    '两个不同主章',
    'decisionQuote',
    '差异所在',
    'case-id',
    '兑现雨伞线索',
    '她去过河边。',
    '不知伞从哪里来',
    '此前',
    'evidenceQuotes',
    'unresolved',
  ])
    expect(second.split(marker)).toHaveLength(2);
  expect(OBSERVER_SCHEMA.properties.coldResolutions.items.required).toContain('evidence');
  expect(second).toContain('重复');
  expect(second).toContain('下一句');
  expect(second).toContain('误认');
});

import { readingVersion } from '../electron/main/agents/capabilities';
import { dialogueGaps } from '../electron/main/review-dialogue';

it('初读保留猜测，复核才按信息来源与行动两端判断。改动不作废局部检查和意见解释', () => {
  const task = {
    ...input,
    bundle: {
      ...input.bundle!,
      sources: [{ ...main, content: '航标熄了。副手离开时，屏幕上没有数字。\n广播只传到甲板下。' }],
    },
  };
  const blind = coldReadingPrompt(task);
  expect(blind).toContain('谁在场');
  expect(blind).toContain('两种读法');
  expect(blind).not.toContain('她收好伞');
  expect(blind).not.toContain('她去过河边');
  const later = observerPrompt(task);
  expect(later).toContain('独立推知');
  expect(later).toContain('传递');
  expect(later).toContain('两端');
  expect(later).toContain('推测');
  expect(later).not.toContain('场次/胜负');
  expect(readingVersion(task)).not.toEqual('2026.12.16.5');
  expect(readingVersion({ ...task, mode: 'selection' })).toEqual('2026.12.16.24');
  expect(readingVersion({ ...task, mode: 'selection',question:'哪一种读法？' })).toEqual('2026.12.16.25');
  expect(readingVersion({ ...task, mode: 'automatic' })).toEqual('2026.12.16.5');
  expect(readingVersion({ ...task, mode: 'explain' })).toEqual('2026.12.16.6');
});
it('夹在叙述里的对白也核对听者当时能读到的原句。后文、无依据的倒推和错位的重复均不能混过', () => {
  const check = {
    quote: '换北线。',
    intendedAction: '请改乘北线',
    basis: 'prior-text',
    priorEvidence: '接驳车到了。',
  };
  const text = '站员举起红牌。她在门口说：“换北线。”接驳车到了。';
  const row = { ...input.coldReading!.readings[0], dialogueChecks: [check] };
  expect(dialogueGaps(row, text).join()).toContain('前文依据');
  check.priorEvidence = '站员举起红牌。';
  expect(dialogueGaps(row, text)).toEqual([]);
  check.basis = 'later-text';
  check.priorEvidence = '';
  expect(dialogueGaps(row, text).join()).toContain('倒推');
  row.frictions = [{ quote: '她在门口说：“换北线。”', difficulty: '没听懂换什么', suggestion: '保留悬念' }];
  expect(dialogueGaps(row, text)).toEqual([]);
  check.basis = 'prior-text';
  check.priorEvidence = '中途改线';
  expect(dialogueGaps(row, '她说：“换北线。”中途改线，他也说：“换北线。”').join()).toContain('前文依据');
  check.quote = '他也说：“换北线。”';
  expect(dialogueGaps(row, '她说：“换北线。”中途改线，他也说：“换北线。”')).toEqual([]);
});
it('独立话轮与叙述里同一句反复出现，不能拿得知后的对白当第一次说话的依据', () => {
  const text = '她突然喊：“等。”\n南门还没开。\n“等。”';
  const prior = {
    quote: '等。',
    intendedAction: '让他等等',
    basis: 'prior-text',
    priorEvidence: '南门还没开。',
  };
  const other = { ...prior, basis: 'self-contained', priorEvidence: '' };
  const row = { ...input.coldReading!.readings[0], dialogueChecks: [prior, other] };
  expect(dialogueGaps(row, text).join()).toContain('前文依据');
  row.dialogueChecks.reverse();
  expect(dialogueGaps(row, text)).toEqual([]);
});

it('话轮里的单字要落在完整引语，不能落到旁白的同字、较长的一句对白或后面的另一声应答', () => {
  const reply = {
    quote: '行',
    basis: 'not-a-command',
    intendedAction: '答应明早一起去',
    priorEvidence: '明早六点集合。',
  };
  const row = { ...input.coldReading!.readings[0], dialogueChecks: [reply] };
  const content = '走到银行，他说“先回去也行”。\n她补了一句：“明早六点集合。”他这才点头：“行”。';
  expect(dialogueGaps(row, content)).toEqual([]);
  reply.priorEvidence = '点头后才交钱。';
  expect(dialogueGaps(row, content + '点头后才交钱。他又说“行”。').join()).toContain('前文依据');
});

it('作者要的读感和改稿实际做到的动作分开核实，首读和无关的旧精读仍能独立使用', () => {
  const delivery = { ...input, writingRequirements: '改顺这两句，别再让人物像在背台词。' };
  const second = observerPrompt(delivery);
  expect(second).toContain('读感');
  expect(second).toContain('连读');
  expect(second).toContain('仍然');
  expect(coldReadingPrompt(delivery)).not.toContain('改顺这两句');
  expect(observerPrompt(input)).not.toContain('要求的读感');
  expect(readingVersion(input)).toEqual('2026.12.29.8');
  expect(readingVersion(delivery)).not.toEqual(readingVersion(input));
  expect(readingVersion({ ...delivery, mode: 'automatic' })).toEqual(
    readingVersion({ ...input, mode: 'automatic' })
  );
});

it('交稿复核带上与编辑器一致的逐章篇幅，首读和无关章节不变', () => {
  const changed = { ...main, content: '# 第二章\n𠀀 还在。<!--批注-->\n A' };
  const other = { ...prior, referenceOnly: false };
  const delivery = { ...input, snapshot: changed, writingRequirements: '这章要三个汉字。',
    bundle: { ...input.bundle!, sources: [prior, changed] } };
  const line = primary + ' · 全章 3 个汉字，含标点等共 5 字';
  expect(observerPrompt(delivery)).toContain(line);
  expect(observerPrompt(delivery)).not.toContain(intro + ' · 全章');
  expect(observerPrompt(delivery)).not.toContain('批注-->');
  expect(readingVersion(delivery)).toBe('2026.12.29.10');
  const group = { ...delivery, bundle: { ...delivery.bundle, sources: [other, changed] } };
  expect(observerPrompt({ ...group, alignmentPaths: [primary] })).not.toContain(intro + ' · 全章');
  expect(observerPrompt({ ...group, alignmentPaths: [intro, primary] })).toContain(intro + ' · 全章 5 个汉字，含标点等共 6 字');
  expect(coldReadingPrompt(delivery)).not.toContain(line);
  expect(observerPrompt({ ...delivery, writingRequirements: undefined })).not.toContain(line);
});

it('明确的作者原话只在资料复核中提供第三种回应。普通盲读不受影响',()=>{
 const cold=structuredClone(input.coldReading!);
 cold.readings[0].frictions.push({quote:'她收好伞。',difficulty:'没有交代伞的来历',suggestion:'补来历'});
 const fixture={...input,coldReading:cold};
 const row={id:'a',status:'intentional',anchor:{filePath:primary,quote:'她收好伞。'},
   latestAuthorFeedback:{id:'b',source:'author',hasReason:true,body:'我想留到后面再说'}};
 const sample=(feedback:unknown,included=true)=>({...fixture,contextPack:{gaps:[],items:[{included,kind:'author-feedback',source:'.novel/events/',
   content:JSON.stringify({recentAuthorFeedback:[feedback]})}]} as unknown as NonNullable<typeof input.contextPack>});
 const entry=sample(row);
 expect(coldReadingPrompt(entry)).toBe(coldReadingPrompt(fixture));
 expect(observerPrompt(entry)).toContain('author-choice');
 expect(observerPrompt(entry)).toContain('同一处');
 expect(observerPrompt(fixture)).not.toContain('author-choice');
 expect(observerPrompt(input)).not.toContain('\nfalse\n');
 expect(OBSERVER_SCHEMA.properties.coldResolutions.items.properties.decision.enum).toContain('author-choice');
 for (const task of [fixture,sample(row,false),sample({...row,status:'accepted'}),sample({}),
   sample({...row,anchor:{filePath:intro,quote:row.anchor.quote}}),
   sample({...row,anchor:{filePath:primary,quote:'她把雨鞋脱了。'}}),
   sample({...row,latestAuthorFeedback:{...row.latestAuthorFeedback,source:'assistant'}}),
   sample({...row,latestAuthorFeedback:{...row.latestAuthorFeedback,hasReason:false}})]) {
   expect(observerSchema(task).properties.coldResolutions.items.properties.decision.enum).toEqual(['retain','dismiss']);
   expect(observerPrompt(task)).not.toContain('author-choice');
   expect(observerPrompt(task)).toContain('不能把你的判断说成作者已作的决定');
 }
 expect(observerSchema(entry).properties.coldResolutions.items.properties.decision.enum).toContain('author-choice');
 expect(observerSchema({...entry,coldReading:undefined}).properties.coldResolutions.items.properties.decision.enum).not.toContain('author-choice');
 expect(readingVersion(entry)).not.toBe(readingVersion(fixture));
});

it('只在多章的第二遍核实两端的交接，首读和单章不会套用跨章审法', () => {
  const single = { ...input, bundle: { ...input.bundle!, sources: [main], requestedPaths: [primary] } };
  expect(observerPrompt(input)).toContain('两端原句');
  expect(observerPrompt(input)).toContain('正常跳时');
  expect(coldReadingPrompt(input)).not.toContain('两端原句');
  expect(observerPrompt(single)).not.toContain('两端原句');
  expect(observerPrompt(single)).toContain('分开判断');
  expect(observerPrompt(input)).toContain('旁证直接引出冲突的另一处');
  expect(coldReadingPrompt(single)).not.toContain('分开判断');
  expect(readingVersion(single)).toBe('2026.12.29.0');
  expect(readingVersion(input)).not.toBe(readingVersion(single));
  expect(readingVersion({...input,mode:'automatic'})).toBe(readingVersion({...single,mode:'automatic'}));
});

it('场面复述单列读者补出的画面，第二遍以原句核对，初读不能提前看到前文和作者要求', () => {
  const schema = COLD_READING_SCHEMA.properties.readings.items.properties.sceneTrace.items;
  expect(schema.required).toContain('readerInference');
  expect(schema.properties.readerInference.type).toBe('string');
  const reading = structuredClone(input.coldReading!);
  reading.readings[0].sceneTrace![0].readerInference = '猜她是右手持伞';
  const task = { ...input, coldReading: reading, question: '请查用哪只手' };
  const blind = coldReadingPrompt(task);
  expect(blind).toContain('动作能确定');
  expect(blind).toContain('readerInference');
  expect(blind).not.toMatch(/右手持伞|哪只手|去过河边/);
  const second = observerPrompt(task);
  expect(second).toContain('猜她是右手持伞');
  expect(second).toContain('不作事实依据');
  expect(second).not.toContain('\nfalse\n');
});
