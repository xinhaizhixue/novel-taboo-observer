import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFileNames } from '../lib/file-names';
import { errorMessage } from '../lib/format';
import { visibleQuote } from '../shared/manuscript';
import { anchor, cueWord, currentTrail, joinTrail, type Cue } from '../shared/prior-trail';
import type { EarlierText, Mention } from '../shared/prior-text';
import type { Passage, ViewScope } from '../shared/types';

const filters = [
  { kind: 'change', label: '天色与过夜' },
  { kind: 'calendar', label: '星期与日期' },
  { kind: 'time', label: '更多时间词' },
  { kind: 'promise', label: '约定与改口' },
] as const;

export function PriorHit({ hit, here, onGo }: { hit: Mention; here: string; onGo(hit: Mention): void }) {
  const { chapterLabel } = useFileNames();
  return <button className="prior-hit" onClick={() => onGo(hit)}>
    <b>{hit.path === here ? '本章前文' : chapterLabel(hit.path)}</b>
    <span>{hit.before}<mark>{hit.quote}</mark>{hit.after}</span>
  </button>;
}

interface Props {
  scope: ViewScope;
  text: string;
  passage: Passage;
  term: string;
  origin: Mention;
  back(refresh: boolean): void;
  onGo(hit: Mention): void;
  keep?(hit: Mention): ReactNode;
}

export function PriorTrail({ scope, text, passage, term, origin, back, onGo, keep }: Props) {
  const { projectRoot, projectId, workId, localCopyId } = scope;
  const [cue, setCue] = useState<Cue>({ kind: 'change' });
  const [pages, turn] = useState<Mention[]>([]);
  const [ends, setEnds] = useState<true>();
  const [failure, fail] = useState('');
  const [warning, warn] = useState('');
  const [page, show] = useState<EarlierText>();
  const progress = useRef<HTMLParagraphElement>(null);
  // Page buttons can disappear while reading a previous chapter. Keep a
  // stable place in the dialog and never steal focus when the answer arrives.
  const changePage = (target: Mention[], edges?: true) => {
    progress.current?.focus();
    show(undefined);
    turn(target);
    setEnds(edges);
  };
  const last = ends ? undefined : pages.at(-1);
  const here = passage.filePath;
  useEffect(() => {
    let live = true;
    show(undefined);
    fail('');
    async function load(): Promise<EarlierText> {
      const trail = { from: anchor(origin), cue, ...(last && { after: anchor(last) }), ...(ends && { ends }) };
      const local = currentTrail(text, passage, trail);
      if (origin.path === here) return local;
      // Only send a reference to the earlier quote. Neither the dirty buffer
      // nor the current chapter's pagination cursor leaves the editor.
      const inDraft = last?.path === here;
      const prior = await window.workbench.previousMentions({
        path: here, term,
        ...(origin.quote !== term && { alias: origin.quote }),
        trail: inDraft ? { from: trail.from, cue } : trail
      }, { projectRoot, projectId, workId, localCopyId });
      if (inDraft) return local;
      return joinTrail(prior, local, ends);
    }
    void load().then(answer => {
      if (live) show(answer);
    }, error => {
      if (live) fail(errorMessage(error));
    });
    return () => { live = false; };
  }, [projectRoot, projectId, workId, localCopyId, passage, here, origin, term, text, cue, last, ends]);
  const choose = (option: Cue) => {
    warn('');
    turn([]);
    setEnds(undefined);
    setCue(option);
  };
  const next = !ends && page?.more && page.hits.at(-1);
  const endpoint = passage.quote.length <= 40 && !/[\r\n]/.test(passage.quote) && visibleQuote(text, passage.quote, passage.start)
    ? '「' + passage.quote + '」' : '段落';
  return <div className="prior-text">
    <button onClick={() => back(!!failure)} autoFocus>{failure ? '重新查前文' : '回到前文结果'}</button>
    <h3>中间发生了什么？</h3>
    {page && <PriorHit hit={origin} here={here} onGo={onGo} />}
    {page && keep?.(origin)}
    <p>从这处引句往后，查到本章选中的{endpoint}之前。回忆、假设和日后打算也会出现，要读原文才能判断。</p>
    <form className="trail-filter" onSubmit={event => {
      event.preventDefault();
      const word = cueWord(new FormData(event.currentTarget).get('word'));
      if (!word) warn('请输入想找的词句，最多四十字。');
      else choose({ kind: 'word', word });
    }}>
      {filters.map(({ kind, label }) =>
        <button key={kind} type="button" aria-pressed={cue.kind === kind} onClick={() => choose({kind})}>{label}</button>
      )}
      <input name="word" aria-label="在两处之间找" placeholder="也可找人、物或原话" maxLength={40}
        defaultValue={origin.quote} onFocus={e=>e.currentTarget.select()}/>
      <button aria-pressed={cue.kind === 'word'}>找这个词</button>
    </form>
    {cue.kind === 'calendar' && <p>看星期几、几月几号或正月初几。人名等可能误认。单写“十号”或没找到时可以按原字找。要连同“前天”“今儿”一起看，选“更多时间词”。</p>}
    {warning && <p role="alert">{warning}</p>}
    <p ref={progress} role={failure ? 'alert' : 'status'} tabIndex={-1}>
      {failure || (!page ? '正在读中间的章节…' : <>
        {cue.kind === 'word' ? '「' + cue.word + '」' : filters.find(f => f.kind === cue.kind)?.label}
        {!page.hits.length ? ' · 没找到相关词句，可以换个说法再试。' : ends && page.more
          ? ' · 最早三处和最近三处' : ' · 按原文顺序 · 第 ' + (ends ? 1 : pages.length + 1) + ' 组'}
        {!!page.skipped && ' 有 ' + page.skipped + ' 章无法读取，已跳过。'}
      </>)}
    </p>
    {page && <>
      {ends ? <button onClick={() => changePage(pages)}>回到第 {pages.length + 1} 组</button>
        : (last || page.more || page.hits.length > 6) && <button onClick={() => changePage(pages, true)}>先看两头</button>}
      {last && <button onClick={() => changePage(pages.slice(0, -1))}>上一组引句</button>}
      <div role="group" aria-label="两处之间的引句">
      {page.hits.map((hit, index) => <div key={hit.path + '-' + hit.start}>
        {ends && page.more && index === 3 && <p>中间还有原话，已略去。往下是最近三处。</p>}
        <PriorHit hit={hit} here={here} onGo={onGo} />{keep?.(hit)}
      </div>)}
      </div>
      {next && <button onClick={() => changePage(pages.concat(next))}>再往后看</button>}
    </>}
  </div>;
}
