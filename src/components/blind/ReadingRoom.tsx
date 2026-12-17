import { useRef, useState, type ReactNode } from 'react';
import {
  continueReading,
  facing,
  newReader,
  readerStore,
  reveal,
  submitVote,
  type Mark,
  type Paper,
  type Preference,
  type ReaderSession,
  type ReadingBook,
  type Spread,
} from '../../shared/blind-book';
import { choices, type ReadingChoice } from '../../shared/reading-votes';
import { choiceLabels, lenses } from '../../shared/study-reading';
import './reading-room.css';

function download(session: ReaderSession) {
  const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = '读稿选择-' + new Date().toISOString().slice(0, 10) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function extract(article: HTMLElement, side: Mark['side']): Mark | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!article.contains(range.startContainer) || !article.contains(range.endContainer)) return;
  const before = range.cloneRange();
  before.selectNodeContents(article);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  const quote = range.toString();
  return quote.trim() ? { side, start, end: start + quote.length, quote } : undefined;
}

function highlighted(text: string, marks: Mark[]) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const m of marks.sort((a, b) => a.start - b.start)) {
    if (m.end <= from) continue;
    if (m.start > from) parts.push(text.slice(from, m.start));
    parts.push(<mark key={m.start + '-' + m.end}>{text.slice(Math.max(from, m.start), m.end)}</mark>);
    from = m.end;
  }
  parts.push(text.slice(from));
  return parts;
}
function Column({
  paper,
  side,
  hidden,
  show,
  marks,
  select,
}: {
  paper: Paper;
  side: Mark['side'];
  hidden: boolean;
  show: boolean;
  marks: Mark[];
  select?(m: Mark): void;
}) {
  const check = (element: HTMLElement) => {
    const marked = extract(element, side);
    if (marked) select?.(marked);
  };
  const title = side === 'left' ? '左稿' : '右稿';
  return (
    <section className="br-column" aria-label={title} hidden={hidden}>
      <div className="br-caption">
        <b>{title}</b>
        {show ? (
          <span>
            {paper.label} · {paper.version.slice(0, 10)}
          </span>
        ) : (
          <span>正文</span>
        )}
      </div>
      {paper.prior && (
        <details>
          <summary>这份稿的前文</summary>
          <div className="br-notes">{paper.prior}</div>
        </details>
      )}
      <article tabIndex={0} onMouseUp={(e) => check(e.currentTarget)} onKeyUp={(e) => check(e.currentTarget)}>
        {highlighted(
          paper.text,
          marks.filter((m) => m.side === side)
        )}
      </article>
    </section>
  );
}

type Draft = Omit<Preference, 'choice'> & { choice?: ReadingChoice };
type View = { large: boolean; single?: Mark['side'] };

