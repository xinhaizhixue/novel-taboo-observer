import { useEffect, useState } from 'react';
import { marks, ranges, sourceOf, type IdeaScope, type IdeaState, type IdeasApi } from '../shared/ideas';
import type { ViewScope } from '../shared/types';

// Store only a pointer. An old or duplicate project must never receive a copy
// of a line after the author has withdrawn or changed the original.
function storageKey(scope: IdeaScope) {
  return 'study' in scope ? '' : 'home-idea.' + JSON.stringify([
    scope.projectRoot, scope.localCopyId, scope.projectId, scope.workId,
  ]);
}

export function homeIdea(scope: IdeaScope) {
  const key = storageKey(scope);
  try { return key && localStorage.getItem(key) || ''; }
  catch { return ''; }
}

export function setHomeIdea(scope: IdeaScope, id: string) {
  const key = storageKey(scope);
  if (!key) return false;
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

export function visibleIdea(book: IdeaState, id: string) {
  const pin = book.pins.find(p => p.id === id && !p.paused);
  const turn = pin && book.turns.find(t => t.id === pin.turn);
  if (pin && turn?.answer && !turn.hidden && sourceOf(turn, pin)) return { pin, turn };
}

export type RevisitIdea = { id: string; revision: string; beside: boolean };

type Props = {
  scope: ViewScope;
  api: IdeasApi;
  hasChapters: boolean;
  open(target: RevisitIdea): void;
};

export function IdeaOnReturn(props: Props) {
  const id = homeIdea(props.scope);
  return id ? <HomeQuote key={JSON.stringify([storageKey(props.scope), id])} {...props} id={id} /> : null;
}

function HomeQuote({ scope, api, id, open, hasChapters }: Props & { id: string }) {
  const [source] = useState({ api, scope });
  const [entry, show] = useState<(NonNullable<ReturnType<typeof visibleIdea>> & { revision: string })>();
  const [removed, remove] = useState(false);
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let stale = false;
    void source.api.read(source.scope).then(book => {
      if (stale || homeIdea(source.scope) !== id) return;
      const found = visibleIdea(book, id);
      if (found) show({ ...found, revision: book.revision });
      else fail('首页标记已停用、移除或找不到出处。');
    }).catch(() => { if (!stale) fail('这次没能读到首页标记。'); });
    return () => { stale = true; };
  }, [source, id, attempt]);
  if (removed || (!entry && !error)) return null;
  return <aside className="home-quote" aria-label="留在首页的原话">
    {entry && <>
      <small>留在首页 · {marks[entry.pin.kind]} · {entry.pin.scope === 'person' ? entry.pin.person : ranges[entry.pin.scope]}
        {' · '}{entry.turn.at.slice(0, 10)} 的讨论</small>
      <blockquote tabIndex={0}>
        {entry.pin.quote}
        {entry.pin.reason && <div>我的理由　{entry.pin.reason}</div>}
      </blockquote>
      <button onClick={() => open({ id, revision: entry.revision, beside: false })}>回到当时的讨论</button>
      {hasChapters && <button onClick={() => open({ id, revision: entry.revision, beside: true })}>对照正文</button>}
    </>}
    {error && <span role="status">{error}</span>}
    {!entry && <button onClick={() => { fail(''); retry(n => n + 1); }}>重读标记</button>}
    <button onClick={() => {
      if (homeIdea(scope) !== id || setHomeIdea(scope, '')) remove(true);
      else fail('未能取下，请检查本机存储。');
    }}>从首页取下</button>
  </aside>;
}
