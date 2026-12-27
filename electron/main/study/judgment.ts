import { randomInt } from 'node:crypto';
import { manuscriptBody } from '../../../src/shared/manuscript.js';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  pairingKeys,
  passConflict,
  positionBaseline,
  pairOf,
  readingPasses,
  sharedConversation,
  type Judgment,
  type ReadingOrder,
  type SampleText,
} from '../../../src/shared/study-reading.js';
import type { StudyItem, StudyNotebook, StudyStep } from '../../../src/shared/writing-study.js';
import type { AgentAdapter } from '../agents/adapter.js';
import { independentTurn } from '../agents/isolated-turn.js';
import { readLimitedText } from '../limited-text.js';
import { checkedPath, hashText, now, uid } from '../utils.js';
import { stepRecord, studyChapter } from './copies.js';
import { verifyPage } from './edited.js';
import { withHistory } from './series.js';
import { rawMaterials } from './manuscript.js';
import { pairedReader, rightFirstVersion, readVote } from './reader.js';

const side = z.enum(['left', 'right']);
const model = z.string().regex(/^[\w.][\w.-]{0,79}$/);
const effort = z.enum(['medium', 'high']);
const pairing = z.enum(pairingKeys as [(typeof pairingKeys)[number], ...typeof pairingKeys]);
export const readingOrder = z
  .object({
    id: z.string(),
    pairing,
    numbers: z.array(z.string()).min(1).max(24),
    model,
    effort,
    retry: z.literal(true).optional(),
  })
  .strict();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const judgmentSchema = z
  .object({
    id: z.string(),
    pairing,
    model,
    effort,
    sourceHashes: z.tuple([digest, digest]),
    firstSide: side,
    started: z.string(),
    ended: z.string().optional(),
    problem: z.string().optional(),
    state: z.enum(['running', 'failed', 'completed', 'interrupted', 'cancelled']),
    identical: z.literal(true).optional(),
    readings: z
      .array(
        z
          .object({
            side,
            task: z
              .object({
                id: z.string(),
                role: z.literal('observer'),
                state: z.string(),
                startedAt: z.string(),
              })
              .passthrough(),
            response: z.string().optional(),
            responseHash: digest.optional(),
            vote: z.unknown().optional(),
          })
          .strict()
      )
      .max(2),
  })
  .strict();

const opposite = (side: 'left' | 'right') => (side === 'left' ? 'right' : 'left');
export function checkJudgments(item: StudyItem) {
  const issue = '评阅记录与对应的两稿、次序或原始答复不符。';
  const done = new Set<string>();
  const order = new Map<string, string>();
  for (const trial of item.judgments ?? []) {
    const pair = pairOf(item, trial.pairing);
    if (
      !pair || passConflict(item, trial.pairing) ||
      (trial.pairing === 'reverseFree' && (!done.has('freeMain') || positionBaseline(item)?.firstSide !== trial.firstSide)) ||
      pair[0].model !== trial.model ||
      pair[0].effort !== trial.effort ||
      pair[0].hash !== trial.sourceHashes[0] ||
      pair[1].hash !== trial.sourceHashes[1] ||
      done.has(trial.pairing) ||
      (order.has(trial.pairing) && order.get(trial.pairing) !== trial.firstSide)
    )
      throw Error(issue);
    order.set(trial.pairing, trial.firstSide);
    if (trial.identical && (pair[0].text !== pair[1].text || trial.readings.length)) throw Error(issue);
    for (const [i, r] of trial.readings.entries()) {
      if (
        r.side !== (i ? opposite(trial.firstSide) : trial.firstSide) ||
        (trial.pairing === 'reverseFree') !== (r.task.promptVersion === rightFirstVersion) ||
        (r.response !== undefined ? hashText(r.response) !== r.responseHash : !!(r.responseHash || r.vote))
      )
        throw Error(issue);
      if (r.vote) {
        const [left, right] = r.side === 'right' ? pair : [pair[1], pair[0]];
        if (
          JSON.stringify(readVote(r.response!, left.text, right.text, r.task.promptVersion)) !==
          JSON.stringify(r.vote)
        )
          throw Error(issue);
      }
    }
    if (trial.state === 'completed') {
      if (
        !trial.identical &&
        (trial.readings.length !== readingPasses(trial.pairing, trial.readings[0]?.task.promptVersion) ||
          trial.readings.some((r) => r.task.state !== 'completed' || !r.vote))
      )
        throw Error(issue);
      done.add(trial.pairing);
    }
    if (trial.state === 'running') {
      trial.state = 'interrupted';
      trial.problem = '阅读中断，未自动重新评阅。';
    }
  }
}

export function prepareJudging(book: StudyNotebook, order: ReadingOrder) {
  const rows = book.items.filter((r) => order.numbers.includes(r.brief.number));
  if (rows.length !== order.numbers.length) throw Error('请核对盲读篇目。');
  for (const item of rows) {
    if (passConflict(item, order.pairing)) throw Error('开始盲读后不能更改自修前后的阅读次数。');
    if (order.pairing === 'reverseFree' && !positionBaseline(item)) throw Error('须先完成通用深写与通读自修的原两读。');
    const pair = pairOf(item, order.pairing);
    if (!pair || pair[0].model !== order.model || pair[0].effort !== order.effort)
      throw Error('未找到同一模型和推理力度、版本完整的两稿。');
    const prior = item.judgments?.filter((r) => r.pairing === order.pairing) ?? [];
    if (
      !!prior.length !== !!order.retry ||
      prior.some(
        (x) => x.state === 'completed' || x.readings.some((r) => r.response !== undefined && !r.vote)
      )
    )
      throw Error('只可续接中断的评阅，已收到的判断不能重抽。');
  }
  return rows;
}

