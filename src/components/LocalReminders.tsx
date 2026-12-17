import { useState } from 'react';
import type { ProofHint } from '../shared/proofreading';

type Keyed = { id: string; hint: ProofHint };
function excerpt(text: string) {
  return text.length <= 78 ? text : text.slice(0, 76).replace(/[\ud800-\udbff]$/u, '') + '…';
}

// In-memory only, scoped to the currently open editor. An author's choice
// about one repetition must never become a rule for all future dialogue.
export function LocalReminders({
  hints,
  locate,
  preview = false,
}: {
  hints: ProofHint[];
  locate?(hint: ProofHint): void;
  preview?: boolean;
}) {
  const [ignored, hide] = useState<string[]>([]);
  if (!hints.length) return null;
  const visible: Keyed[] = [];
  for (const hint of hints) {
    const id = JSON.stringify([hint.start, hint.end, hint.reason, hint.quote]);
    if (!ignored.includes(id)) visible.push({ id, hint });
  }
  const hidden = hints.length - visible.length;
  return (
    <section className="inline-notes local-reminders">
      <b>{preview ? '核对交稿原文' : '本机提醒'}</b>
      {visible.map(({ id, hint }) => (
        <div key={id}>
          <button onClick={() => locate?.(hint)}>
            {hint.reason}
            <q>{excerpt(hint.quote)}</q>
          </button>
          <div>
            {!!hint.previous && (
              <button onClick={() => locate?.({ ...hint.previous!, reason: hint.reason })}>看前一处</button>
            )}
            {!preview && <button onClick={() => hide([...ignored.slice(-29), id])}>这处保留</button>}
          </div>
        </div>
      ))}
      {hidden > 0 && <button onClick={() => hide([])}>再看暂时收起的 {hidden} 处</button>}
    </section>
  );
}
