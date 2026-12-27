import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { hasDraftedChapter, sameAuthorNotes, withoutAuthorNotes } from '../shared/manuscript';
import { readingContext, type RoundPiece } from '../shared/round-diff';
import type { TrialReading } from '../lib/recovery';
import { TrialReadingNote } from './TrialReadingNote';

function headings(content: string) {
  return withoutAuthorNotes(content).match(/^[\t \u3000\ufeff]*#{1,6}(?:[\t \u3000]+[^\r\n]*)?[\t \u3000]*\r?$/gm) ?? [];
}

function problemWith(original: string, assembled: string) {
  if (original === assembled) return '选中的改动没有改变当前稿。';
  if (!hasDraftedChapter(assembled)) return '拼在一起会剩下空章，请重新选择。';
  if (!sameAuthorNotes(original, assembled)) return '合并会改动文内批注，请重新选择。';
  if (JSON.stringify(headings(original)) !== JSON.stringify(headings(assembled)))
    return '合并会改变章题或小标题，请在编辑器里单独修改。';
  return '';
}

function Paragraph({ pieces, index, side }: {
  pieces: RoundPiece[];
  index: number;
  side: 'before' | 'after';
}) {
  const text = pieces[index][side];
  const { lead, tail } = readingContext(pieces, index, side);
  return (
    <section>
      <b>{side === 'before' ? (text ? '当前稿' : '此处原来没有文字') : (text ? '试改' : '试改删去此处')}</b>
      <p>{lead}{text ? <mark>{text}</mark> : <span className="round-join" aria-label="衔接处" />}{tail}</p>
    </section>
  );
}

/** State belongs to one inspected snapshot. Never materialize a new draft
 * on disk until the author has read the assembled text and chosen to save. */
export function TrialPassages({ original, candidate, reading, pieces, stale, locked, busy, back, save, startAt }: {
  startAt: number;
  original: string;
  candidate: string;
  reading: TrialReading;
  pieces: RoundPiece[];
  stale: boolean;
  locked: boolean;
  busy: boolean;
  back(): void;
  save(result: string): void;
}) {
  const [chosen, setChosen] = useState(new Set<number>());
  const [full, show] = useState(false);
  const [limit, setLimit] = useState(Math.max(24, startAt));
  const [destination, go] = useState(startAt);
  const target = useRef<HTMLElement>(null);
  const indexes = useMemo(() => pieces.flatMap((p, i) => p.changed ? [i] : []), [pieces]);
  const result = useMemo(() => pieces.map((p, i) => chosen.has(i) ? p.after : p.before).join(''), [pieces, chosen]);
  const warning = stale ? '当前稿有变化或尚未保存，请重新比较。' :
    locked ? '助手还在改这一章，交稿后再比较。' : chosen.size ? problemWith(original, result) : '';
  const blocked = busy || !!warning || !chosen.size;
  const canLocate = !busy && !stale && !locked && !full;
  useLayoutEffect(() => {
    if (!destination) return;
    if (canLocate) {
      target.current?.focus({ preventScroll: true });
      target.current?.scrollIntoView?.({ block: 'center' });
    }
    go(0);
  }, [destination, canLocate]);
  return (
    <div className="round-comparison history-comparison trial-passages">
      <div className="round-tools">
        <button autoFocus disabled={busy} onClick={() => full ? show(false) : back()}>
          {full ? '返回选段' : '返回两稿比较'}
        </button>
        <b>从试改里挑几处</b>
      </div>
      <p role="status">选了 {chosen.size} / {indexes.length} 处。没选的地方沿用当前稿。</p>
      <TrialReadingNote reading={reading} original={original} candidate={candidate} assembled={result}
        pieces={pieces} locate={canLocate ? number => {
          setLimit(current => Math.max(current, number));
          go(number);
        } : undefined} />
      {full ? (
        <textarea readOnly aria-label="合并后全文预览" value={result} />
      ) : (
        <div className="round-changes">
          {indexes.slice(0, limit).map((index, i) =>
            <article key={index} tabIndex={-1} ref={i + 1 === destination ? target : undefined}>
              <label>
                <input type="checkbox" checked={chosen.has(index)} disabled={busy || stale || locked}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(index);
                    else next.delete(index);
                    setChosen(next);
                  }} />
                {pieces[index].after ? '用试改的第 ' + (i + 1) + ' 处' : '按试改删去第 ' + (i + 1) + ' 处'}
              </label>
              <div>
                <Paragraph pieces={pieces} index={index} side="before" />
                <Paragraph pieces={pieces} index={index} side="after" />
              </div>
            </article>
          )}
          {limit < indexes.length && <button onClick={() => setLimit(limit + 24)}>显示后面的变化</button>}
        </div>
      )}
      {warning ? <p role="alert" className="warning-copy">{warning}</p> :
        <p>{full ? '请检查上下文。保存前会备份当前稿。先前的审阅只对应当时的版本。' :
          '这里比较的是这份试改和今天的正文。留意后来改过的地方，跨段移动时请同时核对两处。'}</p>}
      <div className="modal-actions">
        {full ? (
          <button key="save" className="primary" disabled={blocked}
            onClick={() => { if (!blocked) save(result); }}>备份并保存选中的 {chosen.size} 处</button>
        ) : (
          <button key="read" className="primary" disabled={blocked} onClick={() => show(true)}>预览合并后的正文</button>
        )}
      </div>
    </div>
  );
}