/** The frozen build recorded a project id before copyFolder was available. Resolve
 * it only inside the quality installation, without opening the author's projects. */
async function frozenFolder(base: string, step: StudyStep) {
  const copies = await checkedPath(base, 'copies');
  for (const name of await readdir(copies)) {
    if (!/^book-[0-9a-f-]{36}$/.test(name)) continue;
    const root = join(copies, name);
    if (!(await lstat(root)).isDirectory()) continue;
    try {
      const path = await checkedPath(root, '.novel/manifest.json');
      const data = await readLimitedText(path, {
        singleLink: true,
        limit: 2 * 1024 * 1024,
        invalid: '清单',
        tooLarge: '清单',
      });
      if (JSON.parse(data).projectId === step.copy) return name;
    } catch {
      continue;
    }
  }
  throw Error('找不到对应的原版存稿。');
}

async function checkedMaterials(base: string, book: StudyNotebook, item: StudyItem, sample: SampleText, common?: string) {
  const { attempt, step } = sample;
  const source = common ? item.conversation : undefined;
  if (!attempt || !step) {
    if (!source || !common) return rawMaterials(item.brief);
    const history = book.items.slice(0, source.ordinal - 1).map(r => manuscriptBody(r.conversation!.turn.text));
    return rawMaterials({ ...item.brief, references: common, history });
  }
  const { brief } = await withHistory(base, book, item, { ...attempt });
  const copyFolder = step.copyFolder ?? (attempt.method === 'C' ? await frozenFolder(base, step) : undefined);
  await verifyPage(base, { ...step, copyFolder }, studyChapter(brief).path);
  return common ? rawMaterials({ ...brief, references: common, history: brief.history.map(manuscriptBody) })
    : rawMaterials(brief);
}

interface Job {
  book: StudyNotebook;
  item: StudyItem;
  order: ReadingOrder;
  signal: AbortSignal;
  base: string;
  adapter: AgentAdapter;
  save(message: string): Promise<void>;
}
export async function judgePair(job: Job) {
  const { book, item, order, signal, base, adapter, save } = job;
  const { pairing, model, effort } = order;
  const pair = pairOf(item, pairing)!;
  const prior = item.judgments?.filter((j) => j.pairing === pairing).at(-1);
  const original = pairing === 'reverseFree' ? positionBaseline(item) : undefined;
  if (pairing === 'reverseFree' && !original) throw Error('没有可供位置检验的原两读。');
  const record: Judgment = {
    id: uid('read'),
    model,
    effort,
    pairing,
    sourceHashes: [pair[0].hash, pair[1].hash],
    firstSide: prior?.firstSide ?? original?.firstSide ?? (randomInt(2) ? 'left' : 'right'),
    started: now(),
    state: 'running',
    readings: [],
  };
  (item.judgments ??= []).push(record);
  const invalid: string[] = [];
  try {
    await save('核对两份存稿');
    const shared = sharedConversation(item, pairing);
    const sources = await Promise.all(pair.map((x) => checkedMaterials(base, book, item, x, shared)));
    signal.throwIfAborted();
    if (pair[0].text === pair[1].text) {
      record.identical = true;
    } else {
      const passes = readingPasses(pairing);
      for (let i = 0; i < passes; i++) {
        const side = i ? opposite(record.firstSide) : record.firstSide;
        const [l, r] = side === 'right' ? [0, 1] : [1, 0];
        const notes =
          sources[l] === sources[r]
            ? sources[l]
            : '两稿各自承接自己的前文。请分别对照。\n左稿的原始材料\n' +
              sources[l] +
              '\n右稿的原始材料\n' +
              sources[r];
        const reader = pairedReader(pair[l].text, pair[r].text, notes, !!original);
        if (original && original.readings[i]?.task.inputHash !== hashText(pairedReader(pair[l].text, pair[r].text, notes).prompt))
          throw Error('原两读的稿件或核对材料已变化，不能进行位置检验。');
        const existing = prior?.readings[i];
        if (existing?.task.state === 'completed' && existing.vote) {
          if (existing.task.inputHash !== hashText(reader.prompt)) throw Error('已读材料已变化，不能续评。');
          record.readings.push({ ...existing, task: { ...existing.task, calls: [], usage: undefined } });
          continue;
        }
        const stage = '独立盲读 ' + (i + 1) + ' / ' + passes;
        await independentTurn(
          {
            adapter,
            base,
            projectId: record.id,
            signal,
            role: 'observer',
            model,
            effort,
            stage,
            version: reader.version,
            prompt: reader.prompt,
            schema: reader.schema,
          },
          (response) => {
            const reading = record.readings[i];
            reading.response = response;
            reading.responseHash = hashText(response);
            // A completed request may still produce an unusable ballot. Retain it,
            // finish the predeclared opposite orientation, and never redraw it.
            try {
              reading.vote = reader.parse(response);
            } catch (error) {
              invalid.push('第 ' + (i + 1) + ' 读 · ' + (error as Error).message);
            }
          },
          async (task) => {
            record.readings[i] = { ...record.readings[i], side, task: stepRecord(task) };
            await save(stage);
          }
        );
        signal.throwIfAborted();
      }
    }
    if (invalid.length) {
      record.state = 'failed';
      record.problem = invalid.join(' ');
    } else record.state = 'completed';
  } catch (e) {
    record.state = signal.aborted ? 'cancelled' : 'failed';
    record.problem = signal.aborted
      ? '已停止盲读。'
      : e instanceof Error
        ? e.message.slice(0, 360)
        : '阅读中断。';
  } finally {
    record.ended = now();
    await save(record.state === 'completed' ? '盲读已留存' : '本轮已停止');
  }
  return record;
}
