import { useMemo, useState } from 'react';
import type { TrialReading } from '../lib/recovery';
import { searchableProse } from '../shared/manuscript';
import { revisionReading } from '../shared/reading-votes';
import { citedChanges, roundDiff, type RoundPiece } from '../shared/round-diff';
import { Disclosure } from './Disclosure';
import { RevisionEvidence, revisionQuotes } from './RevisionEvidence';

interface Drafts {
  original: string;
  candidate: string;
  assembled?: string;
}

function locationText(content: string) {
  return searchableProse(content).replace(/^[\t \u3000\ufeff]*#{1,6}(?:[ \t].*)?$/gm, '\0');
}

function Matches({ label, body, term }: { label: string; body: string; term: string }) {
  let count = 0;
  const lines = [];
  for (let pos = 0; term; pos += term.length) {
    pos = body.indexOf(term, pos);
    if (pos < 0) break;
    count++;
    if (count > 3) continue;
    const from = Math.max(0, pos - 52);
    const end = pos + term.length;
    const context = (a: number, b: number) => body.slice(a, b).replace(/\0+/g, '…');
    lines.push(<p key={pos}>{from > 0 && '…'}{context(from, pos)}<mark>{term}</mark>
      {context(end, end + 52)}{end + 52 < body.length && '…'}</p>);
  }
  return (
    <div>
      <b>{label} · {count ? count + ' 处' : '没找到这几个字'}</b>
      {count > 3 && '（只列前三处）'}
      {lines}
    </div>
  );
}

/** A phrase is a way to get back into both pages, never a verdict that
 * something has been fixed. Search only the texts already in the preview. */
function ReadTogether({ original, candidate, assembled, question }: Drafts & { question: string }) {
  const before = useMemo(() => locationText(original), [original]);
  const after = useMemo(() => locationText(candidate), [candidate]);
  const next = useMemo(() => assembled !== undefined ? locationText(assembled) : undefined, [assembled]);
  const hints = useMemo(() => {
    const words = new Set<string>();
    for (const m of question.matchAll(/[“「‘"]([^”」’"\r\n\0]{2,80})[”」’"]/gu)) {
      const word = m[1].trim();
      if (word.length >= 2 && (before.includes(word) || after.includes(word))) words.add(word);
      if (words.size === 4) break;
    }
    return [...words];
  }, [question, before, after]);
  const [input, setInput] = useState(hints[0] ?? '');
  const term = input.replace(/\0/g, '').trim();
  return (
    <div className="trial-lookup">
      <label>对照原文 <input value={input} maxLength={120} onChange={e => setInput(e.target.value)}
        placeholder="输入疑问里提到的几个字" /></label>
      {hints.map(text => <button type="button" key={text} aria-pressed={term === text}
        onClick={() => setInput(text)}>找“{text}”</button>)}
      {term && <div className="trial-hits">
        <Matches label="原稿" body={before} term={term} />
        <Matches label="试改" body={after} term={term} />
        {next !== undefined && <Matches label="按当前勾选" body={next} term={term} />}
      </div>}
      <p>只按原字查找。句子留下或换掉，问题都可能还在。</p>
    </div>
  );
}

export function CheckQuestion(props: Drafts & { question: string }) {
  return <Disclosure label="回两稿找这处疑问"><ReadTogether {...props} /></Disclosure>;
}

type Citations = Drafts & {
  pieces?: RoundPiece[];
  locate?: (number: number) => void;
  originalQuote: string;
  candidateQuote: string;
};

function ContextOfChange({ original, candidate, pieces, locate, originalQuote, candidateQuote }: Citations) {
  const found = useMemo(() => citedChanges(pieces ?? roundDiff(original, candidate), originalQuote, candidateQuote),
    [original, candidate, pieces, originalQuote, candidateQuote]);
  const link = (number?: number) => number === undefined ? '无法唯一定位' :
    number === 0 ? '在未改动的段落里' : '在第 ' + number + ' 处';
  return <div className="trial-citations">
    <p>共 {found.total} 处变化。原稿引文{link(found.before)}，试改引文{link(found.after)}。</p>
    {found.rows.map(({ number, before, after }) => <section key={number}>
      <b>第 {number} 处</b>
      {locate && <button type="button" onClick={() => locate(number)}>去选段核对第 {number} 处</button>}
      <div className="trial-hits">
        {[before, after].map(({ lead, text, tail }, i) => <div key={i}>
          <b>{i ? '试改' : '原稿'}</b>
          <p>{lead}{text ? <mark>{text}</mark> : <span className="round-join" aria-label="衔接处" />}{tail}</p>
        </div>)}
      </div>
    </section>)}
  </div>;
}

export function ReadCitations(props: Citations) {
  return <Disclosure label="把复核引文放回两稿"><ContextOfChange {...props} /></Disclosure>;
}

export function TrialReadingNote({ reading, pieces, locate, ...texts }: Drafts & {
  reading: TrialReading;
  pieces: RoundPiece[];
  locate?: (number: number) => void;
}) {
  if (!reading) return null;
  if (reading === 'stale')
    return <p className="warning-copy">原稿后来改动过。这里与当前稿比较，先前的读者意见只对应当时的两稿。</p>;
  const { preference, decision, concern } = revisionReading(
    reading.choice, reading.contender, reading.adopt, reading.risk);
  return (
    <div className="trial-note">
      <Disclosure label={'当时的选择 · ' + preference + ' · ' + decision}>
        <RevisionEvidence vote={reading} contender={reading.contender} concern="" />
      </Disclosure>
      {concern && <p className="warning-copy"><strong>还要核对</strong>　{concern}</p>}
      <ReadCitations {...texts} pieces={pieces} locate={locate} {...revisionQuotes(reading, reading.contender)} />
      {reading.risk && <CheckQuestion {...texts} question={reading.risk} />}
    </div>
  );
}
