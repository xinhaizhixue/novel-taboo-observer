import { useMemo, useRef, useState } from 'react';
import { angles, pinsForWriting, tryOneIdea, visibleParts, type IdeaAngle, type IdeaBook } from '../shared/ideas';
import { errorMessage } from '../lib/format';
import { Choose } from './IdeaNotes';
import { Modal } from './Modal';
import { Disclosure } from './Disclosure';
import { Select } from './Select';

function EarlierQuestion({book, question, insert}: {
  book: IdeaBook; question: string; insert(text:string):void;
}) {
  const [selected, choose] = useState('');
  // Never join the two sides of a withheld quote. The ordinary question
  // remains the only editable input and the only thing passed to send().
  const words = useMemo(()=>book.turns.flatMap((turn,i)=>{
    if (!turn.answer || turn.hidden || pinsForWriting(turn)) return [];
    return visibleParts(book,turn.id,false)(turn.author).map(s=>s.trim()).filter(Boolean).map((text,j)=>{
      const lead = Array.from(text).slice(0,24).join('');
      return { text, value:turn.id + '-' + j,
        label:'第 ' + (i+1) + ' 轮 · ' + lead + (lead===text?'':'…') };
    });
  }),[book]);
  const current = words.find(w=>w.value===selected) ?? words[0];
  if (!current) return null;
  const next = question ? question + '\n\n' + current.text : current.text;
  const full = next.length>6000;
  const used = question.includes(current.text);
  return <Disclosure label="从我说过的话里补前情">
    <Select aria-label="我说过的前情" entries={words} value={current.value}
      onChange={ev=>choose(ev.target.value)}/>
    <div className="idea-material">{current.text}</div>
    <div className="idea-row">
      <button type="button" disabled={full || used} onClick={()=>insert(next)}>添到问题里</button>
      <small>{used ? '这段已经在问题里。' : full ? '问题里放不下这段。可以只复制需要的几句。' :
        '挑一段仍然算数的，添进去后还可以改。'}</small>
    </div>
  </Disclosure>;
}

export function TryIdea({ book, pin, cancel, send }: {
  book: IdeaBook;
  pin: string;
  cancel(): void;
  send(question: string, angle: IdeaAngle): void;
}) {
  const [question, type] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const [angle, select] = useState<IdeaAngle>('doubt');
  let material = '', error = '';
  try { material = tryOneIdea(book, pin).text; }
  catch (e) { error = errorMessage(e); }
  return <Modal title="单独试试这条想法" onClose={cancel}>
    <fieldset className="idea-quote">
      <p>只用这条标记及已定、明确不走的路。最初的想法也可能没带上。单次要求、写作页和选读的章节都不带。</p>
      {error ? <p role="alert">{error}</p> :
        <div className="idea-material">{material}</div>}
      {!error && <EarlierQuestion book={book} question={question} insert={s=>{
        type(s);
        field.current?.focus();
      }}/>}
      <label>这回想试什么？
        <textarea ref={field} maxLength={6000} rows={3} placeholder="我舍不得这次重逢。她要是真的走了，还有没有别的理由回来？"
          value={question} onChange={e => type(e.target.value)} />
      </label>
      {angle === 'doubt' && !question.trim() && <button type="button" onClick={()=>{
        type('读到这儿，你会相信吗？我自己也说不准。');
        field.current?.focus();
      }}>我说不清哪里别扭，帮我开个头</button>}
      <Choose<IdeaAngle> title="单独怎么试" options={angles} value={angle} set={select}/>
      <p>单独用一次请求。问答留在讨论里，之后只带你亲自标记的字句。</p>
      <div className="idea-row">
        <button onClick={cancel}>取消</button>
        <button className="primary" disabled={!!error || !question.trim()}
          onClick={() => send(question, angle)}>只试这条</button>
      </div>
    </fieldset>
  </Modal>;
}
