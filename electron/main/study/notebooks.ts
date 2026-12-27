import { mkdir, readdir } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { baselineManifest, studyMethods, type StudyNotebook, parseBriefs, studyChapter } from '../../../src/shared/writing-study.js';
import { readLimitedText } from '../limited-text.js';
import { atomicWrite, checkedPath, hashText, now, uid } from '../utils.js';
import { checkJudgments,judgmentSchema } from './judgment.js';
import { checkSources, nativeSchema } from './native-source.js';
import { briefDigest } from './copies.js';
import { verifyPage } from './edited.js';
import { checkConversation } from './conversation-source.js';
import { checkLetters, soloSchema } from './letters.js';
import { soloSources } from '../../../src/shared/study-reading.js';

const notebookId = /^set-[0-9a-f-]{36}$/;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const briefSchema = z
  .object({
    number: z.string().regex(/^[\w-]{1,32}$/),
    title: z.string().min(1).max(80),
    intent: z.string().min(1).max(4000),
    references: z.string(),
    manuscript: z.string(),
    selection: z.string().optional(),
    mode: z.enum(['continue', 'polish', 'rewrite', 'dialogue', 'expand', 'compress']),
    history: z.string().array(),
    series: z
      .object({ chapter: z.number().int().min(1).max(64), common: z.number().int().min(0).max(63) })
      .strict()
      .optional(),
    preference: z.string().min(1).max(800).optional(),
    memories: z.array(z.string()).max(12).optional(),
  })
  .strict();
const stored = z.object({
  version: z.literal(1),
  id: z.string().regex(notebookId),
  title: z.string().min(1).max(80),
  created: z.string(),
  frozen: z.object({ at: z.string().datetime(), digest }).strict().optional(),
  items: z
    .array(
      z
        .object({
          brief: briefSchema,
          native: nativeSchema.optional(),
          judgments: z.array(judgmentSchema).optional(),
          letters: z.array(soloSchema).max(soloSources.length).optional(),
          hash: digest,
          attempts: z.array(
            z
              .object({
                id: z.string(),
                briefHash: digest,
                state: z.enum(['completed', 'failed', 'interrupted', 'cancelled', 'running']),
                method: z.enum(studyMethods),
                splitDelivery: z.boolean().optional(),
                model: z.string(),
                effort: z.enum(['medium', 'high']),
                stage: z.string(),
                started: z.string(),
                ended: z.string().optional(),
                problem: z.string().optional(),
                steps: z.array(
                  z
                    .object({
                      task: z
                        .object({
                          id: z.string(),
                          role: z.string(),
                          state: z.string(),
                          startedAt: z.string(),
                        })
                        .passthrough(),
                      stage: z.string(),
                      text: z.string().optional(),
                      hash: digest.optional(),
                      rejected: z.object({
                        hash: digest,
                        characters: z.number().int().positive(),
                        text: z.string().min(1).max(100_000).optional(),
                      }).strict().optional(),
                    })
                    .passthrough()
                ),
              })
              .passthrough()
          ),
        })
        .passthrough()
    )
    .min(1)
    .max(64),
});
const maxBytes = 48 * 1024 * 1024;
const damaged = '试写记录已变化或无法完整核对，保留原件，请先检查。';

function archivedRows(book: StudyNotebook) {
  return book.items.map(row => ({
    hash: row.hash,
    attempts: row.attempts
      .filter(a => a.method === 'C' || a.method === 'frozenFinal')
      .map(a => ({ ...a, method: a.method === 'C' ? 'D' : 'E' })),
  }));
}

/** Immutable input, plus a receipt for every attempt. Reject stale saves and never replay an interrupted call. */
export class Notebooks {
  private revisions = new WeakMap<StudyNotebook, string>();
  constructor(readonly base: string) {}
  private async file(id: string) {
    if (!notebookId.test(id)) throw new Error('无效的试写编号。');
    return checkedPath(this.base, id + '.json');
  }
  private async content(id: string) {
    return readLimitedText(await this.file(id), {
      limit: maxBytes,
      singleLink: true,
      invalid: damaged,
      tooLarge: damaged,
    });
  }

  async save(book: StudyNotebook) {
    const path = await this.file(book.id);
    const previous = this.revisions.get(book);
    const data = JSON.stringify({ ...book, version: 1 });
    if (Buffer.byteLength(data) > maxBytes) throw new Error('试写记录过大，请拆分批次。');
    await atomicWrite(path, data, {
      exclusive: !previous,
      beforePublish: async () => {
        if (previous && hashText(await this.content(book.id)) !== previous) throw new Error(damaged);
      },
    });
    this.revisions.set(book, hashText(data));
  }

  async create(title: string, raw: string) {
    if (typeof title !== 'string' || !title.trim() || title.length > 80)
      throw new Error('请给这次试写取个短名字。');
    const items = parseBriefs(raw).map((brief) => ({ brief, hash: briefDigest(brief), attempts: [] }));
    const book: StudyNotebook = { id: uid('set'), title: title.trim(), created: now(), items };
    await this.save(book);
    return book;
  }

