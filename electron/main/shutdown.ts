import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type { UnsentChoice } from '../../src/shared/types.js';

/** Bound cleanup without leaving a timer (or a late rejection) behind. */
export async function withDeadline<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Close and Cmd+Q share one cleanup; a failed save leaves the window retryable. */
export class ShutdownCoordinator {
  private pending?: Promise<void>;
  finished = false;
  constructor(
    private readonly prepare: () => Promise<void | false>,
    private readonly finish: () => void,
    private readonly report: (error: unknown) => void
  ) {}
  request() {
    if (this.finished) return Promise.resolve();
    if (this.pending) return this.pending;
    this.pending = Promise.resolve()
      .then(this.prepare)
      .then((ready) => {
        if (ready === false) return;
        this.finished = true;
        this.finish();
      })
      .catch(this.report)
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
}

/** Let the last input and its IPC acknowledgement reach the main process
 * before closing the gate. For a crashed renderer we already have the mirror. */
export async function confirmEditorForClose(
  target: WebContents,
  timeoutMs = 6000,
  choose?: () => Promise<UnsentChoice>
): Promise<void | false> {
  const status = await editorResult(target, timeoutMs);
  if (status !== 'unsent') return;
  if (!choose) throw new Error('还有未发送的文字，请先决定是否保留。');
  // No renderer timeout runs while the author is deciding. Confirm again with
  // a new id, even for discard. Saving the manuscript still takes priority.
  const choice = await choose();
  if (choice === 'cancel') return false;
  if (
    target.isDestroyed() ||
    target.isCrashed() ||
    (await editorResult(target, timeoutMs, choice)) === 'unsent'
  )
    throw new Error('退出时未发送的文字仍有变化，请重新核对。');
}
async function editorResult(target: WebContents, timeoutMs: number, choice?: Exclude<UnsentChoice, 'cancel'>) {
  if (target.isDestroyed() || target.isCrashed()) return;
  const id = randomUUID();
  const { ipc } = target;
  let reply!: (state: unknown) => void;
  const response = new Promise<unknown>((resolve) => {
    reply = resolve;
  });
  const receive = (event: Electron.IpcMainEvent, request: unknown, status: unknown) => {
    if (
      request === id &&
      event.sender === target &&
      !target.isDestroyed() &&
      event.senderFrame === target.mainFrame
    )
      reply(status);
  };
  ipc.on('workbench:close-result', receive);
  try {
    if (choice) target.send('workbench:prepare-close', id, choice);
    else target.send('workbench:prepare-close', id);
    const status = await withDeadline(response, timeoutMs, '还在等待编辑器确认最后的输入。请稍后再试。');
    if (status === 'unsent') return status;
    if (status === 'unsent-error')
      throw new Error('未能保留未发送的文字。请查看写作助手中的提示，另存或重试。');
    if (status === 'composing') throw new Error('输入法还在选字，请先确认或取消，再退出。');
    if (status === 'changed') throw new Error('退出时稿件仍有变化，请核对最后的输入再退出。');
    if (status !== 'ready') throw new Error('未能确认最后的输入，请先保存稿件再退出。');
  } finally {
    ipc.off('workbench:close-result', receive);
  }
}

/** No new mutations will be accepted while draining. Do not tear down a
 * watcher, move a directory or exit halfway through an accepted write. */
export class PendingChanges {
  private active = new Set<Promise<void>>();
  get busy() {
    return this.active.size > 0;
  }
  begin() {
    let release!: () => void;
    const ticket = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.active.add(ticket);
    return () => {
      this.active.delete(ticket);
      release();
    };
  }
  async drain() {
    await Promise.all(this.active);
  }
}
