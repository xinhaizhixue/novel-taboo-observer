import type { CloseDraftStatus, UnsentChoice, ViewScope, WorkbenchApi } from '../shared/types';
import type { PendingText, UnsentText } from './unsent-text';

export type UnsentIO = Pick<WorkbenchApi, 'askUnsent' | 'readUnsent' | 'saveUnsent'>;
interface RetentionStatus {
  local: boolean;
  busy: boolean;
  pending: boolean;
  error: string;
}

/** The UI holds unsubmitted input. No text crosses the bridge before an explicit
 * choice. A late save can only acknowledge the exact array sent in that call. */
export class UnsentRetention {
  private current: RetentionStatus = { local: false, busy: true, pending: false, error: '' };
  private listeners = new Set<() => void>();
  private loading?: Promise<void>;
  private unreadable = false;
  private revision: string | null = null;
  private saved?: PendingText[];
  private offered?: PendingText[];
  private stop?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;
  constructor(
    private readonly store: UnsentText,
    private readonly io: UnsentIO,
    private readonly scope: ViewScope
  ) {}
  status = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(changes: Partial<RetentionStatus>) {
    this.current = { ...this.current, ...changes };
    for (const listener of this.listeners) listener();
  }
  start() {
    this.stop ??= this.store.subscribe(() => this.schedule());
    return (this.loading ??= this.open());
  }
  dispose() {
    this.clearTimer();
    this.stop?.();
    this.stop = undefined;
  }
  private async open() {
    try {
      const { revision, rows } = await this.io.readUnsent(this.scope);
      const fresh = this.store.snapshot().length > 0;
      if (revision) {
        this.store.recover(rows);
        this.revision = revision;
        if (!fresh) this.saved = this.store.snapshot();
      }
      this.update({ local: !!revision, busy: false });
      if (fresh) this.schedule();
    } catch {
      this.unreadable = true;
      this.update({ busy: false, error: '未读到本机暂存。旧副本未覆盖，新文字暂留在当前窗口。' });
    }
  }
  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private schedule() {
    if (!this.revision || !this.stop || this.saved === this.store.snapshot()) return;
    this.clearTimer();
    if (!this.current.pending) this.update({ pending: true });
    this.timer = setTimeout(() => void this.persist(), 450);
  }
  async setLocal(enabled: boolean) {
    await this.start();
    return this.persist(enabled);
  }
  private async persist(enabled?: boolean): Promise<boolean> {
    this.clearTimer();
    while (this.writing) await this.writing;
    const local = enabled ?? !!this.revision;
    const source = this.store.snapshot();
    if (local === !!this.revision && (!local || this.saved === source)) return true;
    if (this.unreadable) return false;
    this.update({ busy: true });
    const work = this.write(source, local);
    this.writing = work;
    try {
      return await work;
    } finally {
      if (this.writing === work) this.writing = undefined;
    }
  }
  private async write(source: PendingText[], local: boolean) {
    try {
      const rows = local ? this.store.savedRows() : null;
      const revision = await this.io.saveUnsent({ revision: this.revision, rows }, this.scope);
      if (local !== !!revision) throw new Error();
      this.revision = revision;
      this.saved = local ? source : undefined;
      this.update({ local, busy: false, pending: false, error: '' });
      if (local && source !== this.store.snapshot()) this.schedule();
      return true;
    } catch {
      this.update({
        busy: false,
        error: local ? '未能写入本机暂存，请另存手填文字或重试。' : '未能移除本机副本，请重试。',
      });
      return false;
    }
  }
  async prepareClose(choice?: Exclude<UnsentChoice, 'cancel'>): Promise<CloseDraftStatus> {
    await this.start();
    const source = this.store.snapshot();
    if (choice && source !== this.offered) return 'changed';
    this.offered = undefined;
    if (this.writing) await this.writing;
    if (!this.revision && source.length && !choice) {
      this.offered = source;
      return 'unsent';
    }
    if (choice === 'keep' || this.revision) {
      if (!(await this.persist(true))) return 'unsent-error';
    }
    return source === this.store.snapshot() ? 'ready' : 'changed';
  }
  async beforeSwitch() {
    let result = await this.prepareClose();
    if (result === 'unsent') {
      const choice = await this.io.askUnsent(this.scope);
      if (choice === 'cancel') return false;
      result = await this.prepareClose(choice);
    }
    return result === 'ready';
  }
}
