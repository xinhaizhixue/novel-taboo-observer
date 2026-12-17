import { applyProjectUpdate, type ProjectSnapshot } from '../shared/project-sync';
import type { ProjectState, ViewScope, WorkbenchApi } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { sameDocumentScope, type DocumentSession } from './document-session';
import { errorMessage } from './format';

/** Own the one published book and incremental baseline. A whole-state
 * transition (even a rename within this book) starts a new generation. */
export class ProjectSession {
  private generation = 0;
  private moving = false;
  private scope?: ViewScope;
  private snapshot?: ProjectSnapshot;
  private running?: Promise<void>;
  private queued?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private missed = false;
  constructor(
    private readonly api: Pick<WorkbenchApi, 'syncProject'>,
    private readonly documents: Pick<DocumentSession, 'beforeCatalogue'>,
    private readonly publish: (state: ProjectState | null) => void,
    private readonly warn: (message: string) => void
  ) {}
  get epoch() {
    return this.generation;
  }
  get switching() {
    return this.moving;
  }
  get owner() {
    return this.scope;
  }
  owns(state: ProjectState) {
    return !this.moving && !!this.scope && sameDocumentScope(this.scope, viewScope(state));
  }
  private cancelTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  invalidate = () => {
    ++this.generation;
    this.cancelTimer();
    this.running = undefined;
    this.queued = undefined;
    this.snapshot = undefined;
  };
  setProject = (state: ProjectState | null) => {
    this.invalidate();
    this.scope = state ? viewScope(state) : undefined;
    this.missed = false;
    this.warn('');
    this.publish(state);
  };
  beginSwitch() {
    this.moving = true;
    this.missed = !!this.running || this.timer !== undefined;
    this.invalidate();
  }
  endSwitch() {
    this.moving = false;
    ++this.generation;
    if (this.missed) this.changed();
    this.missed = false;
  }
  /** Group file and journal notifications. An immediate refresh also
   * satisfies any notification already waiting for its timer. */
  changed = () => {
    if (this.moving) {
      this.missed = true;
      return;
    }
    if (!this.scope || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, 120);
  };
  /** A save that arrived during an older read must wait for a NEW read.
   * Callers in the same burst share one follow-up. Later bursts never extend
   * that promise indefinitely. Old books cannot block a newly opened one. */
  refresh = (): Promise<void> => {
    this.cancelTimer();
    if (this.moving) {
      this.missed = true;
      return Promise.resolve();
    }
    if (!this.scope) return Promise.resolve();
    if (this.queued) return this.queued;
    if (!this.running) return this.start(false);
    const queued: Promise<void> = this.running.then(() => {
      if (this.queued !== queued) return;
      this.queued = undefined;
      return this.start(true);
    });
    this.queued = queued;
    return queued;
  };
  private start(followup: boolean): Promise<void> {
    const epoch = this.generation;
    const run = this.read(followup).finally(() => {
      if (this.running === run) this.running = undefined;
    });
    // The follow-up chains from the read itself. Only the initial caller
    // also waits for that follow-up when we omit a stale publication.
    this.running = run;
    return followup ? run : run.then(() => (epoch === this.generation ? this.queued : undefined));
  }
  private async read(followup: boolean) {
    const owner = this.scope,
      epoch = this.generation,
      previous = this.snapshot;
    if (!owner || this.moving) return;
    try {
      const reconcile = this.documents.beforeCatalogue(owner);
      const next = await this.api.syncProject(previous?.version, owner);
      if (epoch !== this.generation) return;
      const updated = applyProjectUpdate(previous, next);
      if (!this.owns(updated.state)) throw new Error('这份记录不属于正在打开的作品或分部。');
      this.snapshot = updated;
      // Skip the stale intermediate view, but keep publishing under a
      // continuous stream of changes and retain the base for the next delta.
      if (this.queued && !followup) return;
      reconcile?.(updated.state.files);
      this.publish(updated.state);
      this.warn('');
    } catch (error) {
      if (epoch !== this.generation) return;
      this.snapshot = undefined;
      if (!this.queued || followup) this.warn(errorMessage(error));
    }
  }
}
