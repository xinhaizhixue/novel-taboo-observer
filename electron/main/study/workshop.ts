import { z } from 'zod';
import {
  methodLabels,
  maySplitDelivery,
  studyMethods,
  selfRevision,
  wholeReading,
  crossedRevision,
  usesAssistantDraft,
  reuseDraft,
  type Method,
  type StudyApi,
  type StudyAttempt,
  type StudyNotebook,
  type StudyOrder,
  type StudyStatus,
} from '../../../src/shared/writing-study.js';
import { now, SerialQueue, uid } from '../utils.js';
import { CodexAdapter } from '../agents/codex.js';
import type { AgentAdapter } from '../agents/adapter.js';
import { type StudyContext, runStudioWriter } from './copies.js';
import { editDraft, sourceDraft, revisitDraft } from './edited.js';
import { generalWriting } from './general.js';
import { wholeSelf } from './whole-self.js';
import { openingExperiment } from './openings.js';
import { attachConversation } from './conversation-source.js';
import { isOpeningExperiment, openingExperiments } from '../../../src/shared/writing-study.js';
import { checkOrder, writeThenEdit, withHistory } from './series.js';
import {
  batchNames,
  batchPlan,
  maxSerialLength,
  type Assignment,
  type BatchOrder,
  type BatchName,
} from '../../../src/shared/study-batches.js';
import { crossedSeeds, invalidBallot, readingPasses, type ReadingOrder } from '../../../src/shared/study-reading.js';
import { judgePair, prepareJudging, readingOrder } from './judgment.js';
import { readAlone } from './letters.js';
import { attachSources } from './native-source.js';
import { Notebooks } from './notebooks.js';

interface Batch {
  batchId: string;
  book: StudyNotebook;
  abort: AbortController;
  queue: Assignment[];
  stopping: boolean;
  judging?: string;
  method?: Method;
}
const orderSchema = z
  .object({
    id: z.string(),
    method: z.enum(studyMethods),
    observer: z.literal(true),
    numbers: z.array(z.string()).min(1).max(maxSerialLength),
    model: z.string().regex(/^[\w.][\w.-]{0,79}$/),
    effort: z.enum(['medium', 'high']),
    retry: z.boolean().optional(),
    splitDelivery: z.boolean().optional(),
  })
  .strict();
const batchSchema = orderSchema
  .pick({ id: true, model: true, effort: true, observer: true })
  .extend({
    name: z.enum(batchNames as [BatchName, ...BatchName[]]),
    maximum: z.number().int().min(0).max(128),
    manifest: z.array(z.string().max(100)).min(1).max(192),
  })
  .strict();
export const availableMethods: Method[] = [
  'D',
  'E',
  'A',
  'B',
  'twoFutures',
  'splitEdit',
  'wholeSelf',
  'laterPreference',
  'noSkills',
  'sceneOnly',
  'afterward',
  'legacyOutput',
  'routes',
  'noLookup',
  'traceLookup',
  'noPreference',
  'noMemory',
  'noNotes',
  'freeEdit',
  'generalSelf',
  'assistantEdited',
  'sketchEdit',
  'arcEdit',
  'revisit',
  'mapDraft',
  ...openingExperiments,
];

async function perform(context: StudyContext) {
  if (!availableMethods.includes(context.attempt.method)) throw new Error('请使用对应版本打开这一组试写。');
  if (selfRevision(context.attempt.method) || crossedRevision(context.attempt.method)) return editDraft(context);
  if (context.attempt.method === 'revisit') return revisitDraft(context);
  if (isOpeningExperiment(context.attempt.method)) return openingExperiment(context);
  if (context.attempt.method === 'splitEdit') return writeThenEdit(context);
  if (wholeReading(context.attempt.method)) return wholeSelf(context);
  if (context.attempt.method === 'E')
    return reuseDraft(context.item.brief) ? editDraft(context) : writeThenEdit(context);
  if (['A', 'B', 'twoFutures'].includes(context.attempt.method)) return generalWriting(context);
  const initial = await runStudioWriter(context);
  context.attempt.finalHash = initial.hash;
}

