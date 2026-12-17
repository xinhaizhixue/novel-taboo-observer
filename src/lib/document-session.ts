import { errorMessage } from './format';
import { hasNewerRecovery } from './recovery';
import type {
  CloseDraftStatus,
  ProjectFile,
  FileReadResult,
  InterruptedDocument,
  MergeDraft,
  SaveState,
  WorkbenchApi,
} from '../shared/types';

export type DocumentScope = import('../shared/types').ViewScope;

// Never spread the whole buffer into a scope. The same check is used for an
// open editor, delayed writes, backups, merges and the history chooser.
export function documentScope({ projectRoot, projectId, workId, localCopyId }: DocumentScope): DocumentScope {
  return { projectRoot, projectId, workId, localCopyId };
}
export function sameDocumentScope(a: DocumentScope, b: DocumentScope) {
  return (
    a.projectRoot === b.projectRoot &&
    a.workId === b.workId &&
    a.projectId === b.projectId &&
    a.localCopyId === b.localCopyId
  );
}
// Only this kind of warning expires when the working draft reaches disk.
export class DraftProtectionError extends Error {}

export interface BufferState extends DocumentScope {
  /** Changes on a whole-document replacement, never on an ordinary keystroke or save. */
  editorId?: number;
  /** The input method is still choosing a word. Never save or review its provisional text. */
  composing?: boolean;
  /** Frozen only during IME composition. Kept by reference, never serialized with a manuscript. */
  beforeComposition?: string;
  /** Applies only to this exact revision. Typing or an explicit save bypasses the retry delay. */
  failedSaves?: number;
  path: string;
  content: string;
  savedContent: string;
  diskHash: string;
  version: number;
  state: SaveState;
  /** Older mirrors may have the base hash but no verified text for comparison. */
  unverifiedBase?: boolean;
  mergeDraft?: MergeDraft;
  mergeComposing?: boolean;
  beforeMergeComposition?: MergeDraft;
  conflict?: { diskContent: string; actualHash: string };
}

export function confirmedContent(draft: BufferState) {
  return draft.composing ? draft.beforeComposition ?? draft.savedContent : draft.content;
}

type DiskChange = { path: string; hash: string; content: string } & Partial<DocumentScope>;
export function sameDraft(current: BufferState | null | undefined, expected: BufferState) {
  return (
    !!current &&
    sameDocumentScope(current, expected) &&
    current.path === expected.path &&
    current.editorId === expected.editorId &&
    current.version === expected.version &&
    current.content === expected.content &&
    current.conflict?.actualHash === expected.conflict?.actualHash
  );
}
type EditorApi = Pick<WorkbenchApi, 'createRecovery' | 'writeFile' | 'updateBufferState' | 'readFile'>;

/** A session owns exactly one open document. React renders snapshots but never decides which write was acknowledged. */
export class DocumentSession {
  current: BufferState | null = null;
  private epoch = 0;
  private editorId = 0;
  private writing?: Promise<void>;
  private sending?: string;
  private loading = 0;
  private diskRead = 0;
  private merging = false;
  private pendingDisk?: DiskChange;

  constructor(
    private api: EditorApi,
    private render: (state: BufferState | null) => void,
    private onError: (error: unknown) => void
  ) {}

  private publish(next: BufferState | null, mirror = true) {
    if (
      next?.failedSaves &&
      (next.version !== this.current?.version || next.state === 'saved' || next.conflict)
    )
      next = { ...next, failedSaves: undefined };
    const previous = this.current;
    this.current = next;
    this.render(next);
    if (!next || !mirror) return;
    // Mirror each change without waiting for the save timer.
    const newBase =
      !previous ||
      previous.state === 'saved' ||
      previous.editorId !== next.editorId ||
      previous.diskHash !== next.diskHash;
    void this.mirror(next, newBase).catch(this.onError);
  }

  private mirror(next: BufferState, includeBase = false) {
    const dirty = next.state !== 'saved' || !!next.composing;
    const merge = next.mergeComposing ? next.beforeMergeComposition : next.mergeDraft;
    return this.api.updateBufferState({
      ...documentScope(next),
      path: next.path,
      hash: next.diskHash,
      dirty,
      ...(dirty ? { content: confirmedContent(next) } : {}),
      ...(dirty && includeBase && !next.unverifiedBase ? { baseContent: next.savedContent } : {}),
      ...(dirty && merge ? { mergeDraft: merge } : {}),
    });
  }

