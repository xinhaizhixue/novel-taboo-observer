import { useRef, useState } from 'react';
import { angles, tryOneIdea, type IdeaAngle, type IdeaBook } from '../shared/ideas';
import { errorMessage } from '../lib/format';
import { Choose } from './IdeaNotes';
import { Modal } from './Modal';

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
      <p>只用这条标记及已定、明确不走的路。你可以补上必要的前情。其他讨论、单次要求、写作页和选读的章节都不带。</p>
      {error ? <p role="alert">{error}</p> :
        <div className="idea-material">{material}</div>}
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