export class WritingWorkshop implements StudyApi {
  private readonly actions = new SerialQueue();
  private active?: Batch;
  private finished?: { batchId: string; book: string };
  private stoppedWriting?: { book: string; number: string; method: Method };
  private warning?: string;
  private pending?: Promise<void>;
  private catalog?: Pick<StudyStatus, 'books'> & { invalid: number };
  private closing = false;
  constructor(
    private readonly store: Notebooks,
    private readonly adapter: AgentAdapter = new CodexAdapter(),
    private readonly execute = perform
  ) {}

  get busy() {
    return !!this.active;
  }
  async state(id?: string): Promise<StudyStatus> {
    const { books, invalid } = (this.catalog ??= await this.store.list());
    const batch = this.active;
    const chosen = id ?? batch?.book.id ?? books[0]?.id;
    const stopped = this.stoppedWriting;
    const book = chosen ? (batch?.book.id === chosen ? batch.book : await this.store.get(chosen)) : undefined;
    return structuredClone({
      books,
      book,
      available: availableMethods,
      work: batch && {
        id: batch.book.id,
        batchId: batch.batchId,
        remaining: batch.queue.length,
        stopping: batch.stopping,
        judging: batch.judging,
        method: batch.method,
      },
      finishedBatch: !batch && book && this.finished?.book === book.id ? this.finished.batchId : undefined,
      stoppedWriting: !batch && stopped && stopped.book === book?.id
        ? { number: stopped.number, method: stopped.method } : undefined,
      warning: this.warning || (invalid ? invalid + ' 份记录无法核实，已保留原件。' : undefined),
    });
  }

  register(title: string, source: string) {
    return this.actions.run(async () => {
      if (this.closing || this.busy) throw new Error('请先结束本轮试写。');
      const book = await this.store.create(title, source);
      this.catalog = undefined;
      return this.state(book.id);
    });
  }

  attach(id: string, receipts: string) {
    return this.actions.run(async () => {
      if (this.busy || this.closing) throw Error('请先结束本轮任务。');
      const book = await this.store.get(id);
      if (typeof receipts === 'string' && receipts.trimStart().startsWith('{'))
        await attachConversation(this.store.base, book, receipts);
      else attachSources(book, receipts);
      await this.store.save(book);
      return this.state(id);
    });
  }

  freeze(id: string, manifest: string[]) {
    return this.actions.run(async () => {
      if (this.busy || this.closing) throw Error('请先结束本轮任务。');
      const book = await this.store.get(id);
      await this.store.freeze(book, manifest);
      return this.state(id);
    });
  }

  start(input: StudyOrder) {
    return this.actions.run(async () => {
      if (this.busy || this.closing) throw new Error('已有一批在运行，未重复发起。');
      const parsed = orderSchema.safeParse(input);
      if (!parsed.success || !availableMethods.includes(parsed.data.method))
        throw new Error('请重新核对助手、审阅开关与试写范围。');
      const order = parsed.data;
      if (order.method === 'splitEdit') {
        if (order.splitDelivery === false) throw Error('独立续章选的是分段交稿，请重新核对。');
        order.splitDelivery = true;
      }
      const book = await this.store.get(order.id);
      const rows = book.items.filter((row) => order.numbers.includes(row.brief.number));
      if (rows.length !== order.numbers.length) throw new Error('题目不在本批或重复选择。');
      checkOrder(book, rows, order);
      for (const row of rows) {
        if (order.splitDelivery && !maySplitDelivery(row.brief, order.method))
          throw Error('分段交稿请选分线连载的写作与审改、通用深写，或选独立续章的分段续写与审改。');
        if (usesAssistantDraft(row.brief, order.method))
          sourceDraft(row, order.model, order.effort);
        if (crossedRevision(order.method) && !crossedSeeds(row,order.model,order.effort))
          throw Error('请在同一独立开篇上用相同条件完成通用深写和助手初稿。');
        if (
          ((order.method === 'noPreference' || order.method === 'noNotes') && !row.brief.preference) ||
          ((order.method === 'noMemory' || order.method === 'noNotes') && !row.brief.memories?.length)
        )
          throw Error('本题没有这类记忆，不能当作关闭后的试验。');
        const prior = row.attempts.filter((attempt) => attempt.method === order.method);
        if (prior.some(a => !!a.splitDelivery !== !!order.splitDelivery && a.steps.some(s =>
          (s.stage === '初稿' || s.stage === '初稿前段') &&
          (s.task.state === 'completed' || s.task.state === 'kept' || s.answerHash || s.hash))))
          throw Error('前段或初稿已有交付，须沿用当次分段选择和存稿。');
        if (
          (!prior.length && order.retry) ||
          (prior.length &&
            (!order.retry ||
              prior.some((x) => x.state === 'completed') ||
              prior.some((x) => x.model !== order.model || x.effort !== order.effort)))
        )
          throw new Error('已交稿不能重抽。重试须单独选择失败项，并沿用原模型与推理力度。');
      }
      return this.launch(
        book,
        rows.map((item) => ({ item, method: order.method, splitDelivery: order.splitDelivery })),
        order
      );
    });
  }

