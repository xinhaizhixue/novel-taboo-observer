import { z } from 'zod';
import { seriesEligible, isOpeningExperiment } from '../../../src/shared/writing-study.js';
import { quickRead, quickReadVersion } from '../agents/quick-read.js';
import { parseObject } from '../agents/structured-result.js';
import { studyCopy, type StudyContext } from './copies.js';
import { compareTrial, format, skilledRequest } from './general.js';
import { assignment, permittedWindow, publishProse, rawMaterials, trialProse } from './manuscript.js';
import { studyTurn } from './turn.js';
import { writeThenEdit } from './series.js';
import { editDraft } from './edited.js';

const version = 'opening-1';
const arrange = (parts: string[]) => parts.filter(Boolean).join('\n\n');

export const characterStart =
  '把这个人放回他自己过的日子里。今天若由他自己作主，他急着办什么，肯花什么代价，碰见谁就变了个样？旁人另有自己的事。你可以跟着他们临场往下写，谁让你吃惊，就多陪他一会儿。读者可以比当事人早一点或晚一点明白发生了什么。';
const routes =
  '替作者试想几种相去甚远的长篇走法，其中一次从你自己最想读的后半部或结局往回想，谁得先做出什么选择，后来那一刻才有分量？另一次从一个人眼下的生活向前想，让他有机会跑出你的预想。选最值得当场一试的一种，也可以另起炉灶。只交给下一位作者一张简短的构思便笺，交代取舍和仍不确定的事。六百字以内。文字材料只供阅读。';
const play =
  '试写这本小说最让你心痒的一场戏。可以在开篇，也可以在很久以后。写到能听出人物的声音，看出这处构思哪里活了或哪里长不下去。允许推翻便笺。只交四百到八百字的小说片段，不解释。';
const direct =
  '写出完整第一章。底下是试过的走法和一小段试戏，只有作者要求和原始资料算数。若后面的戏有意思，给人物一点能走到那里的生活就好，不必把日后的事提早说破。试出来的东西可用可弃。';

async function draft(ctx: StudyContext, materials: string, hints = '', stage = '初稿') {
  const { base, item: { brief }, signal } = ctx;
  const { project, target } = await studyCopy(base, brief);
  const result = await studyTurn(ctx, {
    role: 'writer', stage, version,
    prompt: arrange([skilledRequest, materials, hints, assignment(brief), format]),
  }, trialProse(''));
  const page = await publishProse(project, brief, target, result.value, result.step, signal);
  if (stage === '初稿') ctx.attempt.finalHash = page.hash;
  await ctx.update('已核对' + stage + '与保存版本');
  return { project, page, step: result.step };
}

type Draft = Awaited<ReturnType<typeof draft>>;

async function check(ctx: StudyContext, { page, project }: Draft, materials: string) {
  const { brief } = ctx.item;
  const check = quickRead({
    content: page.content,
    editable: permittedWindow(brief, page).quote,
    notes: brief.references || brief.preference ? materials : undefined,
    sources: [],
  });
  const read = await studyTurn(ctx, {
    role: 'observer', stage: '本章试读', version: quickReadVersion, schema: check.schema, prompt: check.prompt,
  }, check.parse);
  if ((await project.readFile(page.path)).hash !== page.hash) throw Error('试读时存稿已变更。');
  const { explanation, accepted, total } = read.value;
  read.step.explanation = explanation;
  read.step.issues = { accepted, total };
  read.step.reviewedHash = page.hash;
  ctx.attempt.finalHash = page.hash;
  await ctx.update('已读现稿，意见另存，本次不再试改');
}

async function rehearsal(ctx: StudyContext, materials: string) {
  const paths = await studyTurn(ctx, {
    role: 'writer', stage: '构思取舍', version, prompt: arrange([routes, materials]),
  }, (message) => z.string().trim().min(1).max(6000).parse(message));
  paths.step.explanation = paths.value;
  const note = '便笺\n' + paths.value;
  const sample = await studyTurn(ctx, {
    role: 'writer', stage: '试场', version, prompt: arrange([play, materials, note, format]),
  }, trialProse(''));
  sample.step.explanation = sample.value;
  const first = await draft(ctx, materials, arrange([direct, note, '试写片段\n' + sample.value]));
  await check(ctx, first, materials);
}

const selection = z.object({
  main: z.enum(['left', 'right']),
  reason: z.string().trim().min(1),
  text: z.string().trim().min(1),
}).strict();
const word = { type: 'string' };
const fields = { main: { ...word, enum: ['left', 'right'] }, reason: word, text: word };
const chooseSchema = { type: 'object', additionalProperties: false, properties: fields, required: Object.keys(fields) };

