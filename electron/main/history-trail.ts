import { readingText } from '../../src/shared/manuscript.js';
import { recallHistory, surrounding, type HistoryPage, type PassageHit } from './history-search.js';

export type HistoryPlan = { terms: string[]; chapters: number[]; order: 'first'|'last'|'both' };
const fold = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase());
type Spot = { page: HistoryPage; at: number; length: number; term: number; score: number; links: number[]; phrase?: string };
const inOrder = (a: Spot,b: Spot) => a.page.order - b.page.order || a.at - b.at;

// A few visible lines can give the reader search terms that the current scene
// doesn't name. They are covered by the same grant and logged separately.
export function browsingSamples(pages: HistoryPage[], task: string, scene: string) {
  const latest = pages.at(-1);
  const matches = recallHistory(pages, { task, scene, leadSource: latest?.source, characters: 1200, limit: 4 });
  const size = (rows: PassageHit[]) => rows.reduce((n,h) => n + h.content.length, 0);
  const positions = [0, Math.floor(pages.length / 2), Math.floor(pages.length * .75), pages.length - 1];
  for (const i of positions) {
    const page = pages[i];
    if (!page || matches.some(m => m.source === page.source)) continue;
    const left = 1500 - size(matches);
    if (left < 150) break;
    const text = readingText(page.content);
    const offset = text.search(/[^\s#]/u);
    if (offset >= 0) matches.push(surrounding(page,offset,text.codePointAt(offset)! > 65535 ? 2 : 1,Math.min(left,300)));
  }
  return matches.sort((a,b) => a.order - b.order);
}

function positions(pages: HistoryPage[], words: string[]) {
  const spots: Spot[] = [];
  const freq = words.map(() => 0);
  const repeated = new Map<string,number>();
  // Avoid an unbounded cross product when a name repeats on every line.
  for (const page of pages) {
    const plain = fold(readingText(page.content));
    const inPage = words.map(word => plain.includes(word));
    const local: Spot[] = [];
    for (const [term, word] of words.entries()) {
      if (!inPage[term]) continue;
      freq[term]++;
      let last = -1;
      for (let at = plain.indexOf(word); at >= 0; at = plain.indexOf(word, at + 72)) {
        local.push({ page, term, at, length: word.length, score: 0, links: [] });
        last = at;
      }
      const end = plain.lastIndexOf(word);
      if (end > last) local.push({ page, term, at: end, length: word.length, score: 0, links: [] });
    }
    for (const hit of local) {
      const phrase = plain.slice(Math.max(0,hit.at - 10),hit.at + hit.length + 10).replace(/\s+/gu,' ');
      hit.phrase = phrase;
      repeated.set(phrase,(repeated.get(phrase) ?? 0) + 1);
      const around = plain.slice(Math.max(0, hit.at - 210), hit.at + hit.length + 210);
      hit.links = words.flatMap((w,i) => inPage[i] && around.includes(w) ? [i] : []);
      // A turn of events is only a tie-breaker, never evidence by itself.
      const transition = /后来|原先|原来|如今|到底|仍旧|没再|不再|改口|答应|反悔|说好|约好|作废|还清|才知道|换成|不算|头一回|却/u.test(around);
      hit.score = transition ? 0.55 : 0;
      spots.push(hit);
    }
  }
  for (const hit of spots) {
    hit.score += hit.links.reduce((sum,i) => sum + 1 + 1 / Math.sqrt(freq[i]), 0);
    if (freq[hit.term] >= 6 && repeated.get(hit.phrase!) === 1)
      hit.score += 0.25;
  }
  return { spots: spots.sort(inOrder), freq };
}

function edge(page: HistoryPage, first: boolean): Spot | undefined {
  const text = readingText(page.content);
  let at = first ? text.search(/\S/u) : text.trimEnd().length - 1;
  if (at < 0) return;
  if (/[\uDC00-\uDFFF]/u.test(text[at])) at--;
  return {page,at,length:text.codePointAt(at)!>65535?2:1,score:0,links:[],term:-1};
}

// A long reference may name the same object differently. Look for a rarer
// repeated phrase with the same head noun near another clue. A single shared
// character is never enough. Limit the scan and discard repeated boilerplate.
function echoes(pages: HistoryPage[], terms: string[], hits: Spot[], frequencies?: number[]) {
  const ends = new Set(terms.filter(t => /^[\p{Script=Han}]{3,}$/u.test(t)).map(t => t.at(-1)!));
  if (!ends.size || pages.length < 2) return [];
  const anchors = new Set(hits.map(h => h.page));
  if (!anchors.size || terms.length < 2) return [];
  const phrases = new Map<string, Spot[]>();
  for (const page of pages) {
    const text = readingText(page.content);
    for (let i = 3; i < text.length; i++) {
      if (!ends.has(text[i])) continue;
      for (const n of [6,5,4]) {
        if (i + 1 < n) continue;
        const at = i + 1 - n;
        const phrase = text.slice(at, i+1);
        if (!/^[\p{Script=Han}]+$/u.test(phrase) || terms.some(w => phrase.includes(w))) continue;
        let group = phrases.get(phrase);
        if (!group) {
          if (phrases.size >= 12_000) continue;
          phrases.set(phrase, group=[]);
        }
        if (group.length > 4 || group.at(-1)?.page === page) continue;
        group.push({ page, at, length:n, term:-1, score:n, links:[] });
      }
    }
  }
  const visible = new Map<HistoryPage,string>();
  const local = (hit: Spot) => {
    if (!anchors.has(hit.page)) return false;
    if (!visible.has(hit.page)) visible.set(hit.page,fold(readingText(hit.page.content)));
    const original = visible.get(hit.page)!;
    const text = original.slice(Math.max(0, hit.at - 240), hit.at + hit.length + 240);
    if (!frequencies) return terms.some(t => text.includes(t));
    // A different description is useful when the phrase itself is missing.
    // If it exists elsewhere, require two independent local clues. One may
    // be the exact phrase, but not a shorter part of the same phrase.
    const suffix = original[hit.at + hit.length - 1];
    const possible = (t: string) => t.length >= 3 && t.endsWith(suffix);
    const context = terms.filter(t => text.includes(t));
    if (terms.some((t,i) => possible(t) && !frequencies[i])) return context.some(t => !possible(t));
    return context.some(a => context.some(b => !a.includes(b) && !b.includes(a)));
  };
  const best = [...phrases.values()].filter(group => group.length >= 2 && group.length <= 4 && group.some(local))
    .sort((a,b) => b[0].length - a[0].length || a.length - b.length)[0];
  if (!best) return [];
  const ordered = best.sort(inOrder);
  return [ordered[0], ordered.at(-1)!];
}

/** Distribute a fixed budget over actual passages, including developments in
 * the middle. Chapter numbers constrain the set, never establish a fact. */
export function followHistory(pages: HistoryPage[], plan: HistoryPlan, samples: PassageHit[], replayV3 = false) {
  const terms = [...new Set(plan.terms.map(fold))];
  const { spots, freq } = positions(pages, terms);
  // Require stronger evidence before displacing a literal hit with an echo.
  const linked = plan.order === 'first' ? [] : echoes(pages, terms, spots, replayV3 ? undefined : freq);
  const chosen: Spot[] = [];
  const first = plan.order === 'first';
  const both = plan.order === 'both';
  const ranked = (a: Spot,b: Spot) => b.score - a.score || (first ? inOrder(a,b) : inOrder(b,a));
  function add(hit?: Spot) {
    if (!hit || chosen.length === 6 || chosen.some(s =>
      s.page.source === hit.page.source && Math.abs(s.at - hit.at) < 1200)) return;
    chosen.push(hit);
  }

  for (const n of new Set(plan.chapters)) {
    const page = pages.find(p => p.order + 1 === n);
    if (!page) throw Error('补读请求超出本轮授权，未继续写作。');
    const sample = samples.find(s => s.order === page.order);
    const exact = spots.filter(s => s.page === page).sort(!replayV3 && both
      ? (a,b) => b.links.length - a.links.length || inOrder(a,b) : ranked)[0];
    const match = linked.find(s => s.page === page);
    add(match ?? exact ?? (sample && both ? {page,at:sample.span.at,length:sample.span.term.length,score:0,links:[],term:-1}
      : edge(page,first)));
  }

  const groups = terms.map((_,term) => ({ term, hits: spots.filter(s => s.term === term) }))
    .filter(g => g.hits.length).sort((a,b) => freq[a.term] - freq[b.term]);
  for (const h of linked) add(h);
  for (const {hits} of groups) add(first || both ? hits[0] : hits.at(-1));
  if (both) for (const {hits} of groups) add(hits.at(-1));
  // Prefer coincident clues and pivots distinct from both endpoints. Repeated
  // mentions in distant chapters are not assumed to describe the same event.
  if (both || groups.length > 1) {
    for (const hit of [...spots].sort(ranked)) {
      if (chosen.some(old=>old.phrase === hit.phrase)) continue;
      if (hit.links.length > 1 || (both && hit.score > 1 + 1 / Math.sqrt(freq[hit.term]))) add(hit);
    }
  }
  const size = Math.min(1800, Math.floor(6000 / Math.max(chosen.length,1)));
  const selected: PassageHit[] = [];
  let room = 6000;
  function excerpt(hit: Spot, available: number) {
    let page = surrounding(hit.page, hit.at, hit.length, available);
    const overlap = selected.filter(s => s.source === page.source && s.span.start < page.span.end && page.span.start < s.span.end);
    if (overlap.length) {
      if (replayV3) return;
      // The later window can contain a second clue outside the first. Join
      // overlapping, already authorised spans, charging every character once.
      const start = Math.min(page.span.start, ...overlap.map(s => s.span.start));
      const end = Math.max(page.span.end, ...overlap.map(s => s.span.end));
      for (const prior of overlap) {
        selected.splice(selected.indexOf(prior), 1);
        room += prior.content.length;
      }
      page = { ...page, span: { ...page.span, start, end }, content: readingText(hit.page.content).slice(start, end) };
    }
    selected.push(page);
    room -= page.content.length;
  }
  for (const [index,hit] of chosen.entries()) {
    const available = Math.min(room - 650 * (chosen.length - index - 1), size + (index < plan.chapters.length || hit.term < 0 ? 260 : 0));
    excerpt(hit, available);
  }
  // Clustering nearby hits is only an estimate. After paragraph boundaries
  // and overlaps are known, use spare room for any missing literal endpoint.
  if (!replayV3) {
    for (const { hits } of groups) {
      const ends = both ? [hits[0], hits.at(-1)!] : [first ? hits[0] : hits.at(-1)!];
      for (const hit of ends) {
        if (room < 650 || selected.length >= 6) break;
        if (!selected.some(s => s.source === hit.page.source &&
            s.span.start <= hit.at && s.span.end >= hit.at + hit.length)) {
          excerpt(hit, Math.min(room, size));
        }
      }
    }
  }
  return selected.sort((a,b) => a.order - b.order || a.span.start - b.span.start);
}