  /** A final acknowledged mirror after the native window stops accepting input.
   * Never choose an IME candidate, overwrite a conflict, or start a save here. */
  async prepareClose(): Promise<CloseDraftStatus> {
    if (this.writing) await this.writing;
    const draft = this.current;
    if (!draft) return 'ready';
    if (draft.composing || draft.mergeComposing) return 'composing';
    if (draft.state !== 'saved') await this.mirror(draft);
    return draft === this.current ? 'ready' : 'changed';
  }

  reset() {
    ++this.epoch;
    ++this.loading;
    ++this.diskRead;
    this.sending = undefined;
    this.writing = undefined;
    this.pendingDisk = undefined;
    this.publish(null);
  }

  /** The main process has moved a verified file without replacing its bytes. Keep
   * this editor (including undo and late input), invalidate reads from its former name. */
  followMove(scope: DocumentScope, from: string, to: string, expectedHash: string) {
    const live = this.current;
    if (!live || live.path !== from || !sameDocumentScope(live, scope)) return false;
    ++this.loading;
    ++this.epoch;
    ++this.diskRead;
    this.sending = undefined;
    this.writing = undefined;
    // A watcher may observe the brief removal of the old path. An unrelated
    // outside edit still needs a fresh comparison at the destination.
    const conflict =
      live.conflict?.actualHash === 'missing' && live.diskHash === expectedHash ? undefined : live.conflict;
    const dirty = live.content !== live.savedContent || live.diskHash !== expectedHash;
    this.publish({
      ...live,
      path: to,
      conflict,
      state: conflict ? 'conflict' : dirty ? 'dirty' : 'saved',
      version: live.version + 1,
    });
    return true;
  }

  composition(origin: BufferState, active: boolean) {
    const current = this.current;
    if (
      !current ||
      current.editorId !== origin.editorId ||
      !sameDocumentScope(current, origin) ||
      current.path !== origin.path ||
      !!current.composing === active
    )
      return;
    // Do not wait for the first character to become dirty. A watcher may
    // otherwise remount CodeMirror while a candidate window is still open.
    if (active) ++this.loading;
    this.publish({ ...current, composing: active, beforeComposition: active ? current.content : undefined });
    if (active) return;
    const pending = this.pendingDisk;
    this.pendingDisk = undefined;
    if (pending) this.external(pending);
  }

  input(origin: BufferState, content: string) {
    const current = this.current;
    if (
      current &&
      current.editorId === origin.editorId &&
      sameDocumentScope(current, origin) &&
      current.path === origin.path
    ) {
      this.edit(content);
      return true;
    }
    if (content === origin.content || (current?.content === content && current.path === origin.path))
      return false;
    // A late compositionend can still arrive from the old view during a disk change.
    // Never silently assign it the *new* disk hash. Either keep a mergeable pair or preserve a separate draft.
    const late = { ...origin, content };
    void this.backup(late, 'late-editor-input').catch(this.onError);
    if (
      current &&
      current.state === 'saved' &&
      !this.writing &&
      sameDocumentScope(current, origin) &&
      current.path === origin.path
    ) {
      this.publish({
        ...late,
        version: current.version + 1,
        editorId: ++this.editorId,
        state: 'conflict',
        conflict: { diskContent: current.content, actualHash: current.diskHash },
      });
    } else this.onError(new Error('换稿时仍有文字输入，未覆盖当前稿。请检查原稿的本地历史。'));
    return false;
  }

  replace(content: string) {
    const prev = this.current;
    if (!prev || content === prev.content) return;
    this.publish({
      ...prev,
      content,
      editorId: ++this.editorId,
      version: prev.version + 1,
      state: prev.conflict ? 'conflict' : 'dirty',
    });
  }

  edit(content: string) {
    const prev = this.current;
    if (!prev || content === prev.content) return;
    const state = prev.conflict
      ? 'conflict'
      : this.writing || content !== prev.savedContent
      ? 'dirty'
      : 'saved';
    this.publish({ ...prev, content, version: prev.version + 1, state });
  }

  /** The merge box is a second manuscript. Keep the original draft intact and
   * pin the manual result to the external version against which it was typed. */
  mergeInput(origin: BufferState, content: string | undefined, composing = false) {
    const live = this.current;
    if (!live?.conflict || !sameDraft(live, origin) || this.merging) return;
    const mergeDraft = content === undefined ? undefined : { content, comparedHash: live.conflict.actualHash };
    const beforeMergeComposition = !composing
      ? undefined
      : live.mergeComposing
      ? live.beforeMergeComposition
      : live.mergeDraft;
    this.publish({ ...live, mergeDraft, mergeComposing: composing, beforeMergeComposition });
    if (composing) return;
    const pending = this.pendingDisk;
    this.pendingDisk = undefined;
    if (pending) this.external(pending);
  }

