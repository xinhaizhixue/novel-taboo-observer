import { Select } from '../Select';
import { useId, useState, type ReactNode } from 'react';
import {
  choiceLabels,
  assessmentLabels,
  invalidBallot,
  judgeOutcome,
  lenses,
  pairingKeys,
  pairingLabel,
  pairings,
  sampleLabels,
  swappedReading,
  pairOf,
  passConflict,
  positionBaseline,
  readingPasses,
  readOnLabels,
  resultLabels,
  type Judgment,
  type Pairing,
  type ReadingOrder,
} from '../../shared/study-reading';
import type { StudyItem, StudyNotebook } from '../../shared/writing-study';

export function JudgeControls({
  book,
  item,
  model,
  effort,
  disabled,
  onJudge,
  onRead,
}: {
  book: StudyNotebook;
  item: StudyItem;
  model: string;
  effort: ReadingOrder['effort'];
  disabled: boolean;
  onJudge(order: ReadingOrder): void;
  onRead(key: Pairing, openingOnly?: boolean): void;
}) {
  const [pairing, setPairing] = useState<Pairing>('main');
  const canRead = (r: StudyItem) => {
    if (pairing === 'reverseFree' && !positionBaseline(r)) return false;
    const match = pairOf(r, pairing);
    return match && match[0].model === model && match[0].effort === effort && !passConflict(r, pairing);
  };
  const prior = (r: StudyItem) => r.judgments?.filter((j) => j.pairing === pairing) ?? [];
  const last = prior(item).at(-1);
  const ready = book.items.filter((r) => canRead(r) && !prior(r).length).slice(0, 24);
  const retry =
    last && last.state !== 'completed' && !last.readings.some((r) => r.response !== undefined && !r.vote);
  const currentReady = canRead(item) && (!last || retry);
  function read(items: StudyItem[], again = false) {
    onJudge({
      id: book.id,
      pairing,
      model,
      effort,
      numbers: items.map((r) => r.brief.number),
      retry: again ? true : undefined,
    });
  }
  return (
    <details className="study-panel">
      <summary>个人盲读与独立模型盲读</summary>
      <p>
        快读只比本题的两个开头。整章可以选句和留评。两种个人阅读都不调用模型。模型盲读另按上方设置通读两篇，记录选择和原句。
      </p>
      <div className="study-row">
        <Select value={pairing} aria-label="盲读稿件" onChange={(e) => setPairing(e.target.value as Pairing)}>
          {pairingKeys.map((k) => (
            <option key={k} value={k}>
              {pairingLabel(k)}
            </option>
          ))}
        </Select>
        <button disabled={!pairOf(item, pairing)} onClick={() => onRead(pairing, true)}>
          一题快读
        </button>
        <button disabled={!book.items.some((r) => pairOf(r, pairing))} onClick={() => onRead(pairing)}>
          整章盲读
        </button>
        <button disabled={disabled || !currentReady} onClick={() => read([item], retry)}>
          {retry ? '续评中断的本题' : '模型盲读本题'}
        </button>
        <button disabled={disabled || !ready.length} onClick={() => read(ready)}>
          依次盲读 {ready.length} 题
        </button>
      </div>
      <p>
        每题{readingPasses(pairing) === 2 ? '两次独立阅读，第二次交换次序' : '一次独立阅读'}
        ，同文记相当。无效票保留为失败，继续未评的项目。仅列入同条件下未评的完整稿。
        {(pairing === 'freeSwapped' || pairing === 'freeInitial') &&
          (passConflict(item, pairing)
            ? '本题已选另一种阅读次数，仍可个人盲读。'
            : '自修前后可单读或换序两读，开始模型盲读后不能改选。')}
        {pairing === 'reverseFree' && '仅检验已完成原两读的篇目。先呈现右稿，另记结果，不改原票。'}
        {disabled && '请先核对上方审阅开关。'}
      </p>
    </details>
  );
}
export function readingSummary(j: Judgment) {
  if (j.state === 'running') return '进行中';
  if (j.state === 'completed' && j.identical) return '同文相当';
  const result = judgeOutcome(j);
  // The tally groups split votes with explicit 'mixed' answers. Show what the readers actually said.
  if (result === 'mixed' && j.readings.some((r) => r.task.state === 'completed' && r.vote && r.vote.choice !== 'mixed'))
    return '换序后有分歧';
  return resultLabels[result];
}

// Keep results completely out of a personal reader's view until they choose
// to reveal them. Name the visible region and the action explicitly, including
// on desktops that don't announce aria-expanded on an ordinary button.
function Results({ label, children }: { label: string; children: ReactNode }) {
  const [show, change] = useState(false);
  const id = useId();
  return <div className="study-ballots">
    <button type="button" aria-controls={show ? id : undefined} aria-expanded={show}
      onClick={() => change(was => !was)}>{show ? '收起' : '查看'}{label}</button>
    {show && <section id={id} aria-label={label}>{children}</section>}
  </div>;
}

