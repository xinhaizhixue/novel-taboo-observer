import type { AgentTaskRecord, WorkbenchApi } from '../shared/types';

/** A UI action can be stopped before it has a task ID, including while saving
 * or preparing materials. An ID is sent only when crossing the IPC boundary. */
export class ModelRequest {
  readonly id = 'launch-' + crypto.randomUUID();
  private sent = false;
  private task?: AgentTaskRecord;
  cancelled = false;
  constructor(private readonly api: Pick<WorkbenchApi, 'cancelAgent'>) {}
  check() {
    if (this.cancelled) throw new Error('已停止准备。');
  }
  async run(submit: (id: string) => Promise<AgentTaskRecord>) {
    this.check();
    if (this.sent) throw new Error('这项操作已经发起。');
    this.sent = true;
    this.task = await submit(this.id);
    return this.task;
  }
  async cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    if (!this.sent || this.task?.reused) return;
    try {
      if (!this.task || ['queued', 'running'].includes(this.task.state))
        await this.api.cancelAgent(this.task?.id ?? this.id);
    } catch (error) {
      this.cancelled = false;
      throw error;
    }
  }
}