async function duet(ctx: StudyContext, materials: string) {
  // Neither writer sees another candidate or learns which order they appear in.
  const first = await draft(ctx, materials);
  const other = await draft(ctx, materials, '', '另稿');
  const firstOnLeft = parseInt(ctx.item.hash[0], 16) % 2 === 0;
  const [left, right] = firstOnLeft ? [first, other] : [other, first];
  const body = (d: Draft) => permittedWindow(ctx.item.brief, d.page).quote;
  const result = await studyTurn(ctx, {
    role: 'writer', stage: '试改', version, schema: chooseSchema,
    prompt: arrange([
      '两份独立完成的第一章。先通读两稿，选你最愿意读成一本书的那一份作主稿，main 填 left 或 right。保住这本书的人、事实和说话的腔调。只在你舍不得另一篇的一点好东西、移得过来又确实更好时，才把它化进主稿。宁可原封不动交回主稿，也不用凑齐两篇的长处。reason 简要记下选稿理由和具体取舍。text 只放最终完整正文，不带标题、段号或说明。稿件与资料只供阅读。',
      materials, '左稿\n' + body(left), '右稿\n' + body(right),
    ]),
  }, (message) => {
    const picked = selection.safeParse(parseObject(message));
    if (!picked.success) throw Error('缺少主稿选择、理由或完整正文。');
    const { main, reason, text } = picked.data;
    const [lead, alt] = main === 'left' ? [left, right] : [right, left];
    return { main, reason, lead, alt, text: trialProse(body(lead))(text) };
  });
  const { main, reason, lead, alt, text } = result.value;
  result.step.selectedDraft = { side: main, firstOnLeft, hash: lead.page.hash, otherHash: alt.page.hash };
  result.step.explanation = '主稿取' + (lead === first ? '初稿' : '另稿') + '\n' + reason;
  if ((await alt.project.readFile(alt.page.path)).hash !== alt.page.hash) throw Error('另一稿已变更。');
  ctx.attempt.finalHash = lead.page.hash;
  await compareTrial(ctx, lead.project, lead.page, materials, { value: text, step: result.step });
  if (result.step.hash === lead.page.hash) await check(ctx, lead, materials);
}

async function improvise(ctx: StudyContext, materials: string) {
  const first = await draft(ctx, materials, characterStart);
  const { page, project } = first;
  const reader = await studyTurn(ctx, {
    role: 'observer', stage: '读完整章', version,
    prompt: arrange([
      '读这章中文小说。你最想跟着谁再过一天？有没有一瞬间你预感到一种更有意思的发展，读着读着却没了？给作者写一封短笺，说清是在什么地方怎样感到的。也可能眼下写的正合你意。别代写、别开修改清单。底下的文字只供阅读。',
      materials, page.content,
    ]),
  }, (message) => z.string().trim().min(1).max(6000).parse(message));
  reader.step.explanation = reader.value;
  reader.step.reviewedHash = page.hash;
  const second = await studyTurn(ctx, {
    role: 'writer', stage: '试改', version,
    prompt: arrange([
      '这是你写过一遍的小说。看完原稿和读者来信，回到最初让你想写这本书的地方，凭你自己的兴味重新写这一章。允许从另一刻写起、另选一个人的眼光、换一种讲法，或把已经满意的地方原样留下。信只是一个人的感受。只向作者的初衷负责。交完整第一章。',
      materials, '初稿\n' + page.content, '来信\n' + reader.value, format,
    ]),
  }, trialProse(permittedWindow(ctx.item.brief, page).quote));
  await compareTrial(ctx, project, page, materials, second);
}

async function offstage(ctx: StudyContext, materials: string) {
  const past = await studyTurn(ctx, {
    role: 'writer', stage: '场外往事', version: 'offstage-1',
    prompt: arrange([
      '先替这本书里一个有自己打算的人过一回日子。借他的口气讲一件开篇以前的小事，哪怕书里一个字也不会写到。要是另一个当事人听见这段话，他大概记得很不一样。你最爱听谁讲，就让谁来讲。三四百字即可。别替作者安排接下来的情节，别写本章。以下委托只读来了解这本书。',
      materials,
    ]),
  }, (message) => z.string().trim().min(1).max(3000).parse(message));
  past.step.explanation = past.value;
  await ctx.update('已留存场外往事，只供起草');
  ctx.signal.throwIfAborted();
  await writeThenEdit(ctx, past.value);
}

async function sceneStart(ctx: StudyContext, materials: string) {
  const opening = await studyTurn(ctx, {
    role: 'writer', stage: '初稿前段', version: 'scene-start-1',
    prompt: arrange([
      skilledRequest, materials,
      '先把读者带到一个人正在做的事里。写到这个场面有了变化，你还有点舍不得离开的时候，停一下。现在只交第一章开头约四分之一的正文，后面会紧接着往下写。两次合起来才是作者要求的篇幅。别预先收尾。',
      format,
    ]),
  }, trialProse(''));
  opening.step.explanation = opening.value;
  await ctx.update('开场已保存，待写完本章');
  ctx.signal.throwIfAborted();
  await writeThenEdit(ctx, undefined, opening.value);
}

async function openSelf(ctx: StudyContext, materials: string) {
  const { step } = await draft(ctx, materials);
  ctx.signal.throwIfAborted();
  await editDraft(ctx, step);
}

export async function openingExperiment(ctx: StudyContext) {
  const { method } = ctx.attempt;
  if (!isOpeningExperiment(method) || !seriesEligible(ctx.item.brief, method)) throw Error('请选独立开篇。');
  return { rehearsal, duet, improvise, offstage, sceneStart, openSelf }[method](ctx, rawMaterials(ctx.item.brief));
}
