import type { AgentTaskRecord, ObserverRunRequest } from '../../src/shared/types.js';
import { comparisonPath, reviewVersions } from '../../src/shared/review-selection.js';
import { storyOrder } from '../../src/shared/story-range.js';
import {
  excludedChapters,
  deliveryGroups,
  priorFullDeliveries,
  shouldReadPreceding,
} from '../../src/shared/review-plan.js';
import type { ProjectService } from './project.js';
import type { AgentHub } from './agents/hub.js';
import type { SettingsStore } from './settings.js';
import { SerialQueue, now, uid } from './utils.js';

/** One queue per open workbench. A stopped or failed run never poisons the next
 * delivery. Publication of the text is independent of any optional checks. */
export class DeliveryReviews {
  private readonly queue = new SerialQueue();
  private generation = 0;
  private waiting = 0;
  constructor(
    private project: ProjectService,
    private hub: AgentHub,
    private settings: SettingsStore,
    private isDirty: (file: string) => boolean,
    private change: () => void
  ) {}
  get pending() {
    return this.waiting > 0;
  }
  invalidate() {
    this.generation++;
  }
  enqueue(record: AgentTaskRecord) {
    if (record.mode === 'baseline' || record.reviewAfter?.check === 'manual') return;
    const current = this.generation;
    const store = this.project.eventStore;
    const workId = this.project.activeManifest.activeWorkId;
    const stopped = () =>
      current !== this.generation ||
      store !== this.project.eventStore ||
      workId !== this.project.activeManifest.activeWorkId;
    if (record.workId && record.workId !== workId) return;
    this.waiting++;
    void this.queue
      .run(async () => {
        if (stopped()) return;
        let requested = record.changedFiles;
        const versions = new Map<string, string>();
        const requestedHashes = () =>
          Object.fromEntries(
            requested.map((file) => [file, record.deliveryHashes?.[file] ?? versions.get(file) ?? 'missing'])
          );
        const reportFailure = async (message: string) => {
          if (stopped() || !requested.length) return;
          await store.append(
            'review.report',
            {
              id: uid('review-failed'),
              taskId: '',
              scope: requested.length > 1 ? 'sequence' : 'chapter',
              status: 'failed',
              primaryFile: requested.at(-1)!,
              protocolVersion: 4,
              requestedPaths: requested,
              requestedHashes: requestedHashes(),
              attemptedCheck: record.reviewAfter?.check === 'changes' || record.reviewAfter?.check === 'reader' ? record.reviewAfter.check : 'full',
              createdAt: now(),
              completedAt: now(),
              summary: message,
              sources: [],
              omittedPaths: requested,
              gaps: [message],
              assessments: [],
              commentIds: [],
              unanchored: [],
              sourceWriterTaskId: record.id,
            },
            'observer',
            workId
          );
          this.change();
        };
        try {
          const settings = await this.settings.get();
          const policy = record.reviewAfter;
          const check = policy?.check ?? (settings.review.afterWriter ? 'full' : 'manual');
          if (check === 'manual' || stopped()) return;
          const adapterId = policy?.adapter ?? settings.observer.adapter;
          const options = {
            adapterId,
            model: policy
              ? policy.model
              : adapterId === 'codex'
              ? settings.agents.codexReviewModel || undefined
              : undefined,
            reasoningEffort: policy?.effort ?? settings.agents.reviewReasoning,
            sourceWriterTaskId: record.id,
          };
          const size = policy?.window ?? settings.review.window;
          const state = await this.project.state();
          const interval =
            policy?.interval ?? (settings.review.autoSequence === false ? 0 : settings.review.sequenceEvery);
          const sequence =
            check === 'full' &&
            interval > 0 &&
            shouldReadPreceding(
              priorFullDeliveries(state.files, state.agentTasks, workId, record),
              record.changedFiles,
              interval
            );
          const plan =
            check === 'changes' || check === 'reader'
              ? { groups: record.changedFiles.map((file) => [file]), tooLarge: [] }
              : deliveryGroups(state.files, record.changedFiles, sequence, size, excludedChapters(record));
          let comparison: Pick<ObserverRunRequest, 'earlierReference' | 'referenceHashes'> | undefined;
          if (policy?.referenceHash !== undefined || policy?.referencePath !== undefined) {
            const extra = comparisonPath(record.readPaths, policy.referencePath);
            const primary = record.changedFiles[0];
            if (check !== 'full' || sequence || !extra || !policy.referenceHash ||
                record.changedFiles.length !== 1 ||
                record.writePaths?.length !== 1 || record.writePaths[0] !== primary ||
                excludedChapters(record).has(extra) ||
                !record.materialSummary?.some(row => row.source === extra && row.hash === policy.referenceHash &&
                  row.truncated === false && row.characters > 0))
              throw new Error('对照章或本次精读范围已变，请在审改中重新选择。');
            const { referenceHashes } = reviewVersions(storyOrder(state.files).chapters, primary, 'chapter', undefined, extra);
            if (referenceHashes[extra] !== policy.referenceHash)
              throw new Error('对照章与写作时的版本不同，请核对后重新精读。');
            comparison = { earlierReference: extra, referenceHashes };
          }
          for (const file of state.files) if (file.hash) versions.set(file.path, file.hash);
          const planned = new Set(plan.groups.flat());
          for (const file of record.changedFiles)
            if (!planned.has(file)) {
              requested = [file];
              await reportFailure(
                plan.tooLarge.includes(file)
                  ? '章节超出整章精读上限，本次没有调用模型。请打开正文选择片段或分章后检查。'
                  : '交付后章节已变化或没有正文，本次未送审。'
              );
            }
          for (const group of plan.groups) {
            requested = group;
            if (stopped()) return;
            await this.hub.waitForReviews();
            if (stopped()) return;
            if (comparison?.earlierReference && this.isDirty(comparison.earlierReference))
              throw new Error('对照章有未保存的修改，请保存后重新精读。');
            // Check every main source, not just the last chapter. An adjacent file
            // in a scheduled reading can also have changed while the queue waited.
            const hashes = await this.project.hashFiles(group);
            if (stopped()) return;
            if (
              group.some(
                (file) =>
                  this.isDirty(file) ||
                  hashes[file] === 'missing' ||
                  hashes[file] !== (record.deliveryHashes?.[file] ?? versions.get(file))
              )
            ) {
              await reportFailure('检查前组内稿件有变化。为避免审阅旧稿，本组未调用模型，请在保存后复查。');
              continue;
            }
            const file = await this.project.readFile(group.at(-1)!);
            if (stopped()) return;
            if (check === 'changes' && !record.changedRange) {
              await reportFailure('没有可定位的本轮改动片段，请打开稿件检查。');
              continue;
            }
            const snapshot = {
              id: uid('review-snapshot'),
              filePath: file.path,
              content: file.content,
              hash: file.hash,
              editorVersion: 0,
              createdAt: now(),
            };
            const input: ObserverRunRequest =
              check === 'reader'
                ? {
                    ...options,
                    mode: 'selection',
                    lens: 'reader',
                    expectedHashes: hashes,
                    snapshot: { ...snapshot, selection: { start: 0, end: snapshot.content.length } },
                  }
                : check === 'changes'
                ? {
                    ...options,
                    mode: 'selection',
                    coverage: record.coverage,
                    expectedHashes: hashes,
                    snapshot: { ...snapshot, selection: record.changedRange },
                  }
                : {
                    ...options,
                    mode: 'manual',
                    ...comparison,
                    expectedHashes: hashes,
                    reviewScope: group.length > 1 ? 'sequence' : 'chapter',
                    reviewPaths: group,
                    reviewWindow: size,
                    snapshot,
                  };
            const task = await this.hub.runObserver(input);
            this.change();
            await this.hub.waitForTask(task.id);
            if (stopped()) return;
            // AgentHub settles this run object before releasing waitForTask.
            if (['failed', 'cancelled', 'interrupted'].includes(task.state)) return;
          }
        } catch (error) {
          if (stopped()) return;
          const recent = (await this.project.state()).reviews?.some(
            (report) =>
              report.sourceWriterTaskId === record.id &&
              report.primaryFile === requested.at(-1) &&
              report.status === 'failed'
          );
          if (!recent)
            await reportFailure(
              '正文已交付，自动审阅未完成。' + (error instanceof Error ? error.message : String(error))
            );
        }
      })
      .catch((error) => console.error('Delivery review could not be recorded', error))
      .finally(() => {
        this.waiting--;
      });
  }
}