  async freeze(book: StudyNotebook, manifest: string[]) {
    const expected = baselineManifest(book);
    if (!expected || !isDeepStrictEqual(expected, manifest))
      throw Error('请核对全组初稿、审改终态和版本。只能在对读前一次性封存整组。');
    const bytes = await this.content(book.id);
    if (this.revisions.get(book) !== hashText(bytes) ||
        !isDeepStrictEqual(stored.parse(JSON.parse(bytes)), book)) throw Error(damaged);
    for (const row of book.items) {
      for (const attempt of row.attempts) {
        for (const step of attempt.steps) {
          if (step.text) await verifyPage(this.base, step, studyChapter(row.brief).path);
        }
        if (attempt.state === 'completed' && !attempt.steps.some(s =>
          s.hash === attempt.finalHash && s.text && ['completed', 'kept'].includes(s.task.state)))
          throw Error(damaged);
      }
    }
    const digest = hashText(bytes);
    // Keep the original notebook byte for byte. Never replace an older snapshot.
    const path = await checkedPath(this.base, book.id + '-' + digest + '.edition');
    await atomicWrite(path, bytes, { exclusive: true }).catch(async error => {
      // A previous save can have stopped between the two atomic writes.
      if (await this.snapshot(book.id, digest) !== bytes) throw error;
    });
    book.frozen = { at: now(), digest };
    for (const row of book.items) for (const attempt of row.attempts)
      attempt.method = attempt.method === 'D' ? 'C' : 'frozenFinal';
    await this.save(book);
  }

  private async snapshot(id: string, digest: string) {
    const path = await checkedPath(this.base, id + '-' + digest + '.edition');
    return readLimitedText(path, { limit: maxBytes, singleLink: true, invalid: damaged, tooLarge: damaged });
  }

  private async checkEdition(book: StudyNotebook) {
    if (!book.frozen) {
      if (book.items.some(row => row.attempts.some(a => a.method === 'frozenFinal'))) throw Error(damaged);
      return;
    }
    const bytes = await this.snapshot(book.id, book.frozen.digest);
    if (hashText(bytes) !== book.frozen.digest) throw Error(damaged);
    const original = stored.parse(JSON.parse(bytes)) as StudyNotebook;
    if (original.id !== book.id || !baselineManifest(original) ||
        !isDeepStrictEqual(original.items.map(({hash, attempts}) => ({hash, attempts})), archivedRows(book)))
      throw Error(damaged);
  }

  async get(id: string) {
    const bytes = await this.content(id);
    let book: StudyNotebook;
    try {
      book = stored.parse(JSON.parse(bytes)) as StudyNotebook;
    } catch {
      throw new Error(damaged);
    }
    if (book.id !== id || new Set(book.items.map((row) => row.brief.number)).size !== book.items.length)
      throw new Error(damaged);
    const first = book.items[0].brief.series;
    if ((!first && book.items.length > 24) || (first && first.common >= book.items.length))
      throw Error(damaged);
    for (const [index, item] of book.items.entries()) {
      const serial = item.brief.series;
      if (
        first
          ? !serial ||
            serial.chapter !== index + 1 ||
            serial.common !== first.common ||
            item.brief.history.length ||
            item.brief.mode !== 'continue' ||
            item.brief.manuscript
          : serial
      )
        throw Error(damaged);
      if (item.hash !== briefDigest(item.brief)) throw new Error(damaged);
      for (const attempt of item.attempts) {
        if (
          attempt.briefHash !== item.hash ||
          (attempt.finalHash && !attempt.steps.some((step) => step.hash === attempt.finalHash)) ||
          attempt.steps.some(
            (step) =>
              (step.rejected && (step.answer !== undefined || step.text !== undefined ||
                step.task.state === 'completed' ||
                (step.rejected.text !== undefined
                  ? step.rejected.characters !== step.rejected.text.length || hashText(step.rejected.text) !== step.rejected.hash
                  : step.rejected.characters <= 100_000))) ||
              (step.text !== undefined ? hashText(step.text) !== step.hash : step.hash !== undefined) ||
              (step.answer !== undefined
                ? typeof step.answer !== 'string' || hashText(step.answer) !== step.answerHash
                : step.answerHash !== undefined)
          )
        )
          throw new Error(damaged);
        if (attempt.state === 'running') {
          attempt.state = 'interrupted';
          attempt.problem = '上次运行没有完整终态。请核对已保存的稿件，本次未自动重跑。';
        }
      }
    }
    await this.checkEdition(book);
    checkSources(book);
    checkConversation(book);
    for(const row of book.items)checkJudgments(row);
    for(const row of book.items)checkLetters(row);
    this.revisions.set(book, hashText(bytes));
    return book;
  }

  async list() {
    await mkdir(this.base, { recursive: true, mode: 0o700 });
    const books: Pick<StudyNotebook, 'id' | 'title' | 'created'>[] = [];
    let invalid = 0;
    for (const file of await readdir(this.base)) {
      if (!file.endsWith('.json') || !notebookId.test(file.slice(0, -5))) continue;
      try {
        const { id, title, created } = await this.get(file.slice(0, -5));
        books.push({ id, title, created });
      } catch {
        invalid++;
      }
    }
    return { books: books.sort((a, b) => b.created.localeCompare(a.created)), invalid };
  }
}
