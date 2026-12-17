import { Disclosure } from './Disclosure';
import { excerptOfReply } from '../shared/reading-ref';
import type { AgentTaskRecord } from '../shared/types';

export function ChapterReadScope({
  only,
  locked,
  onChange,
  reply,
  include,
  problem,
  onInclude,
}: {
  only: boolean;
  locked: boolean;
  onChange(value: boolean): void;
  reply?: AgentTaskRecord;
  problem: string;
  include: boolean;
  onInclude(value: boolean): void;
}) {
  const previous = reply && excerptOfReply(reply);
  return (
    <div>
      <label className="chapter-only-choice">
        <input
          type="checkbox"
          aria-label="只读本章原文"
          checked={only}
          disabled={locked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          只读本章原文
          {only && (
            <small>
              {locked ? '不带邻章和故事资料。另起任务可换范围。' : '不带邻章、故事资料和上轮对话。可补充要求。'}
            </small>
          )}
        </span>
      </label>
      {(previous || problem) && (
        <>
          <label className="chapter-only-choice">
            <input
              type="checkbox"
              aria-label="带上轮问题和答复摘要"
              checked={include}
              onChange={(event) => onInclude(event.target.checked)}
            />
            带上轮问题和答复摘要
          </label>
          {problem && (
            <p role="status" className="material-notice">
              {problem}
            </p>
          )}
          {include && previous && (
            <Disclosure className="chapter-reply" label="查看上轮摘要">
              <p>{previous.objective}</p>
              <p>{previous.summary}</p>
            </Disclosure>
          )}
        </>
      )}
    </div>
  );
}