  judge(input: ReadingOrder) {
    return this.actions.run(async () => {
      if (this.busy || this.closing) throw Error('已有一批正在进行。');
      const parsed = readingOrder.safeParse(input);
      if (!parsed.success) throw Error('请核对评阅要求。');
      const order = parsed.data;
      const book = await this.store.get(order.id);
      const rows = prepareJudging(book, order);
      return this.launch(
        book,
        rows.map((item) => ({ item, pairing: order.pairing })),
        order
      );
    });
  }
  combine(input: BatchOrder) {
    return this.actions.run(async () => {
      if (this.busy || this.closing) throw Error('已在执行，未重复发起。');
      const checked = batchSchema.safeParse(input);
      if (!checked.success) throw Error('请核对组合和请求上限。');
      const order = checked.data;
      const book = await this.store.get(order.id);
      const { jobs, manifest, maximum } = batchPlan(book, order.name, order.model, order.effort);
      if (maximum !== order.maximum || JSON.stringify(order.manifest) !== JSON.stringify(manifest))
        throw Error('计划或存稿已变，请重新预览。');
      for (const method of new Set(jobs.flatMap((job) => ('method' in job ? [job.method] : [])))) {
        const rows = jobs.filter((job) => 'method' in job && job.method === method).map((job) => job.item);
        if (order.name === 'selfEdit' || order.name === 'sketch' || order.name === 'arc')
          for (const item of rows) sourceDraft(item, order.model, order.effort);
        if (!availableMethods.includes(method)) throw Error('当前版本不能执行此组合。');
        checkOrder(book, rows, { ...order, method, numbers: rows.map((row) => row.brief.number) });
      }
      return this.launch(book, jobs, order);
    });
  }

  private launch(book: StudyNotebook, rows: Assignment[], order: Pick<StudyOrder, 'model' | 'effort'>) {
    if (this.closing) throw new Error('窗口正在关闭。');
    const batch: Batch = { batchId: uid('batch'), book, abort: new AbortController(), queue: rows, stopping: false };
    this.active = batch;
    this.finished = undefined;
    this.stoppedWriting = undefined;
    this.warning = undefined;
    this.pending = this.run(batch, order)
      .then(() => {
        if (!batch.stopping && !batch.queue.length && !this.warning)
          this.finished = { batchId: batch.batchId, book: book.id };
      })
      .catch(() => {
        this.warning = '记录保存失败。已停止后续调用，请核对本机副本。';
      })
      .finally(() => {
        this.active = undefined;
        this.pending = undefined;
      });
    return this.state(book.id);
  }