  external(change: DiskChange) {
    const prev = this.current;
    if (
      !prev ||
      prev.path !== change.path ||
      (change.projectRoot && change.projectRoot !== prev.projectRoot) ||
      (change.projectId !== undefined && !sameDocumentScope(prev, change as DocumentScope))
    )
      return;
    ++this.diskRead;
    if (prev.composing || prev.mergeComposing) {
      // Keep even a reversion to the initial hash. Only the last external
      // version is relevant when composition ends.
      this.pendingDisk = change;
      return;
    }
    if (change.hash === (prev.conflict?.actualHash ?? prev.diskHash)) return;
    if (this.sending === change.content && change.hash !== 'missing' && !prev.conflict) return;
    if (prev.state !== 'saved' || change.hash === 'missing') {
      if (!prev.conflict) void this.backup(prev, 'before-external-conflict').catch(this.onError);
      this.publish({
        ...prev,
        state: 'conflict',
        conflict: { diskContent: change.content, actualHash: change.hash },
      });
    } else {
      this.publish({
        ...prev,
        editorId: ++this.editorId,
        content: change.content,
        savedContent: change.content,
        diskHash: change.hash,
        version: prev.version + 1,
      });
    }
  }

  // Native file notifications can be coalesced, in particular across sleep and directory changes.
  // A successful project snapshot is a second observation. Never apply an older observation to a
  // newly opened editor, a saved version, or a newer disk signal.
  beforeCatalogue(scope: DocumentScope) {
    const initial = this.current,
      epoch = this.epoch,
      read = this.diskRead;
    if (!initial || !sameDocumentScope(initial, scope) || this.sending !== undefined) return;
    return (files: readonly Pick<ProjectFile, 'path' | 'hash' | 'unreadable'>[]) => {
      const current = this.current;
      if (
        !current ||
        epoch !== this.epoch ||
        read !== this.diskRead ||
        this.sending !== undefined ||
        current.editorId !== initial.editorId ||
        current.path !== initial.path ||
        current.diskHash !== initial.diskHash ||
        !sameDocumentScope(current, initial)
      )
        return;
      const row = files.find((item) => item.path === current.path);
      if (row?.unreadable) return;
      const known = this.pendingDisk?.hash ?? current.conflict?.actualHash ?? current.diskHash;
      if (!row) {
        if (known !== 'missing') this.external({ path: current.path, hash: 'missing', content: '' });
        return;
      }
      if (row.hash !== known) void this.refresh(current.path);
    };
  }

  async refresh(path: string) {
    const epoch = this.epoch;
    const read = ++this.diskRead;
    try {
      const doc = this.current;
      if (!doc || doc.path !== path) return;
      const file = await this.api.readFile(path, documentScope(doc));
      if (epoch === this.epoch && read === this.diskRead) this.external(file);
    } catch {
      /* Deletion is handled by the file watcher. A failed read is never treated as empty text. */
    }
  }

  private async backup(doc: BufferState, reason: string) {
    await this.api.createRecovery({
      ...documentScope(doc),
      path: doc.path,
      content: confirmedContent(doc),
      reason,
    });
  }

  private protection?: { draft: BufferState; done: Promise<boolean> };
  protect(reason: 'periodic-dirty-buffer' | 'window-blur' | 'save-failed') {
    const live = this.current;
    if (!live || live.composing || live.mergeComposing || live.state === 'saved') return Promise.resolve(false);
    if (
      this.protection &&
      live.mergeDraft === this.protection.draft.mergeDraft &&
      sameDraft(live, this.protection.draft)
    )
      return this.protection.done;
    const epoch = this.epoch;
    const done = this.backup(live, reason)
      .then(() =>
        live.mergeDraft && live.mergeDraft.content !== live.content
          ? this.backup({ ...live, content: live.mergeDraft.content }, 'merge-interrupted')
          : undefined
      )
      .then(() => true)
      .catch((error) => {
        if (epoch === this.epoch && this.current?.state !== 'saved' && this.current?.path === live.path)
          this.onError(
            new DraftProtectionError('本机备份失败。请先复制未保存的文字到安全位置。' + errorMessage(error))
          );
        return false;
      })
      .finally(() => {
        if (this.protection?.done === done) this.protection = undefined;
      });
    this.protection = { draft: live, done };
    return done;
  }

