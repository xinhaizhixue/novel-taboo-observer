import { useLayoutEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/format';
import { isLetter, marks, ranges, type Bookmark, type IdeaBook, type IdeaTurn } from '../shared/ideas';
import { ideaPage, manuscriptPath, type IdeaPage } from '../shared/idea-pages';
import { chapterLabel } from '../shared/work-scope';
import type { DiscussionShelf } from './IdeaPages';
import { FindWords, ReadableWords } from './IdeaPreview';
import { Modal } from './Modal';
import { Select } from './Select';

// Keep the question out of the reader's hands. The author alone sees the
// original inspiration alongside the words on the page and a first reading.
function Letters({ turns, page }: { turns: IdeaTurn[]; page: IdeaPage }) {
  const messages = turns.filter(t => isLetter(t) && !t.hidden && !t.problem && t.answer?.reply &&
    t.receipt?.state === 'completed' && t.pages?.length === 1 && t.pages[0].path === page.path);
  const same = messages.filter(t => t.pages![0].hash === page.hash && t.pages![0].characters === page.text.length);
  return <div className="beside-letters">
    {same.length === 0 && <small>这版还没有可用的单章来信。</small>}
    {same.slice().reverse().map(t => <details key={t.id}>
      <summary>读者来信 · 同一版正文 · {t.at.slice(0,10)}</summary>
      <small>这次只读了这一章。读者没提起的地方，也可能打动了他。</small>
      <p><ReadableWords text={t.answer!.reply}/></p>
    </details>)}
    {messages.length > same.length && <small>另有 {messages.length-same.length} 封来信与这次读到的版本不符，未列入。</small>}
  </div>;
}

export function ReadBesideIdea({ pin, book, shelf, close, prepare }: {
  pin: Bookmark;
  book: IdeaBook;
  shelf: DiscussionShelf;
  close(): void;
  prepare?(chapter: IdeaPage): void;
}) {
  const [page, show] = useState<IdeaPage>();
  const [loading, load] = useState(false);
  const [error, report] = useState('');
  const hidden = book.turns.find(t => t.id === pin.turn)?.hidden;
  const available = (path: string) => manuscriptPath(path) && shelf.chapters.includes(path) && path !== shelf.unsaved;
  const current = useRef<{available: typeof available; prepare: typeof prepare} | null>(null);
  useLayoutEffect(() => {
    current.current = {available, prepare};
    return () => { current.current = null; };
  });

  async function open(path: string, check?: IdeaPage) {
    if (!path || loading) return;
    report('');
    load(true);
    show(undefined);
    try {
      if (!available(path)) throw Error('请先保存或重新选择本部正文。');
      const file = await shelf.read(path);
      // Returning to the conversation while the disk read is pending
      // must not replace another selection, even for a matching hash.
      if (!current.current) return;
      if (file.path !== path || !current.current.available(path)) throw Error('章节已变化，请重新选择。');
      const next = ideaPage(file);
      show(next);
      if (check) {
        if (next.hash !== check.hash || next.text !== check.text)
          report('正文已变化。下面是新读到的版本，请核对后再准备。');
        else current.current.prepare?.(next);
      }
    } catch (e) { report(errorMessage(e)); }
    finally { load(false); }
  }
  return <Modal title="从这句话回看正文" onClose={close}>
    <div className="beside-idea">
      <div className="beside-note" tabIndex={0}>
        <small>{marks[pin.kind]} · {pin.scope==='person' ? pin.person : ranges[pin.scope]}
          {pin.paused && ' · 暂停'}{hidden && ' · 原讨论已停用'}</small>
        <p><ReadableWords text={pin.quote}/></p>
        {pin.reason && <p>我的理由　<ReadableWords text={pin.reason}/></p>}
      </div>
      <div className="idea-row">
        <Select aria-label="选一章对照原话" value={page?.path ?? ''} collection="章节" disabled={loading}
          onChange={e => void open(e.target.value)}
          entries={[{ value:'', label:loading ? '正在读取…' : '对照哪一章？', disabled:true },
            ...shelf.chapters.filter(manuscriptPath).map(path => ({
              value:path, label:chapterLabel(path)+(path===shelf.unsaved ? ' · 请先保存' : ''),
              disabled:path===shelf.unsaved,
            }))]}/>
        {page && <button onClick={()=>void open(page.path)}>重读保存稿</button>}
      </div>
      {error && <p role="alert">{error}</p>}
      {!page && !loading && <p>读读写成的那一段。换了说法，当时在意的东西还在吗？这里只在本机对照，不会发送或改动文字。</p>}
      {page && (!available(page.path) ? <p role="alert">章节有未保存的改动或已移走，请重新选择。</p> :
        <>
          <section key={page.path+page.hash} className="idea-preview">
            <small>{chapterLabel(page.path)} · 读到的保存稿 {page.hash.slice(0,12)} · 不含章题和批注</small>
            <FindWords manuscript text={page.text}/>
            <Letters turns={book.turns} page={page}/>
          </section>
          {prepare ? <div className="idea-row">
            <button onClick={()=>void open(page.path,page)}>去讨论页准备单章试读</button>
            <small>只选中这一章，到讨论页再发送。</small>
          </div> : <small>讨论页已有选读，已为你保留。对照不会替换它。</small>}
        </>)}
    </div>
  </Modal>;
}
