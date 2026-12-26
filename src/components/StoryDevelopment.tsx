import type { StoryFact, StoryMoment, StoryTurn } from '../shared/types';
import { TURN_NAMES, nextThread } from '../shared/story-turns';
import { perspective } from '../shared/story-awareness';
import { THREADS } from '../shared/story';
import { Select } from './Select';

export interface Development {
  item: StoryFact;
  kind: StoryTurn;
  now: Omit<StoryMoment, 'thread'>;
}

export function StoryDevelopment({ value, onChange }: {
  value: Development;
  onChange(value: Development): void;
}) {
  const { item, kind, now } = value;
  const update = (patch: Partial<Development['now']>) => onChange({ ...value, now: { ...now, ...patch } });
  const tracking = ['foreshadowing', 'promise'].includes(item.category);
  const thread = nextThread(tracking ? item.thread ?? 'open' : undefined, kind);
  return (
    <section>
      <strong>此前 · {item.subject}</strong>
      <p>{item.statement}</p>
      {perspective(item) && <p className="muted">{perspective(item)}</p>}
      <div className="fact-inputs">
        <label>
          后来
          <Select value={kind} aria-label="发生的变化"
            onChange={e => onChange({ ...value, kind: e.target.value as StoryTurn })}>
            {Object.entries(TURN_NAMES).map(([key, title]) =>
              <option key={key} value={key}>{title}</option>)}
          </Select>
        </label>
        <label>
          故事时间（选填）
          <input value={now.when ?? ''} maxLength={200} onChange={e => update({ when: e.target.value })} />
        </label>
      </div>
      <label>
        从这里起，按什么情况往下写
        <textarea required maxLength={3000} rows={3} value={now.statement}
          placeholder="什么变了？对他下次碰到这件事有什么影响？"
          onChange={e => update({ statement: e.target.value })} />
      </label>
      <div className="fact-inputs">
        <label>
          这时知情
          <input maxLength={240} value={now.knownBy ?? ''} onChange={e => update({ knownBy: e.target.value })} />
        </label>
        <label>
          此时仍不知情
          <input maxLength={240} value={now.unknownTo ?? ''} onChange={e => update({ unknownTo: e.target.value })} />
        </label>
      </div>
      <p className="muted">
        {thread && '此后' + THREADS[thread] + '。'}没填的人保持未知。原来的说法和出处仍会保留，回写早章时按当时的情况。
      </p>
    </section>
  );
}
