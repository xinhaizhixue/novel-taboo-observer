import { uid } from '../utils.js';

/** The renderer can cancel by an opaque request key until the durable task is
 * visible. Neither that key nor any path supplied by the renderer names a log. */
export class Launch {
  readonly id = uid('agent-task');
  private stopped = false;
  constructor(readonly requestId?: string) {}
  stop() {
    this.stopped = true;
  }
  check() {
    if (this.stopped) throw new LaunchStopped('已停止准备，本次没有启动模型。');
  }
}
export class LaunchStopped extends Error {}

export class Launches {
  private readonly pending = new Set<Launch>();
  get busy() {
    return !!this.pending.size;
  }
  async run<T>(requestId: string | undefined, operation: (launch: Launch) => Promise<T>) {
    if (
      requestId !== undefined &&
      (typeof requestId !== 'string' || !/^launch-[a-zA-Z0-9-]{8,70}$/.test(requestId))
    )
      throw new Error('请求标记不可用，请重新发起。');
    if (requestId && this.find(requestId)) throw new Error('本次请求还在准备。');
    const current = new Launch(requestId);
    this.pending.add(current);
    try {
      return await operation(current);
    } finally {
      this.pending.delete(current);
    }
  }
  private find(id: string) {
    return [...this.pending].find((entry) => entry.id === id || entry.requestId === id);
  }
  stop(id: string) {
    const entry = this.find(id);
    entry?.stop();
    return !!entry;
  }
  stopAll() {
    for (const entry of this.pending) entry.stop();
  }
}