  private async persist(sent: BufferState, epoch: number, reason: string) {
    const { path, content, diskHash: expectedHash } = sent;
    this.sending = content;
    this.publish({ ...sent, state: 'saving' }, false);
    try {
      const saved = await this.api.writeFile({ ...documentScope(sent), path, content, expectedHash, reason });
      const live = this.current;
      if (!live || epoch !== this.epoch || live.path !== path) return;
      ++this.diskRead;
      if (saved.conflict) {
        const conflict = live.conflict || saved.conflict;
        this.publish({ ...live, state: 'conflict', conflict });
        await this.backup(live, 'before-external-conflict');
        return;
      }
      if (saved.path !== path || saved.content !== content)
        throw new Error('保存回执与本次稿件不一致，请重新确认。');
      const conflict = live.conflict?.actualHash === saved.hash ? undefined : live.conflict;
      this.publish({
        ...live,
        savedContent: content,
        diskHash: saved.hash,
        conflict,
        state: conflict ? 'conflict' : live.content === content ? 'saved' : 'dirty',
      });
      if (saved.warning) this.onError(new Error(saved.warning));
    } catch (error) {
      if (epoch !== this.epoch) return;
      const live = this.current;
      if (!live || live.conflict) {
        this.onError(error);
        return;
      }
      const failedSaves = sameDraft(live, sent) ? (live.failedSaves ?? 0) + 1 : undefined;
      this.publish({ ...live, state: 'dirty', failedSaves });
      this.onError(new DraftProtectionError('稿件未保存。' + errorMessage(error)));
      // Keep a local copy on the first failure. Periodic recovery is
      // independent of retries and manual saves never wait for either.
      if (!failedSaves || failedSaves === 1) void this.protect('save-failed');
    } finally {
      if (epoch === this.epoch) this.sending = undefined;
    }
  }

  async save(reason = 'editor-save') {
    const epoch = this.epoch;
    if (this.writing) await this.writing;
    if (epoch !== this.epoch || this.current?.composing) return false;
    if (this.current?.state === 'dirty' && !this.writing) {
      this.writing = this.persist(this.current, epoch, reason).finally(() => {
        if (epoch === this.epoch) this.writing = undefined;
      });
    }
    await this.writing;
    return (
      epoch === this.epoch && !this.current?.composing && (!this.current || this.current.state === 'saved')
    );
  }

  /** Check in the same turn as starting the operation. Input or a file
   * change can arrive after awaiting the save. A book switch also invalidates
   * any unresolved open belonging to its old scope. */
  readyToLeave(changingBook = false) {
    const draft = this.current;
    if (this.writing || this.merging || (draft && (draft.state !== 'saved' || draft.composing))) {
      this.onError(new Error('还有新的输入，请先保存再切换。'));
      return false;
    }
    if (changingBook) {
      ++this.loading;
      ++this.diskRead;
    }
    return true;
  }

  async canLeave(autosave: boolean) {
    if (this.writing) await this.writing;
    if (this.current?.composing) {
      this.onError(new Error('输入法还在选字，请先确认或取消选字再切换。'));
      return false;
    }
    if (!this.current || this.current.state === 'saved') return true;
    if (this.current.state === 'dirty' && autosave && (await this.save('switch-file'))) return true;
    this.onError(
      new Error(
        this.current?.conflict ? '请先处理当前文件的版本冲突。' : '当前文件还有未保存的内容，请保存后再切换。'
      )
    );
    return false;
  }

  /** Restore directly from the main process mirror. Never publish the disk copy as a
   * clean buffer between the crash and restoring the author's draft. */
  resume(scope: DocumentScope, draft: InterruptedDocument) {
    if (this.current || this.writing || (draft.disk && draft.disk.path !== draft.path))
      throw new Error('当前编辑内容已变化。未替换稿件，请核对本地历史。');
    ++this.loading;
    ++this.epoch;
    ++this.diskRead;
    const { path, content, hash, disk, mergeDraft, unreadable } = draft;
    const conflict = !!mergeDraft || !disk || (hash !== disk.hash && disk.content !== content);
    const base = disk && hash === disk.hash ? disk.content : draft.baseContent;
    const actualHash = disk?.hash ?? (unreadable ? 'unreadable' : 'missing');
    this.publish({
      ...scope,
      path,
      content,
      editorId: ++this.editorId,
      version: 1,
      savedContent: conflict ? base ?? '' : disk!.content,
      unverifiedBase: conflict && base === undefined,
      mergeDraft,
      diskHash: conflict ? hash : disk!.hash,
      state: conflict ? 'conflict' : content === disk?.content ? 'saved' : 'dirty',
      conflict: conflict ? { diskContent: disk?.content ?? '', actualHash } : undefined,
    });
  }

