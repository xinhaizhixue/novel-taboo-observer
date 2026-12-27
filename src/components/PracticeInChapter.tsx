import { useLayoutEffect, useRef, useState } from 'react';
import { chapterLabel } from '../shared/work-scope';
import { placePractice, type PracticePair } from '../shared/try-in-chapter';
import type { DiscussionShelf } from './IdeaPages';
import { errorMessage } from '../lib/format';
import { Modal } from './Modal';

export function PracticeInChapter({ pair, tradeoff, shelf, close, prepare }: {
  pair: PracticePair;
  tradeoff?: string;
  shelf: DiscussionShelf;
  close(): void;
  prepare?(pair: PracticePair): Promise<void>;
}) {
  const [page, show] = useState<ReturnType<typeof placePractice>>();
  const [trial, switchText] = useState(false);
  const [include, choose] = useState(false);
  const [problem, report] = useState('');
  const [busy, lock] = useState(false);
  const marked = useRef<HTMLElement>(null);
  const available = shelf.chapters.includes(pair.path) && pair.path !== shelf.unsaved;
  const read = shelf.read;
  const latest = useRef({ read });
  useLayoutEffect(() => { latest.current = { read }; });
  useLayoutEffect(() => {
    let live = true;
    show(undefined);
    report('');
    if (available) void latest.current.read(pair.path).then(file => {
      if (live) show(placePractice(pair, file));
    }).catch(e => { if (live) report(errorMessage(e)); });
    return () => { live = false; };
  }, [pair, available]);
  useLayoutEffect(() => {
    if (marked.current?.parentElement) {
      const place = marked.current;
      const view = place.parentElement!;
      view.scrollTop += place.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight * 0.35;
    }
  }, [page, trial]);
  return <Modal title="把试笔放回原章读" locked={busy} onClose={close}>
    <div className="beside-idea">
      <small>{chapterLabel(pair.path)} · 讨论时的保存稿 {pair.hash.slice(0, 12)} · 只在本机预览，不改原文</small>
      {!available ? <p role="alert">章节有未保存的改动或已移走，请先核对原稿。</p> :
        problem ? <p role="alert">{problem}</p> : !page ? <p role="status">正在核对原句和版本…</p> : <>
          <div className="idea-row">
            <button disabled={busy} aria-pressed={!trial} onClick={() => switchText(false)}>读原句</button>
            <button disabled={busy} aria-pressed={trial} onClick={() => switchText(true)}>换成试笔读</button>
            <small aria-live="polite">{trial ? '现在读的是试笔' : '现在读的是原稿'}，上下文相同</small>
          </div>
          <p className="idea-preview practice-page" tabIndex={0} aria-label={trial ? '试笔放回本章' : '本章原稿'}>
            {page.before}<mark ref={marked}>{trial ? page.example : page.quote}</mark>{page.after}
          </p>
          {trial && prepare && <>
            {tradeoff && <div className="practice-note">
              <label><input type="checkbox" aria-label="也带上这段得失" checked={include} disabled={busy}
                onChange={e=>choose(e.target.checked)}/> 也带上这段得失</label>
              <p>{tradeoff}</p>
            </div>}
            <small>将带上原句、试笔{include && tradeoff ? '和这段得失' : ''}，不带其他讨论。到写作页确认后，写手可以改动整章，也可保留原稿。</small>
            <div className="idea-row">
              <button disabled={busy} onClick={async () => {
                lock(true);
                try { await prepare(include && tradeoff ? { ...pair, tradeoff } : pair); }
                catch (e) { report(errorMessage(e)); }
                finally { lock(false); }
              }}>带这处去准备整章通读</button>
            </div>
          </>}
        </>}
      <div className="idea-row"><button disabled={busy} onClick={close}>回到讨论</button></div>
    </div>
  </Modal>;
}