  private async run(batch: Batch, order: Pick<StudyOrder, 'model' | 'effort'>) {
    const { model, effort } = order;
    while (batch.queue.length && !batch.stopping) {
      const job = batch.queue.shift()!;
      const item = job.item;
      batch.judging = undefined;
      batch.method = undefined;
      if ('solo' in job) {
        batch.judging = item.brief.number + ' · 单章试读';
        const result = await readAlone({
          item, source:job.solo, hash:job.hash, model, effort,
          adapter:this.adapter, base:this.store.base, signal:batch.abort.signal,
          save:() => this.store.save(batch.book),
        });
        if (result.problem) {
          this.warning = item.brief.number + ' · ' + result.problem;
          batch.stopping = true;
        }
        continue;
      }
      if ('pairing' in job) {
        const result = await judgePair({
          book: batch.book,
          item,
          order: { id: batch.book.id, numbers: [item.brief.number], pairing: job.pairing, model, effort },
          base: this.store.base,
          signal: batch.abort.signal,
          adapter: this.adapter,
          save: async (message) => {
            batch.judging = item.brief.number + ' · ' + message;
            await this.store.save(batch.book);
          },
        });
        if (result.state !== 'completed') {
          const closed =
            invalidBallot(result) &&
            result.readings.length === readingPasses(result.pairing) &&
            result.readings.every((r) => r.task.state === 'completed' && r.response !== undefined);
          if (!closed) batch.stopping = true;
          this.warning = [this.warning, item.brief.number + ' · ' + result.problem]
            .filter(Boolean)
            .join('　');
        }
        continue;
      }
      const { method } = job;
      batch.method = method;
      const attempt: StudyAttempt = {
        id: uid('try'),
        ...(job.splitDelivery ? {splitDelivery: true} : {}),
        method,
        model,
        effort,
        briefHash: item.hash,
        state: 'running',
        started: now(),
        stage: '准备隔离副本',
        steps: [],
      };
      item.attempts.push(attempt);
      const update = async (stage: string) => {
        attempt.stage = stage;
        await this.store.save(batch.book);
      };
      const signal = batch.abort.signal;
      await update(attempt.stage);
      try {
        signal.throwIfAborted();
        const materialized = await withHistory(this.store.base, batch.book, item, attempt);
        const writing = method === 'mapDraft' ? {
          ...materialized,
          brief: { ...materialized.brief, references: item.conversation!.map },
        } : materialized;
        signal.throwIfAborted();
        await this.execute({
          base: this.store.base,
          adapter: this.adapter,
          item: writing,
          attempt,
          signal,
          update,
        });
        if (!attempt.steps.some((step) => step.hash && step.text)) throw new Error('没有可核实的稿件。');
        if (
          (selfRevision(method) || crossedRevision(method) || wholeReading(method) ||
            ['B', 'E', 'splitEdit', 'revisit', 'twoFutures'].includes(method) || isOpeningExperiment(method)) &&
          (!attempt.finalHash ||
            !attempt.steps.some((x) => x.reviewedHash === attempt.finalHash && x.task.state === 'completed'))
        )
          throw Error('没有与当前版本一致的审读结果。');
        attempt.state = 'completed';
      } catch (error) {
        attempt.state = signal.aborted ? 'cancelled' : 'failed';
        attempt.problem = signal.aborted
          ? '已停止，请检查已存稿件。'
          : error instanceof Error
            ? error.message.slice(0, 400)
            : '试写中断。';
        this.warning = '《' + batch.book.title + '》' + item.brief.number + ' · ' + methodLabels[method] + ' · ' + attempt.problem;
        // A failing adapter, limited quota or broken receipt must not waste the rest of the batch.
        batch.stopping = true;
      }
      attempt.ended = now();
      await update(attempt.stage);
      if (attempt.state === 'failed' || attempt.state === 'cancelled') {
        this.stoppedWriting = { book: batch.book.id, number: item.brief.number, method };
      }
    }
  }

  async stop(finishCurrent: boolean) {
    if (!this.active) return;
    this.active.stopping = true;
    if (!finishCurrent) this.active.abort.abort();
  }
  async idle() {
    await this.pending;
  }
  async prepareClose() {
    this.closing = true;
    try {
      await this.actions.run(async () => {
        if (this.active) throw new Error('试写尚未结束，请先停止本批或等当前任务完成。');
      });
    } catch (error) {
      this.closing = false;
      throw error;
    }
  }
}
