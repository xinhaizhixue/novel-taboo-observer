/** Compile query terms once per request. No manuscript content or postings survive a project switch. */
interface Term {
  text: string;
  value: number;
  order: number;
  quoted: boolean;
}
export interface MaterialMatch {
  score: number;
  focus?: Term;
  mentions: Term[];
}
export function quotedTerms(direction: string) {
  const words = new Set<string>();
  for (const match of direction.matchAll(/[“「『《"]([^”」』》"\n]{2,32})[”」』》"]/gu)) {
    const word = match[1].trim().toLowerCase();
    if ([...word].length >= 2 && /[\p{L}\p{N}]/u.test(word)) words.add(word);
    if (words.size >= 8) break;
  }
  return Array.from(words);
}
export function materialMatcher(query: Set<string>, direction: string, names = quotedTerms(direction)) {
  const terms = new Map<string, Term>();
  const add = (text: string, order = Infinity, quoted = false) => {
    const previous = terms.get(text);
    if (text.length < 2 || (previous && previous.order <= order)) return;
    terms.set(text, { text, value: query.has(text) ? (text.length > 2 ? 3 : 1) : 0, order, quoted });
  };
  for (const term of query) add(term);
  let n = 0;
  // Exact quoted names get priority. An unquoted name embedded in a Chinese sentence can still match.
  for (const word of names) add(word, n++, true);
  for (const [phrase] of direction.matchAll(/\p{Script=Han}{4,}/gu)) {
    const chars = Array.from(phrase.slice(0, 350));
    for (let i = 0; i + 4 <= chars.length && n < 168; i++) add(chars.slice(i, i + 4).join(''), n++);
    if (n >= 168) break;
  }
  const data = [...terms.values()];
  const buckets = new Map<number, number[]>();
  const prefix = (text: string, i: number) => text.charCodeAt(i) * 65536 + text.charCodeAt(i + 1);
  for (let i = 0; i < data.length; i++) {
    const key = prefix(data[i].text, 0);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(i);
    else buckets.set(key, [i]);
  }
  return function match(content: string): MaterialMatch {
    const text = content.toLowerCase();
    let score = 0;
    const mentions: Term[] = [];
    let focus: Term | undefined;
    const hit = (term: Term) => {
      score += term.value;
      if (Number.isFinite(term.order)) {
        if (term.order < (focus?.order ?? Infinity)) focus = term;
        if (term.quoted || mentions.length < 24) mentions.push(term);
      }
    };
    const short = text.length < 80;
    if (data.length <= 40 || (data.length <= 80 && short)) {
      for (const term of data) if (text.includes(term.text)) hit(term);
    } else {
      const seen = new Set<number>();
      for (let i = 0; i + 1 < text.length; i++) {
        const ids = buckets.get(prefix(text, i));
        if (!ids) continue;
        for (const id of ids) {
          if (seen.has(id)) continue;
          const term = data[id];
          if (term.text.length > 2 && !text.startsWith(term.text, i)) continue;
          seen.add(id);
          if (!short) hit(term);
        }
      }
      // Preserve the short-text dictionary order before applying the cap.
      // The long-text path has always used order of occurrence.
      if (short && seen.size) for (const id of [...seen].sort((a, b) => a - b)) hit(data[id]);
    }
    return { score, focus, mentions };
  };
}

export interface Hit {
  source: string;
  focus: Term;
  order: number;
}
/** Promote at most one past occurrence per phrase. Ignore common unquoted fragments. */
export function focusedChapters(hits: Hit[], count: number, first: boolean) {
  const groups = new Map<string, Hit[]>();
  for (const hit of hits) {
    const key = hit.focus.text;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(hit);
  }
  return [...groups.values()]
    .filter((group) => group[0].focus.quoted || group.length <= Math.max(2, Math.floor(Math.sqrt(count))))
    .sort(
      (a, b) =>
        Number(b[0].focus.quoted) - Number(a[0].focus.quoted) ||
        a.length - b.length ||
        a[0].focus.order - b[0].focus.order
    )
    .slice(0, 2)
    .map((group) =>
      group.reduce((chosen, hit) =>
        (first ? hit.order < chosen.order : hit.order > chosen.order) ? hit : chosen
      )
    );
}