export function SingleReadings({ item }: { item: StudyItem }) {
  if (!item.letters?.length) return null;
  return <Results key={item.hash} label={'单章来信 · 已核对 ' + item.letters.filter(r=>r.impression).length + ' 份'}>
    <p>每次只给一份正文，不给创作要求。模型的独立读感不计入两稿胜负。</p>
    {item.letters.map(({source,hash,impression:v,task,problem})=><section key={task.id}>
      <b>{sampleLabels[source]} · {hash.slice(0,12)}</b>
      {problem ? <p className="study-bad">{problem}</p> : v ? <>
        <p>{readOnLabels[v.readOn]} · {assessmentLabels[v.follow]} · {assessmentLabels[v.fatigue]}</p>
        <p>{v.letter}</p>
        <p>章内原句　{v.quote}</p>
      </> : <p>试读中</p>}
      <small>{task.id} · {task.usage ?
        '输入 ' + task.usage.inputTokens + '，输出 ' + task.usage.outputTokens : '暂无用量'}</small>
    </section>)}
  </Results>;
}

export function ModelReadings({ item }: { item: StudyItem }) {
  if (!item.judgments?.length) return null;
  const completed = item.judgments.filter((r) => r.state === 'completed').length;
  const invalid = item.judgments.filter(invalidBallot).length;
  return (
    <Results
      key={item.hash}
      label={`模型阅读记录 · ${completed} 项已完成${invalid ? ' · ' + invalid + ' 项无效' : ''}`}
    >
      {item.judgments.map((j) => (
        <Results
          key={j.id}
          label={`${pairingLabel(j.pairing)} · ${readingSummary(j)}`}
        >
          <JudgmentDetails judgment={j} />
        </Results>
      ))}
    </Results>
  );
}

export function JudgmentDetails({ judgment: j }: { judgment: Judgment }) {
  const position = swappedReading(j)?.choice;
  return <>
    <p>按上方顺序核对两份存稿　{j.sourceHashes.map(h => h.slice(0, 12)).join(' / ')}</p>
    {(position === 'left' || position === 'right') &&
      <p>两次都选{position === 'left' ? '左' : '右'}边，选中的稿件不同。可对照下面的引句和理由。</p>}
    {j.identical && <p>两稿正文相同，没有另请模型阅读。</p>}
    {j.problem && <p className="study-bad">{j.problem}</p>}
    {j.readings.map((r, i) => (
      <section key={r.task.id}>
        <b>
          第 {i + 1} 读 · 后者在{r.side === 'left' ? '左' : '右'} ·{' '}
          {r.vote ? choiceLabels[r.vote.choice] : '未核实判断'}
        </b>
        <p>{(r.side === 'left' ? [...pairings[j.pairing]].reverse() : pairings[j.pairing])
          .map((key, n) => (n ? '右稿为' : '左稿为') + sampleLabels[key]).join('　·　')}</p>
        {!r.vote && r.response && (
          <details>
            <summary>查看未计票的回复</summary>
            <p>{r.response}</p>
          </details>
        )}
        {r.vote && (
          <>
            {r.vote.readOn && (
              <p>左稿　{readOnLabels[r.vote.readOn.left]}　·　右稿　{readOnLabels[r.vote.readOn.right]}</p>
            )}
            {r.vote.assessment && (
              <div>
                <small>模型估计追更、疲劳和返工，未征询作者意见</small>
                {(['left', 'right'] as const).map((side) => {
                  const v = r.vote!.assessment![side];
                  return <p key={side}>{side === 'left' ? '左稿' : '右稿'}　{assessmentLabels[v.follow]} · {assessmentLabels[v.fatigue]} · {assessmentLabels[v.edit]}</p>;
                })}
              </div>
            )}
            <p>
              左稿　{r.vote.leftQuote}
              <br />
              右稿　{r.vote.rightQuote}
            </p>
            <p>{r.vote.reason}</p>
            <details>
              <summary>展开各项判断</summary>
              {Object.entries(lenses).map(([key, name]) => {
                const value = r.vote!.dimensions[key as keyof typeof lenses];
                return (
                  <p key={key}>
                    {name} · {value === 'unknown' ? '不适用或不确定' : choiceLabels[value]}
                  </p>
                );
              })}
            </details>
          </>
        )}
        <small>
          {r.task.id} ·{' '}
          {r.task.usage
            ? '输入 ' + r.task.usage.inputTokens + '，输出 ' + r.task.usage.outputTokens
            : '无新增用量或回执缺失'}
        </small>
      </section>
    ))}
  </>;
}
