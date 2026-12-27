import { useState } from 'react';
import {
  invalidBallot, pairOf, pairingKeys, pairingLabel, pairings, sampleLabels, swappedReading,
  type Judgment, type Pairing,
} from '../../shared/study-reading';
import { methodLabels, type StudyItem, type StudyNotebook } from '../../shared/writing-study';
import { JudgmentDetails, readingSummary } from './ModelReadings';

function Receipt({ judgment, index }: { judgment: Judgment; index: number }) {
  const [open, show] = useState(false);
  return <details onToggle={event => show(event.currentTarget.open)}>
    <summary>{index === 0 ? '第一次对读' : '补读 ' + index} · {readingSummary(judgment)} · {judgment.model} · {judgment.effort === 'high' ? '深入' : '适中'}</summary>
    {open && <JudgmentDetails judgment={judgment} />}
  </details>;
}

function firstReading(item: StudyItem, key: Pairing) {
  const records = item.judgments?.filter(j => j.pairing === key) ?? [];
  const first = records[0];
  const sources = first && pairOf(item, key);
  const current = sources?.every((source, i) =>
    source.hash === first.sourceHashes[i] && source.model === first.model && source.effort === first.effort);
  // The record is about reading. A writer may have failed before producing the
  // copy that reached the reader. Preserve that history beside the verdict.
  const retried = sources?.flatMap(({attempt}) => attempt && item.attempts.some(a =>
    a.method === attempt.method && a.briefHash === item.hash && a.id !== attempt.id &&
    a.state !== 'completed' && a.state !== 'running'
  ) ? [methodLabels[attempt.method]] : []);
  return { item, records, first, current, retried: [...new Set(retried)] };
}

function group(book: StudyNotebook, key: Pairing) {
  const rows = book.items.map(item => firstReading(item, key));
  const counts = new Map<string,number>();
  for (const row of rows) {
    const status = !row.first ? '无记录' : invalidBallot(row.first) ? '无效票' :
      row.first.state === 'completed' && !row.current ? '原稿待核' : readingSummary(row.first);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return { key, rows, tally: [...counts].map(([status,n]) => status + ' ' + n).join(' · ') };
}

function PositionSummary({ rows, pairing }: { rows: ReturnType<typeof firstReading>[]; pairing: Pairing }) {
  const pairs = rows.flatMap(({ first, current }) => {
    const record = current && first && swappedReading(first);
    return record ? [record] : [];
  });
  if (!pairs.length) return null;
  const count = (choice: 'left' | 'right' | 'same' | 'other') => pairs.filter(r => r.choice === choice).length;
  function both(i: number, name: 'page' | 'follow' | 'keep') {
    const available = pairs.map(row => row.samples[i][name]).filter(v => v !== undefined);
    return available.length ? available.filter(Boolean).length + '/' + available.length : '未询问';
  }
  return <section className="study-order" aria-label="换序与追读">
    <h2>左右换过以后 · {pairs.length} 对</h2>
    <p>仍选同一稿 {count('same')} · 都选左边 {count('left')} · 都选右边 {count('right')} · 其他 {count('other')}</p>
    <small>只看已核对存稿、换序读完的首次对读。选同一边时选中的是不同稿。其他含相当、各有所长或均不接受。</small>
    {pairings[pairing].map((name, i) => <p key={name}>
      {sampleLabels[name]}　想再读一页 {both(i, 'page')} · 愿长期追更 {both(i, 'follow')} · 可直接用 {both(i, 'keep')}
    </p>)}
    <small>每项列出两次都肯定的篇数 / 两次都回答过的篇数。采用意愿为模型估计。</small>
  </section>;
}

/** Only mounted after an explicit reveal. No model requests and no write access. */
export function ReadingLedger({ book, close }: { book: StudyNotebook; close(): void }) {
  const groups = pairingKeys.filter(k => book.items.some(item => item.judgments?.some(j => j.pairing === k)))
    .map(k => group(book, k));
  const [chosen, select] = useState(groups[0]?.key);
  const current = groups.find(row => row.key === chosen);
  return <main className="study">
    <div className="study-top">
      <strong>对读记录</strong>
      <span>模型判断 · {book.title}</span>
      <button autoFocus onClick={close}>收起并返回试写</button>
    </div>
    <section className="study-body">
      <aside>
        <h2>每题第一次对读</h2>
        <nav aria-label="对读组合">
          {groups.map(row => <button key={row.key} aria-current={row === current}
            onClick={() => select(row.key)}>
            <span>{pairingLabel(row.key)}<br/><small>{row.tally}</small></span>
          </button>)}
        </nav>
      </aside>
      {current && <section key={chosen} className="study-scroll" aria-label="逐题核对">
        <h1>{pairingLabel(chosen)}</h1>
        <p>{current.tally}</p>
        <p>按全组 {book.items.length} 篇列出。无记录包括未安排的题目。这里只数首次对读，补读另列。
          若写作曾中断，读者看到的是后来交付的稿件。连载各章属于同一本书。以上均为模型意见。</p>
        <PositionSummary rows={current.rows} pairing={chosen} />
        {current.rows.map(({item, records, first, current: matches, retried}) => (
          <section key={item.brief.number} className="study-attempt">
            <h2>{item.brief.number}　{item.brief.title} · {first ? readingSummary(first) : '无记录'}</h2>
            {!!retried.length && <p className="study-bad">{retried.join('、')}有过中断或失败，请核对写作经过。</p>}
            {first && <p>{first.sourceHashes.map(h=>h.slice(0,12)).join(' / ')} · {
              matches ? '与两份存稿一致' : '尚未核对上当前两份稿件'
            }{invalidBallot(first) && ' · 首次返回无效票'}</p>}
            {records.map((j,i) => <Receipt key={j.id} judgment={j} index={i} />)}
          </section>
        ))}
      </section>}
    </section>
  </main>;
}
