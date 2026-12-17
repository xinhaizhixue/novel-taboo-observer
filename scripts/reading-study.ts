/** Report builder for paired, isolated UI writing trials. Read-only inputs, no model calls.
 * node --import tsx scripts/reading-study.ts /absolute/path/trials.json /absolute/path/read.html
 * Only include fictional books already created in the UI and approved for local comparison. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { diffChars } from 'diff';
import { metering, intervals } from '../src/shared/task-usage.js';
export { metering, intervals };
import { EventStore } from '../electron/main/events.js';
import { assertStorageId, checkedPath, hashText } from '../electron/main/utils.js';
import { pairedChapters, studyChapter } from './study-chapters.js';
import { verifyStudyBasis } from './study-basis.js';
import { reduceEvents } from '../electron/main/project-journal.js';
import { scopedJournal } from '../electron/main/relocation.js';
import { projectReview } from '../electron/main/review-projection.js';
import { isFullReading } from '../src/shared/review-state.js';
import { manuscriptCharacters } from '../src/shared/manuscript.js';
import { validRelativeFile } from '../src/shared/work-scope.js';
import type {
  AgentTaskRecord,
  CreativeTask,
  NovelEvent,
  ObserverComment,
  ProjectManifest,
  ReviewReport,
} from '../src/shared/types.js';

type Trial = { prior?: string[]; label: string; baseline: string; studio: string; observations?: string[] };
interface Experiment {
  fictionalTrials: true;
  profile: string;
  trials: Trial[];
}
function verify(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
const at = (stamp: string) => new Date(stamp).getTime();
const id = (run: AgentTaskRecord) => run.id.replace(/^agent-task-/, '').slice(0, 8);
const metadata = (run: AgentTaskRecord) => ({
  adapter: run.adapterId,
  model: run.model ?? '未记录',
  effort: run.reasoningEffort ?? '未记录',
  version: run.promptVersion ?? '未记录',
  skills: run.appliedSkills ?? [],
});

function lastById<T extends { id: string }>(events: readonly NovelEvent[], type: string) {
  const byId = new Map<string, T>();
  for (const row of events)
    if (row.type === type) {
      const payload = row.payload as unknown as T;
      byId.set(payload.id, payload);
    }
  return [...byId.values()];
}

async function journal(base: string, name: string) {
  verify(
    name && !name.includes('/') && !name.includes('\\') && !name.startsWith('.'),
    '仅支持同一隔离目录内的测试书。'
  );
  // Each trial is explicitly named as a separate project root. From that
  // root onward use the same path checks as the desktop workbench.
  assertStorageId(name);
  const root = path.join(base, name);
  verify((await lstat(root)).isDirectory(), '对照目录必须是清单旁的真实测试书目录，不接受链接。');
  const manifest: ProjectManifest = JSON.parse(
    await readFile(await checkedPath(root, '.novel/manifest.json'), 'utf8')
  );
  verify(manifest.kind === 'novel' && manifest.works?.length === 1, '请单独准备每组对照，避免混入其他作品。');
  assertStorageId(manifest.projectId);
  const store = new EventStore(root, 'reading-study');
  const events = await store.view();
  verify(!store.diagnostics.length, '历史有损坏或缺失，未生成对照。');
  const runs = lastById<AgentTaskRecord>(events, 'agent.task').sort(
    (a, b) => at(a.startedAt) - at(b.startedAt)
  );
  verify(
    runs.length &&
      runs.every(
        (r) =>
          r.endedAt &&
          Number.isFinite(at(r.endedAt) - at(r.startedAt)) &&
          at(r.endedAt) >= at(r.startedAt) &&
          r.state !== 'running' &&
          r.state !== 'queued'
      ),
    '请等实测任务全部结束。'
  );
  const journal = reduceEvents(scopedJournal(events, manifest).rows);
  return {
    root,
    manifest,
    facts: new Map(journal.facts.map((row) => [row.id, row])),
    goals: new Map(journal.goals.map((row) => [row.id, row])),
    project: manifest.projectId,
    events,
    runs,
    reports: lastById<ReviewReport>(events, 'review.report'),
    comments: lastById<ObserverComment>(events, 'comment.created'),
    tasks: lastById<CreativeTask>(events, 'task.upsert'),
  };
}

export function comparable(plain: AgentTaskRecord, studio: AgentTaskRecord) {
  const target = plain.changedFiles[0];
  verify(
    plain.role === 'writer' &&
      plain.mode === 'baseline' &&
      studio.role === 'writer' &&
      studio.mode === 'continue',
    '需要通用对照和工作台初稿。'
  );
  verify(
    target?.startsWith('manuscript/') &&
      validRelativeFile(target) &&
      [plain, studio].every(
        (r) => r.state === 'completed' && r.changedFiles.length === 1 && r.changedFiles[0] === target
      ),
    '只支持同一指定章节上的独立试写。'
  );
  verify(
    plain.objective === studio.objective && plain.startHashes[target] === studio.startHashes[target],
    '起稿或作者要求不相同，不能直接比较。'
  );
  verify(
    plain.adapterId === studio.adapterId &&
      plain.model === studio.model &&
      plain.reasoningEffort === studio.reasoningEffort,
    '两份初稿的适配器、模型或推理设置不同，未合并比较。'
  );
  verify(
    plain.promptVersion === studio.promptVersion &&
      JSON.stringify(plain.completionCriteria ?? []) === JSON.stringify(studio.completionCriteria ?? []) &&
      [plain, studio].every(
        (run) =>
          !run.parentRunId &&
          !run.authorReviewId &&
          !run.passage &&
          !run.keepPassages?.length &&
          !run.omittedFactIds?.length &&
          !run.materialChoices?.length &&
          !run.authorNotes?.length &&
          !run.readPaths?.length &&
          !run.commentIds?.length &&
          !run.revisionNote &&
          (!run.writePaths?.length || (run.writePaths.length === 1 && run.writePaths[0] === target))
      ),
    '两组初稿须用相同方法版本、相同要求和相同写入范围。续接历史、额外补充或手选参考需单独评测。'
  );
  return target;
}

export function editSize(changes: { kind: string; value: string }[] | undefined, initialLength: number) {
  if (!changes) return null;
  const count = (kind: string) =>
    changes.filter((c) => c.kind === kind).reduce((sum, c) => sum + [...c.value.replace(/\s/gu, '')].length, 0);
  const added = count('add'),
    removed = count('remove');
  const places = changes.filter(
    (row, index) => row.kind !== 'same' && (!index || changes[index - 1].kind === 'same')
  ).length;
  return {
    places,
    added,
    removed,
    perThousand: initialLength > 0 ? Math.round(((added + removed) * 10000) / initialLength) / 10 : null,
  };
}

export async function trialData(base: string, profile: string, trial: Trial) {
  const plain = await journal(base, trial.baseline);
  const studio = await journal(base, trial.studio);
  verify(studio.project !== plain.project, '两组样本不能共用一本书。');
  const delivered = (runs: AgentTaskRecord[]) =>
    runs.filter((r) => r.role === 'writer' && r.state === 'completed');
  const [baseline] = delivered(plain.runs),
    writers = delivered(studio.runs);
  const first = writers[0],
    last = writers.at(-1);
  verify(
    baseline &&
      first &&
      last &&
      delivered(plain.runs).length === 1 &&
      plain.runs.every((r) => r.role === 'writer' && r.mode === 'baseline'),
    '通用组需要一份独立完成稿。'
  );
  const file = comparable(baseline, first);
  const prior = await pairedChapters(
    { root: plain.root, run: baseline },
    { root: studio.root, run: first },
    file,
    trial.prior
  );
  verify(
    writers.every(
      (r, i) =>
        r.changedFiles.length === 1 &&
        r.changedFiles[0] === file &&
        r.creativeTaskId === first.creativeTaskId &&
        (!i || r.startHashes[file] === writers[i - 1].deliveryHashes?.[file])
    ),
    '修订前后版本不连续，请单列人工改稿。'
  );
  const snapshot = async (book: typeof studio, hash: string | undefined, final = false) => {
    verify(hash && /^[0-9a-f]{64}$/.test(hash), '没有可核实的交付版本。');
    const target = await checkedPath(profile, path.join('recovery', book.project, 'blobs', hash + '.gz'));
    const text = (
      await promisify(gunzip)(await readFile(target), { maxOutputLength: 8 * 1024 * 1024 })
    ).toString('utf8');
    verify(hashText(text) === hash, '备份内容与交付记录不符。');
    if (final) verify((await studyChapter(book.root, file)).hash === hash, '现稿不再是本轮交付稿。');
    return { text, hash, characters: manuscriptCharacters(text) };
  };
  const seed = await snapshot(studio, first.startHashes[file]);
  await snapshot(plain, baseline.startHashes[file]);
  const versions = [
    await snapshot(plain, baseline.deliveryHashes?.[file], true),
    await snapshot(studio, first.deliveryHashes?.[file]),
    await snapshot(studio, last.deliveryHashes?.[file], true),
  ];
  const sources = await Promise.all(writers.map((writer) => snapshot(studio, writer.deliveryHashes?.[file])));
  const byRun = new Map(studio.runs.map((run) => [run.id, run]));
  const verified = await Promise.all(
    writers.map(async (writer, index) => {
      const report = studio.reports
        .filter(
          (r) =>
            r.sourceWriterTaskId === writer.id &&
            r.sources.some(
              (s) => !s.referenceOnly && s.filePath === file && s.hash === writer.deliveryHashes?.[file]
            )
        )
        .sort((a, b) => at(b.createdAt) - at(a.createdAt))[0];
      verify(report, '未核实每轮的独立阅读和对应版本报告。');
      const source = sources[index];
      const hashes: Record<string, string> = { [file]: source.hash };
      const texts = new Map([[file, source.text]]);
      for (const row of report.sources) {
        if (row.filePath === file) continue;
        verify(row.referenceOnly && validRelativeFile(row.filePath), '额外主读章节需要单独进行跨章评测。');
        const { text: content, hash } = await studyChapter(studio.root, row.filePath);
        hashes[row.filePath] = hash;
        texts.set(row.filePath, content);
      }
      const { summary, ...basis } = await verifyStudyBasis(studio, {
        primary: file,
        texts,
        hashes,
        reader: byRun.get(report.taskId),
      });
      const checked = projectReview(report, { tasks: byRun, ...basis, texts });
      verify(isFullReading(checked), '原稿、任务、阅读范围或引文与记录不符，未生成质量对照。');
      return { checked, summary };
    })
  );
  const reviews = verified.map((row) => row.checked);
  const finalReport = reviews.at(-1)!;
  const decision = studio.tasks.find((t) => t.id === last.creativeTaskId && t.latestRunId === last.id);
  const accepted = !!(
    decision?.authorAcceptedAt &&
    decision.authorAcceptedHashes?.[file] === versions[2].hash &&
    decision.authorReviewedReports?.includes(finalReport.id)
  );
  const issues = reviews.flatMap((report, index) =>
    report.commentIds.map((key) => {
      const comment = studio.comments.find((c) => c.id === key);
      verify(
        comment &&
          comment.anchor.filePath === file &&
          comment.anchor.quote.trim() &&
          sources[index].text.slice(comment.anchor.start, comment.anchor.end) === comment.anchor.quote &&
          sources[index].hash === comment.anchor.snapshotHash,
        '意见与起始版本不匹配。'
      );
      const resolution = finalReport.rechecks?.find((r) => r.commentId === key);
      return {
        quote: comment.anchor.quote,
        summary: comment.summary,
        decisions: studio.events
          .filter(
            (row) => row.type === 'comment.updated' && (row.payload as unknown as ObserverComment).id === key
          )
          .map((row) => (row.payload as unknown as ObserverComment).status)
          .filter((s, i, series) => !i || series[i - 1] !== s),
        after: resolution?.quote,
        result: resolution?.result,
        reason: resolution?.reason,
      };
    })
  );
  const changes = diffChars(versions[1].text, versions[2].text, { timeout: 300 })?.map((d) => ({
    kind: d.added ? 'add' : d.removed ? 'remove' : 'same',
    value: d.value,
  }));
  const session = [...studio.runs];
  const detail = session.map((run) => ({
    id: id(run),
    role: run.role === 'writer' ? (run === first ? '初稿' : '修订') : '审读',
    ...metadata(run),
    ...metering([run]),
  }));
  return {
    label: trial.label,
    ...(prior ? { prior } : {}),
    intent: first.objective,
    seed,
    versions,
    issues,
    changes,
    edits: editSize(changes, versions[1].characters),
    intervals: [
      intervals(plain.runs),
      intervals(session.slice(0, session.indexOf(first) + 1)),
      intervals(session, accepted ? decision?.authorAcceptedAt : undefined),
    ],
    accepted,
    basis: verified.map((row) => row.summary),
    report: finalReport.status,
    alignment: finalReport.taskAlignment?.status,
    revisions: writers.length - 1,
    instructions: writers.slice(1).map((r) => r.objective),
    observations: trial.observations || [],
    cost: [metering(plain.runs), metering(session.slice(0, session.indexOf(first) + 1)), metering(session)],
    detail: [
      ...plain.runs.map((r) => ({ id: id(r), role: '通用', ...metadata(r), ...metering([r]) })),
      ...detail,
    ],
  };
}

export async function renderStudy(data: unknown) {
  const page = await readFile(new URL('./reading-study.html', import.meta.url), 'utf8');
  const serialized = JSON.stringify(data);
  return page
    .replace('<!--IDENTITY-->', hashText(serialized))
    .replace('<!--SAMPLES-->', () =>
      serialized.replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
    );
}

async function build(input: string, output: string) {
  verify(
    input && output && path.isAbsolute(input) && path.isAbsolute(output) && output.endsWith('.html'),
    '请明确指定本机测试清单和新建的 HTML 报告位置。'
  );
  const config = JSON.parse(await readFile(input, 'utf8')) as Experiment;
  verify(
    config.fictionalTrials === true && config.trials?.length && config.profile,
    '只允许已确认的虚构测试样本。'
  );
  const base = path.dirname(input);
  assertStorageId(config.profile);
  const profile = await checkedPath(base, config.profile);
  const data = [];
  for (const trial of config.trials) data.push(await trialData(base, profile, trial));
  await writeFile(output, await renderStudy(data), { flag: 'wx', mode: 0o600 });
  for (const sample of data)
    console.log(
      sample.label,
      sample.versions.map((v) => v.characters),
      sample.cost.map((m) => m.calls),
      sample.accepted,
      sample.issues.length
    );
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await build(process.argv[2], process.argv[3]);
}
