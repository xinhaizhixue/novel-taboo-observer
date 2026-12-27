import { useFileNames } from '../lib/file-names';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../lib/format';
import { phraseSelection, searchableBody } from '../shared/prior-phrases';
import { visibleQuote } from '../shared/manuscript';
import { currentLimit, earlierLimit, lineOrder, locationOf, sameLine, type LineRef } from '../shared/idea-lines';
import {
  mentionsBefore,
  priorRecords,
  priorSource,
  selectedTerm,
  type EarlierText,
  type PriorFilter,
  type Mention,
} from '../shared/prior-text';
import { FACT_STATUS, threadLabel } from '../shared/story';
import type { ProjectState, Passage } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { Modal } from './Modal';
import { PriorHit, PriorTrail } from './PriorTrail';

interface Props {
  project: ProjectState;
  text: string;
  passage: Passage;
  close(): void;
  onGo(hit: Mention): void;
  compare?(locations:LineRef[]): void;
}

export function PriorText({ project, text, passage, close, onGo, compare }: Props) {
  const { chapterLabel } = useFileNames();
  const selection = useMemo(() => phraseSelection(text, passage), [text, passage]);
  const [word, chooseTerm] = useState(() => visibleQuote(text, passage.quote, passage.start)
    ? selectedTerm(passage.quote) : '');
  const [phrases, lookForPhrases] = useState(false);
  const term = phrases ? selection : word;
  const [searchId, resetFilter] = useState(0);
  const [termError, setTermError] = useState('');
  const [filter, apply] = useState<PriorFilter>({});
  const [origin, follow] = useState<Mention>();
  const [picked, collect] = useState<Mention[]>([]);
  const [cursors, turn] = useState<string[]>([]);
  const [error, warn] = useState('');
  const cursor = cursors.at(-1);
  const local = useMemo(
    () => phrases ? [] : mentionsBefore(text, passage.filePath, passage.hash, term, passage.start, 3, filter),
    [text, passage, term, filter, phrases]
  );
  const notes = useMemo(
    () => phrases ? [] : priorRecords(project, passage, term),
    [project.files, project.facts, passage, term, phrases]
  );
  const [result, show] = useState<EarlierText>();
  const [failure, fail] = useState('');
  const [serial, retry] = useState(0);
  const { projectRoot, projectId, workId, localCopyId } = viewScope(project);
  const identity = JSON.stringify([projectRoot, projectId, workId, localCopyId, passage]);
  const [opening] = useState({ identity, text });
  const moved = opening.identity !== identity || opening.text !== text;
  useEffect(() => {
    if (!term || moved) return;
    let live = true;
    show(undefined);
    fail('');
    void window.workbench
      .previousMentions(
        phrases ? { path: passage.filePath, term, phrases: true }
          : { path: passage.filePath, term, ...filter, ...(cursor && { resumeAfter: cursor }) },
        { projectRoot, projectId, workId, localCopyId }
      )
      .then((answer) => {
        if (live) show(answer);
      })
      .catch((error) => {
        if (live) fail(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [passage.filePath, projectRoot, projectId, workId, localCopyId, term, serial, filter, cursor, moved, phrases]);
  const earlier = result?.hits ?? [];
  const hits = filter.earliest
    ? earlier.concat(result && !result.more ? local : [])
    : (cursor ? [] : local).concat(earlier);
  const next = result?.more && earlier.at(-1)?.path;
  const go = (hit: Mention) => {
    close();
    onGo(hit);
  };
  const search = (next?: string) => {
    setTermError('');
    warn('');
    show(undefined);
    turn([]);
    apply({});
    resetFilter(n => n + 1);
    lookForPhrases(!next);
    if (next) chooseTerm(next);
  };
  const canRead = useMemo(()=> passage.quote.length <= currentLimit &&
    passage.end === passage.start + passage.quote.length && visibleQuote(text, passage.quote, passage.start) &&
    searchableBody(text).slice(passage.start,passage.end)===passage.quote, [text,passage]);
  const ready = compare && canRead;
  const keep = (hit:Mention) => {
    if (!ready) return null;
    const present = picked.some(p=>sameLine(p,hit));
    const overlap = picked.some(p=>p.path===hit.path && p.start<hit.end && p.end>hit.start);
    return <button type="button" className="prior-pick" aria-pressed={present}
      disabled={!present && (picked.length>=earlierLimit || overlap)}
      onClick={()=>collect(present ? picked.filter(p=>!sameLine(p,hit)) : [...picked,hit].sort(lineOrder))}>
      {present ? '从对读中移除' : '留作对读'}
    </button>;
  };
  const row = (hit: Mention) => (
    <div className="prior-row" key={hit.path + '-' + hit.start}>
      <PriorHit hit={hit} here={passage.filePath} onGo={go} />
      <button onClick={() => follow(hit)}>从这里往后看</button>
      {keep(hit)}
    </div>
  );
  if (moved) return <Modal title="查前文" onClose={close}>
    <p role="alert">当前作品或正文有变化，请回到稿件重新选中原句。</p>
  </Modal>;
  return (
    <Modal title={phrases ? '前几章里的相似说法' : term ? '前文里的「' + term + '」' : '查前文'} onClose={close}>
      {ready && <div className="prior-pack">
        {picked.length ? <>
          <details><summary>已选 {picked.length} 处前文</summary>
            {picked.map(hit=><p key={hit.path+'-'+hit.start}>
              {chapterLabel(hit.path)}「{hit.quote}」 {keep(hit)}
            </p>)}
          </details>
          <button onClick={()=>{
            const refs: LineRef[] = picked.map(locationOf);
            refs.push({path:passage.filePath,hash:passage.hash,start:passage.start,end:passage.end});
            close();
            compare(refs);
          }}>和眼前这句对读</button>
          <button onClick={()=>collect([])}>清空选取</button>
        </> : <small>可把一至五处前文和眼前选段放在一起读。先看原句，想问再发给搭档。</small>}
      </div>}
      {!origin && <form className="prior-word" onSubmit={event=>{
        event.preventDefault();
        const next = selectedTerm(String(new FormData(event.currentTarget).get('query') ?? ''));
        if (!next) { setTermError('请填入四十字内的人名、物件或短语。'); return; }
        search(next);
        const input = event.currentTarget.querySelector('input');
        if (input) input.value = next;
      }}>
        <input aria-label="在选段之前找" name="query" maxLength={40} defaultValue={word} placeholder="人名、物件或短语"/>
        <button>只查这个词</button>
        {!phrases && selection.length >= 5 &&
          <button type="button" onClick={() => search()}>用选段找相似说法</button>}
        {termError && <small role="alert">{termError}</small>}
      </form>}
      {!term ? (
        <p>{selection.length >= 5
          ? '想不起原来的用词？用刚才选中的这段话，找找前面几章有没有相同的字眼。只在本机查找。'
          : '请在上面填入人名、物件或短语。'}</p>
      ) : origin ? (
        <PriorTrail
          scope={viewScope(project)} origin={origin} text={text} passage={passage}
          term={phrases ? origin.quote : term} onGo={go}
          keep={keep}
          back={refresh => {
            follow(undefined);
            if (refresh) {
              turn([]);
              retry(n => n + 1);
            }
          }}
        />
      ) : (
        <div className="prior-text">
          {phrases ? <>
            <blockquote>{selection}</blockquote>
            <p>只查本书更早的章节。优先列出少见、连用的字眼，最多六章，每章一处。点引句回看，自己判断是不是同一件事。</p>
          </> : <>
          <p>只查本书选区之前的正文。换词不动原文。点引句可回到原文，按 Esc 继续写。</p>
          <details key={searchId}>
            <summary>还记得别的叫法、附近的人或地方？</summary>
            <form className="prior-filter" aria-label="按别称和附近的字眼筛选" onSubmit={event=>{
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const alias = String(fields.get('alias')).trim();
              const near = String(fields.get('near')).trim();
              if ((alias && !selectedTerm(alias)) || (near && !selectedTerm(near))) {
                warn('请填入人名、地名或短语，也可以留空。');
                return;
              }
              warn('');
              turn([]);
              apply({ ...(alias && {alias}), ...(near && {near}), earliest: fields.has('earliest') });
            }}>
              <label>也查这个称呼<input name="alias" defaultValue={filter.alias} maxLength={40}/></label>
              <label>前后还出现过<input name="near" defaultValue={filter.near} maxLength={40}/></label>
              <label className="check-line"><input type="checkbox" name="earliest" key={String(!!filter.earliest)}
                defaultChecked={filter.earliest}/>从最早一处看起</label>
              <button type="submit">重新查前文</button>
              <small>只看引句前后各 64 个字符。两处叫法是否指同一个人或物，还要对照原文。</small>
              {error && <span role="alert">{error}</span>}
            </form>
          </details>
          <p className="prior-order">
            <span role="status">
              {filter.earliest ? '从早到晚' : '从近往前'}
              {filter.alias && ' · 也查「' + filter.alias + '」'}
              {filter.near && ' · 附近有「' + filter.near + '」'}
              {!!cursors.length && ' · 第 ' + (cursors.length + 1) + ' 组'}
            </span>
            <button type="button" onClick={() => {
              show(undefined);
              turn([]);
              apply({ ...filter, earliest: !filter.earliest });
            }}>{filter.earliest ? '先看最近一处' : '先看最早一处'}</button>
          </p>
          {cursor && <button onClick={()=>turn(cursors.slice(0,-1))}>上一组</button>}
          </>}
          {notes.length > 0 && !filter.near && !filter.alias && !cursor && (
            <details>
              <summary>有前文依据的故事记录 · {notes.length} 条</summary>
              <small>这些记录引用了前文。人物是否知情还要看场景。</small>
              {notes.map(({ fact, source }) => {
                const target = priorSource(source);
                const text = chapterLabel(source.filePath) + '「' + source.quote + '」';
                return (
                  <section key={fact.id}>
                    <b>
                      {FACT_STATUS[fact.status]} · {fact.subject}
                      {fact.thread && ' · ' + threadLabel(fact)}
                    </b>
                    <p>{fact.statement}</p>
                    {target ? (
                      <button
                        className="prior-hit"
                        onClick={() => {
                          close();
                          onGo(target);
                        }}
                      >
                        {text}
                      </button>
                    ) : (
                      <small>{text}（没有准确位置）</small>
                    )}
                  </section>
                );
              })}
            </details>
          )}
          <div role="group" aria-label="选段之前的引句" aria-busy={!result && !failure}>
          {hits.map((hit) => {
            const other = result?.others?.find(group => group.path === hit.path);
            if (!other) return row(hit);
            return <div key={hit.path + '-' + hit.hash + '-' + hit.start}>
              {row(hit)}
              <details className="prior-others">
                <summary>{other.more ? '同章还有多处，先看另外 ' : '同章还有 '}{other.hits.length} 处</summary>
                {other.hits.map(row)}
                {other.more && <small>这里只列出这一章的{filter.earliest ? '前' : '后'}六处。点引句可回到原章。</small>}
              </details>
            </div>;
          })}
          </div>
          {failure ? (
            <div role="alert">
              {failure} <button onClick={() => retry((n) => n + 1)}>重新查找</button>
            </div>
          ) : !result ? (
            <p role="status">正在查前几章…</p>
          ) : (
            <>
              {!hits.length && <p role="status">{cursor ? '余下的前文里' : '可读的前文里'}没有合适的引句。可以试试简称或更短的词。</p>}
              {!phrases && hits.length > 0 && (
                <small>
                  本章最多列三处。前面每章先列{filter.earliest ? '第一处' : '最后一处'}，有其他引句时可展开。
                </small>
              )}
              {!!result.skipped && <p role="status">有 {result.skipped} 章无法读取，已跳过。</p>}
              {next && <div><button onClick={()=>turn([...cursors,next])}>
                {filter.earliest ? '继续往后查' : '继续往前查'}
              </button></div>}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
