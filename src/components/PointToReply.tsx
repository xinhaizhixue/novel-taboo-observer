import { useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { errorMessage } from '../lib/format';
import { pointedWords, pointLimit, type IdeaBook, type ReplyPoint, type SentPoint } from '../shared/ideas';
import { ReadableWords } from './IdeaPreview';

/** Scope to one reply, not the whole document. Range.toString keeps the
 * original offsets even across the spans used for long accessible text. */
export function localSelection(node: HTMLElement | null, text: string) {
  const selection = window.getSelection();
  if (!node || !selection || selection.isCollapsed || selection.rangeCount!==1) return;
  const range = selection.getRangeAt(0);
  if (!node.contains(range.commonAncestorContainer)) return;
  const raw = range.toString();
  const quote = raw.trim();
  if (!quote) return;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(node);
  prefix.setEnd(range.startContainer,range.startOffset);
  const start = prefix.toString().length + raw.indexOf(quote);
  const end = start + quote.length;
  if (text.slice(start,end)===quote) return {start,end,quote};
}

export type AnswerPointer = {
  book:IdeaBook;
  pick(point:ReplyPoint):void;
};
export function PointToReply({ node, turn, text, pointer }: {
  node: RefObject<HTMLDivElement | null>; turn:string; text:string; pointer: AnswerPointer;
}) {
  const [pasted,set] = useState<string>();
  const [error,fail] = useState('');
  function attach(start:number,end:number) {
    const point={revision:pointer.book.revision,turn,start,end};
    try {
      pointedWords(pointer.book,point);
      set(undefined);fail('');pointer.pick(point);
    } catch(e) { fail(errorMessage(e)); }
  }
  const term=pasted?.trim() ?? '';
  const first=text.indexOf(term);
  const warning=!term ? '' : first===-1 ? '请按这份回答里的原话填写。' :
    text.lastIndexOf(term)!==first ? '不止一处，请多带几个字。' : '';
  return <>
    <button type="button" className="idea-subtle" onMouseDown={e=>e.preventDefault()} onClick={()=>{
      const part=localSelection(node.current,text);
      if (part) attach(part.start,part.end);
      else { fail('');set(''); }
    }}>就这句聊</button>
    {pasted!==undefined && <div className="idea-point-paste">
      <label>选中原话后再点“就这句聊”，也可以把原话填在这里。
        <textarea rows={2} aria-label="填入这份回答里的原话" autoFocus value={pasted}
          onChange={e=>{set(e.target.value);fail('');}}/>
      </label>
      {warning && <small role="status">{warning}</small>}
      <div className="idea-row">
        <button type="button" disabled={!term || !!warning} onClick={()=>attach(first,first+term.length)}>带上这句</button>
        <button type="button" onClick={()=>{set(undefined);fail('');}}>算了</button>
        <small>最多 {pointLimit} 字符，只在这次提问时指给搭档看。</small>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export function showPoint(book:IdeaBook, point:ReplyPoint | SentPoint) {
  try { return {...pointedWords(book,point),error:''}; }
  catch(e) { return {error:errorMessage(e),position:undefined,quote:undefined}; }
}

export function PreviousPoint({ book, point }: {book:IdeaBook;point:SentPoint}) {
  // In Electron, expanding a native details sometimes leaves only its summary
  // in the macOS accessibility tree. Mount the actual words on demand.
  const [open,setOpen]=useState(false);
  const found=open ? showPoint(book,point) : undefined;
  const Caret=open ? ChevronDown : ChevronRight;
  return <div className="idea-point">
    <button type="button" className="idea-subtle" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
      <Caret size={14} aria-hidden="true"/>当时指的是第{point.round}轮回答里的一段话
    </button>
    {found && (found.quote
      ? <blockquote><ReadableWords text={found.quote}/></blockquote>
      : <small>现在不能查看这段引用。</small>)}
  </div>;
}
