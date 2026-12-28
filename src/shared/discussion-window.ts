/** These are the visible words of one book, after exclusions. No lookup may
 * reintroduce a hidden turn, paused quote or an earlier version of a book. */
interface Exchange { author: string; note: string }
const skipped = '〔这轮搭档回复省略〕';
const gap = '〔中间另有讨论，未附上〕';

function echoes(rows: Exchange[], question: string) {
  const words = new Set<string>();
  for (const match of question.matchAll(/[“「『"]([^”」』"\n]{2,36})[”」』"]/gu)) words.add(match[1]);
  for (const match of question.matchAll(/[\p{Script=Han}\p{L}\d]{3,}/gu)) {
    const letters = [...match[0]];
    for (let i = 0; i + 3 <= letters.length && words.size < 48; i++) words.add(letters.slice(i,i+3).join(''));
    if (words.size >= 48) break;
  }
  const ranks = rows.map(() => 0);
  for (const phrase of [...words].slice(0,48)) {
    const found = rows.flatMap(({ author, note }, i) => author.includes(phrase) || note.includes(phrase) ? [i] : []);
    if (!found.length || found.length > Math.max(2, rows.length / 5)) continue;
    for (const i of found) ranks[i] += 1 / found.length;
  }
  return ranks.map((score,i) => ({i,score})).filter(r => r.score)
    .sort((a,b) => b.score - a.score || b.i - a.i).slice(0,2).map(row => row.i);
}

/** A short history remains verbatim. During longer discussions preserve the
 * author's complete remarks, including a later "no", before filling in older
 * suggestions. A match affects space, never the chronological order or status. */
export function discussionWindow(rows: Exchange[], budget: number, question: string) {
  const join = ({author, note}: Exchange) => note ? author + '\n' + note : author;
  const full = rows.map(join);
  if (full.reduce((n, s) => n + s.length + 2, -2) <= budget)
    return { history: full.join('\n\n'), omitted: 0, shortened: 0, parts: full.map((text,index)=>({index,text})) };

  const reverse = rows.map((_, i) => i).reverse();
  const last = rows.length - 1;
  const related = echoes(rows, question);
  const priority = [...new Set([last, 0, ...related.flatMap(i => [i, i+1, i-1])])];
  const kept = new Map<number, string>();
  let room = budget;
  const compact = rows.map(({ author, note },i) => note.length > skipped.length ? author + '\n' + skipped : full[i]);
  const canKeepAll = compact.reduce((n,s) => n + s.length + 2, -2) <= budget;
  function keepAuthor(i: number) {
    if (!compact[i] || kept.has(i)) return;
    // A new block can create at most one gap. Contiguous neighbours don't
    // need an allowance. Joining two blocks gives that space back.
    const adjacent = Number(kept.has(i-1)) + Number(kept.has(i+1));
    const gaps = !kept.size || canKeepAll ? 0 : (1-adjacent)*(gap.length+1);
    const cost = compact[i].length + (kept.size ? 2 : 0) + gaps;
    if (cost > room) return;
    kept.set(i, compact[i]);
    room -= cost;
  }
  function keepReply(i: number) {
    const current = kept.get(i);
    if (!current || !rows[i].note) return;
    const cost = full[i].length - current.length;
    if (cost > room) return;
    kept.set(i, full[i]);
    room -= cost;
  }
  priority.forEach(keepAuthor);
  if (!canKeepAll) {
    // With no way to carry every author turn, keep the live exchange and the
    // question's antecedent ahead of a stack of disconnected short remarks.
    [last, ...related, ...related.map(i => i-1)].forEach(keepReply);
  }
  reverse.forEach(keepAuthor);
  [last, ...related, ...related.map(i => i-1), 0, ...reverse].forEach(keepReply);

  const included = [...kept.keys()].sort((a,b) => a-b);
  let shortened = 0;
  const parts = included.map((index, i) => {
    const text = kept.get(index)!;
    if (text !== full[index]) shortened++;
    const missing = i && index > included[i-1] + 1;
    return {index, text:(missing ? gap + '\n' : '') + text};
  });
  return { history:parts.map(p=>p.text).join('\n\n'), omitted: rows.length - included.length, shortened, parts };
}
