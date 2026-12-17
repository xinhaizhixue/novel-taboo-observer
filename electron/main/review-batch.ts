import type { BatchInput, BatchProgress } from '../../src/shared/types.js';
import { fitWindow, planReview } from '../../src/shared/review-plan.js';
import { isFullReading, revisedBasis } from '../../src/shared/review-state.js';
import type { AgentHub } from './agents/hub.js';
import type { ProjectService } from './project.js';
import type { SettingsStore } from './settings.js';
import { now, uid } from './utils.js';

/** Progress is ephemeral. A new session derives remaining work from durable, versioned reports. */
export class ReviewBatch {
  private progress?: BatchProgress;
  private pending?: Promise<void>;
  private preparing = false;
  private paused = false;
  private taskId?: string;
  constructor(
    private project: ProjectService,
    private hub: AgentHub,
    private settings: SettingsStore,
    private change: () => void,
    private isDirty: (file: string) => boolean
  ) {}
  get running() {
    return this.preparing || !!this.pending;
  }
  get status() {
    return this.progress && { ...this.progress };
  }
  clear() {
    if (!this.running) this.progress = undefined;
  }

  async start(input: BatchInput) {
    if (this.running || this.hub.hasActiveTasks) throw new Error('请等当前任务结束，再启动分组审阅。');
    this.preparing = true;
    this.paused = false;
    try {
      const state = await this.project.state();
      if (input.projectRoot !== state.root || input.workId !== state.manifest.activeWorkId)
        throw new Error('作品已经切换。');
      const plan = planReview(
        state.files,
        state.reviews ?? [],
        input.window,
        input.volume,
        input.includeChanged === true,
        input.includeIncomplete === true
      );
      if (!plan.remaining.length || JSON.stringify(input.groups) !== JSON.stringify(plan.remaining))
        throw new Error('待检查章节已经变化，请刷新后核对范围。');
      if (this.paused || plan.remaining.flat().some(this.isDirty)) throw new Error('请先保存未完成的修改。');
      const hashes = new Map(state.files.map((file) => [file.path, file.hash]));
      if (
        plan.remaining.flat().some((file) => !input.hashes?.[file] || input.hashes[file] !== hashes.get(file))
      )
        throw new Error('预览后稿件有变化，请重新确认审阅范围。');
      const progress: BatchProgress = {
        id: uid('review-batch'),
        status: 'running',
        adapter: input.adapter,
        volume: input.volume,
        window: fitWindow(input.window),
        total: plan.remaining.length,
        done: 0,
        gaps: 0,
      };
      this.progress = progress;
      this.pending = this.review(input, progress, hashes)
        .catch((error) => {
          progress.status = 'paused';
          if (!this.paused) progress.error = error instanceof Error ? error.message : String(error);
        })
        .finally(() => {
          this.taskId = undefined;
          this.pending = undefined;
          delete progress.pauseAtBoundary;
          if (progress.status === 'running') progress.status = this.paused ? 'paused' : 'finished';
          this.change();
        });
      return { ...progress };
    } finally {
      this.preparing = false;
    }
  }

  private checkGroup(expectedId: string, expectedDone?: number) {
    const progress = this.progress;
    if (
      this.preparing ||
      !this.pending ||
      this.paused ||
      progress?.id !== expectedId ||
      progress.status !== 'running'
    )
      throw new Error('本轮已结束或已换到另一轮分组审阅，请核对当前进度。');
    if (expectedDone !== undefined && progress.done !== expectedDone)
      throw new Error('正在阅读的分组已切换，请核对进度后重试。');
    return progress;
  }

  setBoundary(expectedId: string, expectedDone: number, enabled: boolean) {
    const progress = this.checkGroup(expectedId, expectedDone);
    if (!Number.isSafeInteger(expectedDone) || typeof enabled !== 'boolean')
      throw new Error('请先确认正在审阅的分组。');
    if (progress.done + 1 >= progress.total) throw new Error('已经是最后一组，读完后自动结束。');
    if (enabled) progress.pauseAtBoundary = true;
    else delete progress.pauseAtBoundary;
    this.change();
    return { ...progress };
  }

  async pause(expectedId?: string, expectedDone?: number) {
    if (expectedId !== undefined) this.checkGroup(expectedId, expectedDone);
    this.paused = true;
    const id = this.taskId;
    if (id) await this.hub.cancel(id).catch(() => undefined);
    await this.pending;
    if (!this.progress) throw new Error('没有正在进行的分组审阅。');
    return { ...this.progress };
  }

  private async review(input: BatchInput, progress: BatchProgress, hashes: Map<string, string | undefined>) {
    const settings = await this.settings.get();
    for (const group of input.groups) {
      if (this.paused) return;
      progress.current = group;
      this.change();
      const current = await this.project.hashFiles(group);
      if (group.some((name) => this.isDirty(name) || current[name] !== hashes.get(name)))
        throw new Error('接下来要读的章节有新改动，已暂停。请核对后继续。');
      const file = await this.project.readFile(group.at(-1)!);
      if (this.paused) return;
      // Pause is also available during context preparation, before the durable ID exists.
      this.taskId = uid('launch');
      const record = await this.hub.runObserver({
        requestId: this.taskId,
        expectedHashes: current,
        adapterId: input.adapter,
        model: input.adapter === 'codex' ? settings.agents.codexReviewModel || undefined : undefined,
        reasoningEffort: settings.agents.reviewReasoning,
        mode: 'manual',
        batchId: progress.id,
        batchPlan: {
          volume: input.volume,
          window: fitWindow(input.window),
          ordinal: progress.done + 1,
          total: progress.total,
        },
        reviewPaths: group,
        reviewScope: group.length > 1 ? 'sequence' : 'chapter',
        reviewWindow: group.length,
        snapshot: {
          id: uid('batch'),
          filePath: file.path,
          content: file.content,
          hash: file.hash,
          editorVersion: 0,
          createdAt: now(),
        },
      });
      this.taskId = record.id;
      if (this.paused) await this.hub.cancel(record.id).catch(() => undefined);
      await this.hub.waitForTask(record.id);
      this.taskId = undefined;
      if (this.paused) return;
      const state = await this.project.state();
      if (this.paused) return;
      const report = state.reviews?.find((item) => item.taskId === record.id);
      const run = state.agentTasks.find((item) => item.id === record.id);
      if (!report || run?.state !== 'completed' || report.stale)
        throw new Error(run?.error || '这组审阅没有形成有效记录，已暂停。');
      if (!isFullReading(report) || revisedBasis(report)) progress.gaps++;
      progress.done++;
      if (progress.pauseAtBoundary && progress.done < progress.total) {
        progress.status = 'paused';
        progress.afterGroup = true;
        progress.current = undefined;
        return;
      }
    }
    progress.current = undefined;
  }
}
