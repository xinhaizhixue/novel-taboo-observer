import {
  type StudyAttempt,
  type StudyItem,
  type StudyNotebook,
  type StudyOrder,
  seriesEligible,
  wholeReading,
  isOpeningExperiment,
  openReading,
} from '../../../src/shared/writing-study.js';
import { uid } from '../utils.js';
import { type StudyContext, runStudioWriter, studyChapter } from './copies.js';
import { editDraft, verifyPage } from './edited.js';
import { serialStart } from './general.js';

function priorAttempt(row: StudyItem, order: Pick<StudyOrder, 'method' | 'model' | 'effort'>) {
  const serial = row.brief.series!;
  const method = serial.chapter <= serial.common ? 'noLookup' : order.method === 'revisit' ? 'E' : order.method;
  return row.attempts.find(
    (a) =>
      a.state === 'completed' &&
      a.method === method &&
      a.model === order.model &&
      a.effort === order.effort &&
      a.briefHash === row.hash &&
      a.finalHash
  );
}

export function checkOrder(book: StudyNotebook, rows: StudyItem[], order: StudyOrder) {
  const queued = new Set(rows);
  for (const row of rows) {
    const series = row.brief.series;
    if (wholeReading(order.method) && !seriesEligible(row.brief, order.method))
      throw Error('通读全稿自行定稿只用于分线连载。');
    if (order.method === 'splitEdit' && !seriesEligible(row.brief, order.method))
      throw Error('独立续章需提供可整篇读入的前文，不能有待改原稿或连载。');
    if (order.method === 'revisit' && (rows.length !== 1 || !openReading(row, order.model, order.effort)))
      throw Error('请只选一章已有同条件审改存稿、且现稿仍有待核对处的连载。');
    if (order.method === 'traceLookup' && !seriesEligible(row.brief, order.method))
      throw Error('请选需补读的独立续写。');
    if (order.method === 'twoFutures' && !seriesEligible(row.brief,order.method))
      throw Error('请选择至少带三章前文的独立空章续写。');
    if (order.method === 'mapDraft' && (!seriesEligible(row.brief, order.method) ||
        !row.conversation?.map || row.conversation.ordinal !== 1 || row.conversation.turn.model !== order.model ||
        row.conversation.turn.effort !== order.effort)) throw Error('请先核对共创首章、讨论摘记、模型和推理力度。');
    if ((isOpeningExperiment(order.method) || order.method === 'afterward') && !seriesEligible(row.brief, order.method))
      throw Error('这种写法只用于无前文、无原稿的独立开篇。');
    if (!series) continue;
    if (!seriesEligible(row.brief, order.method))
      throw Error('请先以不另查前文的写作助手完成共同前史，再分别续写。');
    for (const earlier of book.items.slice(0, series.chapter - 1)) {
      if (!queued.has(earlier) && !priorAttempt(earlier, order))
        throw Error('连载须按同一模型、推理力度和本组存稿顺序完成。请先写完 ' + earlier.brief.number + '。');
    }
  }
}

/** Reassemble, don't duplicate, the history in the notebook. Never use a trial, a
 * different branch or an unverified revision to supply the next chapter. */
export async function withHistory(
  base: string,
  book: StudyNotebook,
  item: StudyItem,
  attempt: StudyAttempt
): Promise<StudyItem> {
  const { series } = item.brief;
  if (!series) return item;
  const history: string[] = [];
  const prior: NonNullable<StudyAttempt['priorChapters']> = [];
  for (const row of book.items.slice(0, series.chapter - 1)) {
    const a = priorAttempt(row, attempt);
    const step = a?.steps
      .slice()
      .reverse()
      .find((s) => s.hash === a.finalHash && s.copy && s.text);
    if (
      !a ||
      !step ||
      !step.hash ||
      JSON.stringify(a.priorChapters) !== JSON.stringify(prior) ||
      ((wholeReading(a.method) || ['B', 'E'].includes(a.method)) &&
        !a.steps.some((s) => s.reviewedHash === a.finalHash && s.task.state === 'completed'))
    )
      throw Error('无法核实本组前文的版本与来源，未继续创作。');
    const target = studyChapter({ ...row.brief, history });
    history.push(await verifyPage(base, step, target.path));
    prior.push({ number: row.brief.number, method: a.method, attempt: a.id, hash: step.hash });
  }
  if (
    item.attempts.some(
      (a) =>
        a.method === attempt.method &&
        a.priorChapters &&
        JSON.stringify(a.priorChapters) !== JSON.stringify(prior)
    )
  )
    throw Error('重试时前文有变化，请检查。');
  attempt.priorChapters = prior;
  return { ...item, brief: { ...item.brief, history } };
}

export async function writeThenEdit(ctx: StudyContext, imaginedPast?: string, firstPart?: string) {
  const prior = ctx.item.attempts
    .filter((a) => a.id !== ctx.attempt.id && a.method === ctx.attempt.method)
    .flatMap((a) => a.steps)
    .find((s) => s.stage === '初稿' && ['kept', 'completed'].includes(s.task.state));
  if (!prior) return editDraft(ctx, await runStudioWriter(ctx, firstPart ?? await serialStart(ctx), imaginedPast));
  await verifyPage(ctx.base, prior, studyChapter(ctx.item.brief).path);
  const first = {
    ...prior,
    task: { ...prior.task, id: uid('reuse'), calls: [], usage: undefined },
    inherited: prior.task.id,
  };
  ctx.attempt.steps.push(first);
  await editDraft(ctx, first);
}
