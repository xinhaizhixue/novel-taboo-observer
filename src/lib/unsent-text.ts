import { UnsentRetention, type UnsentIO } from './unsent-retention';
import type {
  AgentRole,
  ContextPack,
  ProjectFile,
  ProjectState,
  StoredInput,
  ViewScope,
  WritingMode,
} from '../shared/types';

export interface PendingText {
  readonly token: number;
  readonly singleChapterDepth?: StoredInput['singleChapterDepth'];
  readonly path?: string;
  readonly role: AgentRole;
  readonly mode?: WritingMode;
  readonly kind: 'intent' | 'note';
  readonly text: string;
  readonly noteId?: string;
}

/** One per open work. Preserve explicit input, not permission, selection, tasks, automatic presets or public queries. */
export class UnsentText {
  readonly retention?: UnsentRetention;
  constructor(io?: UnsentIO, scope?: ViewScope) {
    if (io && scope) this.retention = new UnsentRetention(this, io, scope);
  }
  private files: ProjectFile[] = [];
  private keys: ProjectState['chapterKeys'];
  private entries: PendingText[] = [];
  private sequence = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.entries;
  private publish(next: PendingText[]) {
    if (next.length === this.entries.length && next.every((row, index) => row === this.entries[index])) return;
    this.entries = next;
    for (const listener of this.listeners) listener();
  }
  edit(previous: PendingText | undefined, input: Omit<PendingText, 'token'>) {
    if (!input.text.trim()) {
      if (previous) this.drop(previous);
      return;
    }
    const token = previous && this.entries.includes(previous) ? previous.token : ++this.sequence;
    const entry = { ...input, token };
    this.publish([entry, ...this.entries.filter((row) => row.token !== token)].slice(0, 24));
    return entry;
  }
  drop(item: PendingText) {
    this.publish(this.entries.filter((row) => row !== item));
  }
  // Explicit handoff from the discussion. The packet is plain, editable text.
  // Recovering it must never resubmit the discussion or consume a bookmark again.
  fromDiscussion(path: string, text: string, mode: 'continue' | 'reread' = 'continue') {
    if (!text.trim() || text.length > 200000) throw Error('请填写写作要求，并将连同讨论的总长度控制在 20 万字符内。');
    const same = this.entries.find(row => row.path === path && row.kind === 'intent' &&
      row.role === 'writer' && row.mode === mode && row.text === text);
    if (same) return same;
    if (this.entries.length >= 24) throw Error('已有 24 份未发送的文字。请先到写作页处理一份，再带过去。');
    return this.edit(undefined, {path, kind: 'intent', role: 'writer', mode, text})!;
  }
  // Only a successful rebuild promotes typed text to a material. Preserve subsequent edits on late replies.
  stage(item: PendingText, id: string) {
    if (!this.entries.includes(item) || item.kind !== 'note') return;
    this.publish([{ ...item, noteId: id }, ...this.entries.filter((row) => row !== item && row.noteId !== id)]);
  }
  onSubmission(
    path: string | undefined,
    role: AgentRole,
    current: PendingText | undefined,
    pack?: ContextPack
  ) {
    const notes = pack?.items.filter((row) => row.kind === 'author-note' && row.included);
    const sent = this.entries.filter(
      (row) =>
        row.path === path &&
        row.role === role &&
        (row === current ||
          (row.noteId && notes?.some((note) => note.id === row.noteId && note.content === row.text.trim())))
    );
    return () => this.publish(this.entries.filter((row) => !sent.includes(row)));
  }
  savedRows(): StoredInput[] {
    return this.entries.map(({ path, text, role, mode, kind, singleChapterDepth }) => ({
      ...(singleChapterDepth && { singleChapterDepth }),
      text,
      role,
      mode,
      kind,
      target: path ? this.keys?.[path] ?? path : undefined,
    }));
  }
  recover(rows: StoredInput[]) {
    if (!rows.length) return;
    const names = new Map(this.files.map(({ path }) => [this.keys?.[path] ?? path, path]));
    const restored: PendingText[] = [];
    for (const { target, role, mode, kind, text, singleChapterDepth } of rows) {
      const path = target ? names.get(target) : undefined;
      if (target && !path) continue;
      restored.push({
        path,
        role,
        mode,
        kind,
        text,
        ...(singleChapterDepth && { singleChapterDepth }),
        token: ++this.sequence,
      });
    }
    this.publish([...this.entries, ...restored].slice(0, 24));
  }
  followMove(from: string, to: string) {
    // File identity is independent of the choice to keep a copy after exit.
    if (this.keys || this.retention) this.keys = { ...this.keys, [to]: this.keys?.[from] ?? from };
    this.publish(
      this.entries
        .filter((row) => row.path !== to)
        .map((row) => (row.path === from ? { ...row, path: to } : row))
    );
  }
  retain(files: ProjectFile[], keys?: ProjectState['chapterKeys']) {
    const previous = this.keys;
    this.files = files;
    this.keys = keys;
    if (!this.entries.length) return;
    const paths = new Set(files.map((file) => file.path));
    this.publish(
      this.entries.filter(
        ({ path }) => !path || (paths.has(path) && (keys?.[path] ?? path) === (previous?.[path] ?? path))
      )
    );
  }
}