export function OpenSpread({
  spread,
  session,
  position,
  navigate,
  save,
  draft,
  remember,
  known = false,
  sequential,
  view,
}: {
  sequential?: boolean;
  view?: View;
  draft?: Draft;
  remember?(draft: Draft): void;
  known?: boolean;
  spread: Spread;
  session: ReaderSession;
  position: number;
  navigate(n: number, view: View): void;
  save(next: ReaderSession): void;
}) {
  const [left, right] = facing(spread, session.order[position].swap);
  const vote = session.votes[spread.id];
  const current = vote ?? draft;
  const [choice, setChoice] = useState<ReadingChoice | undefined>(current?.choice);
  const [reason, setReason] = useState(current?.reason ?? '');
  const [seen, setSeen] = useState(known || !!current?.seen);
  const [marks, setMarks] = useState<Mark[]>(current?.marks ?? []);
  const [selected, setSelected] = useState<Mark>();
  const [parts, setParts] = useState<Preference['dimensions']>(current?.dimensions ?? {});
  const [panel, setPanel] = useState(false);
  const [large, setLarge] = useState(!!view?.large);
  const [single, setSingle] = useState(view?.single);
  function go(index: number) {
    if (!vote) remember?.({ choice, reason, seen, marks, dimensions: parts });
    navigate(index, { large, single });
  }
  const [error, setError] = useState('');
  function persist(action: () => ReaderSession) {
    try {
      save(action());
      setError('');
      setPanel(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const remaining = session.order.findIndex((x, i) => !session.votes[x.id] && i > position);
  const next = remaining >= 0 ? remaining : session.order.findIndex((x) => !session.votes[x.id]);
  const done = Object.keys(session.votes).length;
  const select = vote ? undefined : setSelected;
  return (
    <div className={'br-layout' + (large ? ' br-large' : '')}>
      <div className="br-meta">
        <div>
          <select aria-label="阅读篇目" value={position} onChange={(e) => go(Number(e.target.value))}>
            {session.order.map((row, i) => (
              <option key={row.id} value={i}>
                第 {i + 1} 篇　{session.votes[row.id] ? '已存' : '待选'}
              </option>
            ))}
          </select>
          <h1>{spread.title}</h1>
        </div>
        <div>
          <button onClick={() => setLarge(!large)} aria-pressed={large}>
            {large ? '标准字' : '大字'}
          </button>
          <button
            aria-pressed={single === 'left'}
            onClick={() => setSingle(single === 'left' ? undefined : 'left')}
          >
            左稿
          </button>
          <button
            aria-pressed={single === 'right'}
            onClick={() => setSingle(single === 'right' ? undefined : 'right')}
          >
            右稿
          </button>
          {single && <button onClick={() => setSingle(undefined)}>并排</button>}
          <details className="br-info">
            <summary>创作要求与资料</summary>
            <div className="br-notes">
              <b>创作要求</b>
              {'\n' + spread.intent}
              {spread.notes && '\n\n' + spread.notes}
            </div>
          </details>
        </div>
      </div>
      <div className={'br-pair' + (single ? ' br-single' : '')}>
        <Column
          side="left"
          hidden={single === 'right'}
          paper={left}
          marks={marks}
          show={!!session.revealed}
          select={select}
        />
        <Column
          side="right"
          hidden={single === 'left'}
          paper={right}
          marks={marks}
          show={!!session.revealed}
          select={select}
        />
      </div>
      <div className="br-bottom">
        {error && <p role="alert">{error}</p>}
        {selected && !vote && (
          <div className="br-selection">
            <span>
              {selected.side === 'left' ? '左' : '右'}稿　{selected.quote.slice(0, 42)}
            </span>
            <button
              onClick={() => {
                if (
                  !marks.some(
                    (m) => m.side === selected.side && m.start === selected.start && m.end === selected.end
                  )
                )
                  setMarks([...marks, selected]);
                setSelected(undefined);
                window.getSelection()?.removeAllRanges();
              }}
            >
              标出这句
            </button>
            <button onClick={() => setSelected(undefined)}>取消</button>
          </div>
        )}
        {panel && (
          <div className="br-ballot">
            <div className="br-split">
              <strong>读完两稿，你更喜欢哪一篇？</strong>
              <button onClick={() => setPanel(false)}>收起</button>
            </div>
            <div className="br-options" role="group" aria-label="阅读选择">
              {choices.map((value) => (
                <button
                  key={value}
                  disabled={!!vote}
                  aria-pressed={choice === value}
                  onClick={() => setChoice(value)}
                >
                  {choiceLabels[value]}
                </button>
              ))}
            </div>
            {marks.map((m, i) => (
              <div className="br-mark" key={i}>
                <span>
                  {m.side === 'left' ? '左' : '右'}稿　{m.quote}
                </span>
                {!vote && <button onClick={() => setMarks(marks.filter((_, k) => k !== i))}>移除</button>}
              </div>
            ))}
            <label>
              哪一句让你作了决定？<span>　可选</span>
              <textarea
                value={reason}
                disabled={!!vote}
                maxLength={5000}
                onChange={(e) => setReason(e.target.value)}
                placeholder="例如，你从哪一处开始关心这个人，或从哪一句开始想跳过？"
              />
            </label>
            <details>
              <summary>分项感受 · 可选</summary>
              <div className="br-dimensions">
                {Object.entries(lenses).map(([k, v]) => {
                  const key = k as keyof typeof lenses;
                  return (
                    <label key={key}>
                      {v}
                      <select
                        aria-label={v}
                        value={parts[key] ?? 'unknown'}
                        disabled={!!vote}
                        onChange={(e) => setParts({ ...parts, [key]: e.target.value })}
                      >
                        <option value="unknown">说不准</option>
                        <option value="left">左稿</option>
                        <option value="right">右稿</option>
                        <option value="tie">相当</option>
                      </select>
                    </label>
                  );
                })}
              </div>
            </details>
            <div className="br-split">
              <label>
                <input
                  disabled={known || !!vote}
                  type="checkbox"
                  checked={seen}
                  onChange={(e) => setSeen(e.target.checked)}
                />{' '}
                我此前读过其中一稿或知道来源
              </label>
              {!vote && (
                <button
                  className="br-primary"
                  disabled={!choice}
                  onClick={() =>
                    persist(() =>
                      submitVote(session, spread, { choice: choice!, marks, dimensions: parts, reason, seen })
                    )
                  }
                >
                  保存首次判断
                </button>
              )}
            </div>
          </div>
        )}
        <div className="br-split br-actions">
          <div>
            <b>
              {done} / {session.order.length}
            </b>{' '}
            已保存　
            {vote
              ? '已选「' + choiceLabels[vote.choice] + '」'
              : marks.length
                ? '已标记 ' + marks.length + ' 处'
                : '选中正文可以标出原句'}
          </div>
          <div>
            {done > 0 && <button onClick={() => download(session)}>导出选择</button>}
            {!panel && (
              <button className={!vote ? 'br-primary' : ''} onClick={() => setPanel(true)}>
                {vote ? '查看记录' : '记录偏好'}
              </button>
            )}
            {sequential && !vote && position + 1 < session.order.length && (
              <button onClick={() => go(position + 1)}>顺读下一章</button>
            )}
            {vote && next >= 0 && (
              <button className="br-primary" onClick={() => go(next)}>
                下一篇
              </button>
            )}
            {vote && next < 0 && !session.revealed && (
              <button className="br-primary" onClick={() => persist(() => reveal(session))}>
                揭晓来源
              </button>
            )}
            {session.revealed && position + 1 < session.order.length && (
              <button className="br-primary" onClick={() => go(position + 1)}>
                下一篇
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ReadingRoom({ book, onExit }: { book: ReadingBook; onExit?(): void }) {
  const [reader, setReader] = useState('');
  const [role, setRole] = useState<ReaderSession['source']>('reader');
  const [session, setSession] = useState<ReaderSession>();
  const [position, setPosition] = useState(0);
  const [view, setView] = useState<View>();
  // Drafts live only in this window. Only a deliberate save becomes a vote.
  const [drafts] = useState(() => new Map<string, Draft>());
  const [error, setError] = useState('');
  const store = useRef<ReturnType<typeof readerStore> | undefined>(undefined);
  const spread = session && book.spreads.find((s) => s.id === session.order[position].id);
  const enter = () => {
    try {
      const local = readerStore(window.localStorage, book, reader);
      const next = local.session ? continueReading(book, local.session) : newReader(book, reader, role);
      if (next !== local.session) local.save(next);
      store.current = local;
      setPosition(
        Math.max(
          0,
          next.order.findIndex((o) => !next.votes[o.id])
        )
      );
      setSession(next);
      setError('');
    } catch (e) {
      setError('无法保存本机判断。请核对读者代号或浏览器本机存储。' + (e as Error).message);
    }
  };
  return (
    <main className="br-room">
      <header>
        <strong>
          叙舟　<span>／　{book.title}</span>
        </strong>
        {session && (
          <span>
            {session.source === 'author' ? '作者' : session.source === 'reader' ? '读者' : '试用'} ·{' '}
            {session.reader}
            {session.revealed &&
              session.order.length < book.spreads.length &&
              ' · 此前已揭晓，只显示当时的篇目'}
          </span>
        )}
        {onExit && <button onClick={onExit}>返回试写</button>}
      </header>
      {session && spread ? (
        <OpenSpread
          key={spread.id}
          session={session}
          position={position}
          spread={spread}
          sequential={book.ordered && session.order.every((row) => row.swap === session.order[0].swap)}
          view={view}
          navigate={(i, layout) => {
            setView(layout);
            setPosition(i);
          }}
          draft={drafts.get(spread.id)}
          remember={(draft) => drafts.set(spread.id, draft)}
          save={(next) => {
            store.current!.save(next);
            drafts.delete(spread.id);
            setSession(next);
          }}
        />
      ) : (
        <div className="br-welcome">
          <section>
            <p className="br-kicker">
              双稿盲读　／　{book.spreads.length} 篇可读
              {book.spreads.length < book.expected ? ' · 计划 ' + book.expected + ' 篇' : ''}
            </p>
            <h1>你想接着读哪一篇？</h1>
            <p>
              {book.ordered && book.expected > 1
                ? '新开连载只在开书时随机分配左右。选左稿或右稿，可以沿同一条线顺读，随后回头对照。'
                : '同一个故事，两份完整稿。先顺着自己的兴趣读，再看创作要求。左右次序随机。'}
              划选文字可以留住让你停下来的句子。
            </p>
            <p>
              每篇只保存第一次选择。换篇时保留临时标记，离开前请保存判断。全部保存后才能揭晓来源。记录只在本机，换浏览器前请先导出。
            </p>
            <label>
              读者代号
              <input
                maxLength={40}
                value={reader}
                onChange={(e) => setReader(e.target.value)}
                placeholder="用同一代号可以接着读"
              />
            </label>
            <div className="br-split">
              <label>
                阅读身份　
                <select value={role} onChange={(e) => setRole(e.target.value as ReaderSession['source'])}>
                  <option value="reader">独立读者</option>
                  <option value="author">作者本人</option>
                  <option value="test">知情试用</option>
                </select>
              </label>
              <button
                className="br-primary"
                disabled={!reader.trim() || !book.spreads.length}
                onClick={enter}
              >
                开始或继续阅读
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </section>
        </div>
      )}
    </main>
  );
}
