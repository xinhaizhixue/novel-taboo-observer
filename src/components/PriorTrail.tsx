import { useEffect, useState, type ReactNode } from 'react';
import { useFileNames } from '../lib/file-names';
import { errorMessage } from '../lib/format';
import { visibleQuote } from '../shared/manuscript';
import { anchor, cueWord, currentTrail, type Cue } from '../shared/prior-trail';
import type { EarlierText, Mention } from '../shared/prior-text';
import type { Passage, ViewScope } from '../shared/types';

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
  const [failure, fail] = useState('');
  const [warning, warn] = useState('');
  const [page, show] = useState<EarlierText>();
  const last = pages.at(-1);
  const here = passage.filePath;
  useEffect(() => {
    let live = true;
    show(undefined);
    fail('');
    async function load(): Promise<EarlierText> {
      const trail = { from: anchor(origin), cue, ...(last && { after: anchor(last) }) };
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
      if (prior.more) return prior;
      return { hits: prior.hits.concat(local.hits), more: local.more, skipped: prior.skipped };
    }
    void load().then(answer => {
      if (live) show(answer);
    }, error => {
      if (live) fail(errorMessage(error));
    });
    return () => { live = false; };
  }, [projectRoot, projectId, workId, localCopyId, passage, here, origin, term, text, cue, last]);
  const choose = (option: Cue) => {
    warn('');
    turn([]);
    setCue(option);
  };
  const next = page?.more && page.hits.at(-1);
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
      <button type="button" aria-pressed={cue.kind === 'change'} onClick={() => choose({kind:'change'})}>天色与过夜</button>
      <button type="button" aria-pressed={cue.kind === 'time'} onClick={() => choose({kind:'time'})}>更多时间词</button>
      <button type="button" aria-pressed={cue.kind === 'promise'} onClick={() => choose({kind:'promise'})}>约定与改口</button>
      <input name="word" aria-label="在两处之间找" placeholder="也可找人、物或原话" maxLength={40}
        defaultValue={origin.quote} onFocus={e=>e.currentTarget.select()}/>
      <button aria-pressed={cue.kind === 'word'}>找这个词</button>
    </form>
    {warning && <p role="alert">{warning}</p>}
    {failure ? <p role="alert">{failure}</p> : !page ? <p role="status">正在读中间的章节…</p> : <>
      <p role="status" tabIndex={-1} ref={element => {
        if (element && last && document.activeElement === document.body) element.focus();
      }}>
        {cue.kind === 'word' ? '「' + cue.word + '」' : cue.kind === 'promise' ? '约定与改口' : cue.kind === 'change' ? '天色与过夜' : '更多时间词'}
        {page.hits.length ? ' · 按原文顺序 · 第 ' + (pages.length + 1) + ' 组' : ' · 没找到相关词句，可以换个说法再试。'}
        {!!page.skipped && ' 有 ' + page.skipped + ' 章无法读取，已跳过。'}
      </p>
      {last && <button onClick={() => turn(pages.slice(0, -1))}>上一组引句</button>}
      {page.hits.map(hit => <div key={hit.path + '-' + hit.start}>
        <PriorHit hit={hit} here={here} onGo={onGo} />{keep?.(hit)}
      </div>)}
      {next && <button onClick={() => turn(pages.concat(next))}>再往后看</button>}
    </>}
  </div>;
}
