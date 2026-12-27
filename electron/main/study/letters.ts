import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { letterVersion } from '../../../src/shared/ideas.js';
import { sampleOf, soloSources, type SoloReading } from '../../../src/shared/study-reading.js';
import { studyChapter, type StudyItem } from '../../../src/shared/writing-study.js';
import { independentTurn, type IndependentTurn } from '../agents/isolated-turn.js';
import { impressionSchema, readerLetter } from '../agents/reader-letter.js';
import { hashText } from '../utils.js';
import { stepRecord } from './copies.js';
import { verifyPage } from './edited.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const soloSchema = z.object({
  source: z.enum(soloSources),
  hash: digest,
  model: z.string(),
  effort: z.enum(['medium','high']),
  task: z.object({
    id: z.string().min(1), role: z.literal('editor'), startedAt: z.string(),
    state: z.enum(['running','completed','failed','cancelled','interrupted']),
    promptVersion: z.literal(letterVersion), inputHash: digest,
  }).passthrough(),
  response: z.string().optional(),
  responseHash: digest.optional(),
  impression: impressionSchema.optional(),
  problem: z.string().optional(),
}).strict();
const issue = '试读的原稿或读后感已变化，请核对存档。';

export function checkLetters(item: StudyItem) {
  const seen = new Set<string>();
  const readText = new Set<string>();
  for (const row of item.letters ?? []) {
    const {task,source,hash,model,effort,response,responseHash,impression} = row;
    const sample = sampleOf(item, source);
    if (item.brief.series || seen.has(source) || !sample?.text || readText.has(sample.text) || sample.hash !== hash ||
        sample.model !== model || sample.effort !== effort) throw Error(issue);
    seen.add(source);
    readText.add(sample.text);
    const reader = readerLetter(sample.text);
    if (task.inputHash !== hashText(reader.prompt) ||
        (response === undefined ? responseHash !== undefined : responseHash !== hashText(response))) throw Error(issue);
    if (task.state === 'running') {
      task.state = 'interrupted';
      row.problem = '上次试读没有完整结束。保留记录，不重抽。';
    }
    if (impression) {
      if (task.state !== 'completed' || !response || row.problem ||
          !isDeepStrictEqual(reader.parse(response),impression)) throw Error(issue);
    } else if (!row.problem) throw Error(issue);
  }
}

type Order = Pick<IndependentTurn, 'adapter' | 'base' | 'signal' | 'model' | 'effort'> & {
  item: StudyItem;
  source: SoloReading['source'];
  hash: string;
  save(): Promise<void>;
};

/** Record even an unusable response. Order, method, title, other chapters and
 * prior ballots stay outside the model's input. */
export async function readAlone({ item, source, hash, save, ...opt }: Order) {
  const sample = sampleOf(item, source);
  if (!sample?.step || item.brief.series ||
      item.letters?.some(r => r.source === source || sampleOf(item,r.source)?.text === sample.text) ||
      sample.hash !== hash || sample.model !== opt.model || sample.effort !== opt.effort) throw Error(issue);
  const path = studyChapter(item.brief).path;
  const reader = readerLetter(sample.text);
  let row: SoloReading | undefined;
  try {
    await verifyPage(opt.base, sample.step, path);
    await independentTurn({
      ...opt, projectId: sample.attempt!.id, role:'editor', stage:'单章试读', version:letterVersion,
      prompt: reader.prompt, schema: reader.schema,
    }, raw => {
      row!.response = raw;
      row!.responseHash = hashText(raw);
      row!.impression = reader.parse(raw);
    }, async record => {
      const task = stepRecord(record);
      if (!row) {
        row = {source,hash,model:opt.model,effort:opt.effort,task};
        (item.letters ??= []).push(row);
      } else row.task = task;
      if (task.state === 'running') await save();
    });
    await verifyPage(opt.base, sample.step, path);
  } catch (e) {
    if (!row) throw e;
    delete row.impression;
    row.problem = opt.signal.aborted ? '试读已停止。' : String((e as Error).message || issue).slice(0,400);
  }
  await save();
  return row!;
}
