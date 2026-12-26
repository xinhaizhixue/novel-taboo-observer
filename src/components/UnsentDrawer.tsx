import { useFileNames } from '../lib/file-names';
import { useLayoutEffect, useRef, useId, useState, useSyncExternalStore } from 'react';
import { ASSISTANTS, WRITING_ACTIONS } from '../shared/creative-actions';
import type { ContextPack, AgentRole } from '../shared/types';
import type { PendingText, UnsentText } from '../lib/unsent-text';
import type { UnsentRetention } from '../lib/unsent-retention';

function RetentionChoice({ policy, count }: { policy: UnsentRetention; count: number }) {
  const { local, busy, pending, error } = useSyncExternalStore(policy.subscribe, policy.status);
  const [expanded, show] = useState(false);
  const id = useId();
  if (!count && !local && !error) return null;
  return (
    <div className="unsent-choice">
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => show(!expanded)}>
        {local ? (pending ? '正在暂存…' : count ? '已在本机暂存' : '本机暂存已开启') : '仅本次打开'} · 暂存设置
      </button>
      {error && <p role="alert">{error}</p>}
      <div id={id} hidden={!expanded}>
        <p>只保留这部作品最近 24 份输入，含从讨论页带来的要求和讨论文字。发送或丢弃后移除。联网提问、选段和权限不保存。</p>
        <p>开启后写入本机的叙舟数据目录（未加密）。关闭会清除本机副本，当前窗口保留文字。</p>
        <button type="button" disabled={busy} onClick={() => void policy.setLocal(!local)}>
          {local ? '关闭并清除本机副本' : '开启本机暂存'}
        </button>
        {local && error && (
          <button type="button" disabled={busy} onClick={() => void policy.setLocal(true)}>
            重试暂存
          </button>
        )}
      </div>
    </div>
  );
}
export function UnsentHome({
  store,
  onOpen,
  activeFile,
}: {
  store: UnsentText;
  onOpen(row: PendingText): void;
  activeFile?: string;
}) {
  const { chapterLabel } = useFileNames();
  const entries = useSyncExternalStore(store.subscribe, store.snapshot);
  const [expanded, show] = useState(false);
  const id = useId();
  if (!entries.length) return null;
  return (
    <div className="unsent-home">
      <button aria-expanded={expanded} aria-controls={id} onClick={() => show(!expanded)}>
        未发送的文字 · {entries.length} 份
      </button>
      <div id={id} hidden={!expanded}>
        {expanded &&
          entries.map((entry) => (
            <section key={entry.token}>
              <b>
                {entry.path ? chapterLabel(entry.path) : '未指定章节'} · {ASSISTANTS[entry.role].name}
                {entry.kind === 'note' ? ' · 本轮补充' : entry.singleChapterDepth ? ' · 只读本章' : ''}
              </b>
              <p>{entry.text}</p>
              <button onClick={() => onOpen(entry)}>
                {!entry.path && activeFile ? '到当前稿找回文字' : '去助手找回'}
              </button>
            </section>
          ))}
      </div>
    </div>
  );
}

export function UnsentDrawer({
  store,
  path,
  role,
  pack,
  objective,
  onRecover,
  recoverToken,
  canReadOne,
}: {
  canReadOne?: boolean;
  recoverToken?: number;
  store: UnsentText;
  path?: string;
  role: AgentRole;
  pack: ContextPack | null;
  objective: string;
  onRecover(text: string, source: PendingText): void;
}) {
  const { chapterLabel } = useFileNames();
  const entries = useSyncExternalStore(store.subscribe, store.snapshot);
  const atFile = entries.filter(
    (entry) =>
      (entry.path === path || (!entry.path && entry.token === recoverToken)) &&
      entry.role === role &&
      entry.text.trim() !== objective.trim() &&
      (!entry.noteId ||
        !pack?.items.some(
          (row) => row.kind === 'author-note' && row.id === entry.noteId && row.content === entry.text.trim()
        ))
  );
  const chosen = atFile.findIndex((row) => row.token === recoverToken);
  if (chosen > 0) atFile.unshift(...atFile.splice(chosen, 1));
  const focus = chosen < 0 ? undefined : recoverToken;
  const drawer = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const area = drawer.current;
    if (!area || !focus) return;
    area.open = true;
    const frame = requestAnimationFrame(() => {
      if (!area.isConnected || !area.open) return;
      const button = area.querySelector<HTMLButtonElement>('button');
      button?.focus({ preventScroll: true });
      button?.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  const policy = store.retention ? <RetentionChoice policy={store.retention} count={entries.length} /> : null;
  if (!atFile.length) return policy;
  function append(entry: PendingText) {
    if (entry.singleChapterDepth && !canReadOne) return;
    onRecover(objective.trim() ? objective.trimEnd() + '\n' + entry.text : entry.text, entry);
    store.drop(entry);
  }
  return (
    <>
      {policy}
      <details className="unsent-drawer" ref={drawer}>
        <summary>找回未发送的文字 · {atFile.length}</summary>
        <p>找回后请核对写法、范围和材料。不会带入旧授权。</p>
        {atFile.map((entry) => (
          <div key={entry.token}>
            <span>
              {entry.kind === 'note'
                ? '本轮补充'
                : entry.mode
                ? WRITING_ACTIONS[entry.mode].label
                : ASSISTANTS[entry.role].name}
            </span>
            {entry.singleChapterDepth && (
              <p>只读本章 · 保留阅读深度，不附上次答复。可从原任务点“继续问本章”。</p>
            )}
            {!entry.path && path && <p>原来没有指定文件。填入后请核对当前的「{chapterLabel(path)}」。</p>}
            <p>{entry.text}</p>
            {entry.singleChapterDepth && !canReadOne && <p>请先回到原章，或另起单章咨询。</p>}
            <button
              className="recover-intent"
              type="button"
              disabled={!!entry.singleChapterDepth && !canReadOne}
              onClick={() => append(entry)}
            >
              {objective.trim() ? '附到意图末尾' : '填入创作意图'}
            </button>
            <button className="text-action" type="button" onClick={() => store.drop(entry)}>
              丢弃
            </button>
          </div>
        ))}
      </details>
    </>
  );
}
