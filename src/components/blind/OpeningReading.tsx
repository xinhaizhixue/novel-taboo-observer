import { useEffect, useState } from 'react';
import {
  facing, newReader, readerStore, reveal, submitVote,
  type ReaderSession, type ReadingBook,
} from '../../shared/blind-book';
import type { ReadingChoice } from '../../shared/reading-votes';
import './reading-room.css';

const question = '哪一篇让你想接着看？';
const options = [['left', '1'], ['right', '2'], ['tie', '差不多'], ['neither', '都不想看']] as const;

/** A single local choice with no claimed identity. No writer, editor, or model vote. */
export function OpeningReading({ book, onExit }: { book: ReadingBook; onExit(): void }) {
  const [reading, setReading] = useState<{ session: ReaderSession; store: ReturnType<typeof readerStore> }>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const spread = book.spreads[0];
  useEffect(() => {
    try {
      const store = readerStore(window.localStorage, book, '快读');
      const session = store.session ?? newReader(book, '快读', 'test');
      if (!store.session) store.save(session);
      setReading({ session, store });
    } catch {
      setError('无法核对上次的次序。请检查本机存储后重新打开。');
    }
  }, [book]);
  const session = reading?.session;
  const pages = session && facing(spread, session.order[0].swap);
  const vote = session?.votes[spread.id];

  function save(choice?: ReadingChoice) {
    if (!reading) return;
    try {
      const next = choice
        ? submitVote(reading.session, spread, { choice, reason: '', marks: [], seen: true, dimensions: {} })
        : reveal(reading.session);
      reading.store.save(next);
      setReading({ ...reading, session: next });
      setError('');
    } catch {
      setError('这次没有保存。请回到试写重新打开，不会覆盖原来的选择。');
    }
  }

  async function copy() {
    if (!pages) return;
    try {
      await window.workbench.copyText(
        [question, '1\n' + pages[0].text, '2\n' + pages[1].text, '回 1、2、差不多，或者都不想看就好。'].join('\n\n')
      );
      setNotice('已复制问题和两个开头，未附来源。');
    } catch {
      setNotice('复制失败，可以直接选中文字。');
    }
  }

  return (
    <main className="br-room">
      <header>
        <strong>一题快读</strong>
        <button onClick={onExit}>返回试写</button>
      </header>
      <div className="br-quick">
        <section>
          {pages && <>
            <h1>{question}</h1>
            <div className="br-openings">
              {pages.map((paper, i) => (
                <article key={i} aria-label={'开头 ' + (i + 1)}>
                  <h2>{i + 1}{session?.revealed && <small>{paper.label}</small>}</h2>
                  {paper.text.split(/\r?\n/u).filter(x => x.trim()).map((p, j) => <p key={j}>{p}</p>)}
                </article>
              ))}
            </div>
            <div className="br-options">
              {options.map(([value, label]) => (
                <button key={value} disabled={!!vote} aria-pressed={vote?.choice === value}
                  onClick={() => save(value)}>{label}</button>
              ))}
            </div>
            <p>{vote ? '已记下首次选择。' : '选一次就好。'}只记在本机，不计入整章盲读。</p>
            <div className="br-options">
              <button onClick={copy}>复制问题和两段文字</button>
              {vote && !session?.revealed && <button onClick={() => save()}>看来源</button>}
              <span role="status">{notice}</span>
            </div>
          </>}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}