  async open(scope: DocumentScope, path: string, autosave: boolean): Promise<FileReadResult | undefined> {
    const ticket = ++this.loading;
    if (this.current?.path === path && sameDocumentScope(this.current, scope)) {
      return { path, content: this.current.content, hash: this.current.diskHash, size: 0, modifiedAt: '' };
    }
    if (!(await this.canLeave(autosave)) || ticket !== this.loading) return;
    if (!this.readyToLeave()) return;
    const previous = this.current;
    const file = await this.api.readFile(path, scope);
    if (ticket !== this.loading) return;
    if (this.current !== previous || file.path !== path) {
      this.onError(new Error('切换时稿件又有变化，已保留正在编辑的内容。'));
      return;
    }
    ++this.epoch;
    ++this.diskRead;
    this.publish({
      ...scope,
      editorId: ++this.editorId,
      path,
      content: file.content,
      savedContent: file.content,
      diskHash: file.hash,
      version: 1,
      state: 'saved',
    });
    return file;
  }

  // Checking backups can take longer than opening the text. Do not let
  // that delayed callback retarget a search, quoted passage or Writer task.
  async checkHistory(file: FileReadResult, scope: DocumentScope, list: WorkbenchApi['listRecovery']) {
    const opened = this.current;
    if (
      !opened ||
      opened.path !== file.path ||
      !sameDocumentScope(scope, opened) ||
      opened.diskHash !== file.hash ||
      opened.content !== file.content
    )
      return 'superseded';
    if (!file.modifiedAt) return 'current';
    const ticket = this.loading;
    const stale = () => this.current !== opened || ticket !== this.loading;
    try {
      const entries = await list(file.path, scope);
      if (stale()) return 'superseded';
      return hasNewerRecovery(file, entries) ? 'offer' : 'current';
    } catch {
      if (stale()) return 'superseded';
      this.onError(new Error('稿件已打开，暂时无法核对历史备份。可以稍后打开历史版本再试。'));
      return 'current';
    }
  }

  async restore(baseline: BufferState, content: string, source: 'round' | 'history') {
    if (
      this.current !== baseline ||
      baseline.composing ||
      baseline.state !== 'saved' ||
      this.writing ||
      this.merging
    )
      throw new Error('底稿有变化或仍在保存。请先保存，再重新比较版本。');
    if (baseline.content === content) return;
    await this.backup(baseline, 'before-' + source + '-restore');
    if (this.current !== baseline) throw new Error('备份时稿件有变化，请重新比较。');
    this.replace(content);
    if (!(await this.save(source + '-restore')) || this.current?.content !== content)
      throw new Error('恢复未完成。已保留备份，请核对当前内容和保存状态。');
  }

  async resolve(doc: BufferState, merged?: string) {
    if (this.merging || doc.composing || doc.mergeComposing || !doc.conflict || this.current !== doc) return;
    if (merged !== undefined && doc.conflict.actualHash === 'unreadable')
      return '磁盘文件无法读取。未尝试覆盖。';
    this.merging = true;
    try {
      await this.backup(doc, 'before-conflict-resolution');
      if (doc.mergeDraft && doc.mergeDraft.content !== doc.content)
        await this.backup({ ...doc, content: doc.mergeDraft.content }, 'merge-interrupted');
      if (merged !== undefined && doc.conflict.actualHash !== 'missing' && merged !== doc.conflict.diskContent)
        await this.backup({ ...doc, content: doc.conflict.diskContent }, 'before-conflict-external');
      if (this.current !== doc) throw new Error('磁盘版本再次变化，请查看新的差异。');
      const { actualHash: diskHash, diskContent: savedContent } = doc.conflict;
      if (merged === undefined && (diskHash === 'missing' || diskHash === 'unreadable')) {
        this.publish({ ...doc, state: 'saved' });
        this.reset();
        return;
      }
      const next = {
        ...doc,
        editorId: ++this.editorId,
        diskHash,
        savedContent,
        content: merged ?? savedContent,
        unverifiedBase: undefined,
        mergeDraft: undefined,
        mergeComposing: undefined,
        conflict: undefined,
        version: doc.version + 1,
      };
      this.publish({ ...next, state: merged === undefined ? 'saved' : 'dirty' });
      if (merged !== undefined) await this.save('conflict-resolution');
      else await this.refresh(doc.path);
    } catch (error) {
      this.onError(error);
      return errorMessage(error);
    } finally {
      this.merging = false;
    }
  }
}
