import { useState } from 'react';
import { Select } from '../Select';
import { serialRun } from '../../shared/study-batches';
import type { StudyNotebook, StudyOrder } from '../../shared/writing-study';

type Props = Pick<StudyOrder, 'model' | 'method' | 'effort'> & {
  book: StudyNotebook;
  disabled: boolean;
  start(numbers: string[]): void;
};

export function SerialRun({ book, model, method, effort, disabled, start }: Props) {
  const { choices, blocked } = serialRun(book, method, model, effort);
  const [end, setEnd] = useState('');
  if (blocked) return <span role="status">请先核对 {blocked} 的存稿与模型条件。中断的章节须单独重试。</span>;
  if (!choices.length) return null;
  const first = choices[0];
  const last = choices.find(c => c.number === end) ?? choices.at(-1)!;
  const numbers = choices.filter(c => c.chapter <= last.chapter).map(c => c.number);
  return <>
    <Select aria-label="连载本批写到" value={last.number} onChange={event => setEnd(event.target.value)}>
      {choices.map(c => <option key={c.number} value={c.number}>写到第 {c.chapter} 章</option>)}
    </Select>
    <button disabled={disabled} onClick={() => start(numbers)}>
      从第 {first.chapter} 章起连写 {numbers.length} 章
    </button>
    <span role="status">{first.number} 至 {last.number} · 最多 {last.maximum} 次请求</span>
  </>;
}
