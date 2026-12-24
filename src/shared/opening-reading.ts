import type { ReadingBook } from './blind-book.js';
import { pairOf, pairings, sampleLabels, type Pairing } from './study-reading.js';
import type { StudyItem } from './writing-study.js';

// Same rule on both sides. Start at the first character, prefer a paragraph
// break near 130 non-space characters, and never split an unfinished sentence.
export function openingExcerpt(body: string) {
  let size = 0, end = 0;
  let paragraph = 0, sentence = 0;
  let byParagraph = Infinity, bySentence = Infinity;
  for (const char of body) {
    const gap = Math.abs(size - 130);
    if (char === '\n' && gap <= 35 && gap < byParagraph) {
      paragraph = end;
      byParagraph = gap;
    }
    end += char.length;
    if (/\s/u.test(char)) continue;
    if (++size > 210) break;
    if (/[。！？!?…]/u.test(char)) {
      let at = end, count = size;
      while (at < body.length && /[。！？!?…」”’』）)]/u.test(body[at])) {
        at++;
        count++;
        if (count > 210) break;
      }
      if (count <= 210 && Math.abs(count - 130) < bySentence) {
        sentence = at;
        bySentence = Math.abs(count - 130);
      }
    }
  }
  if (size <= 165 && Math.abs(size - 130) < byParagraph) return body.trimEnd();
  return body.slice(0, paragraph || sentence).trimEnd();
}

/** Never hand the short reader a full book, common notes or another chapter.
 * Its local first choice has its own scope and cannot count as a full read. */
export function openingBook(item: StudyItem, pairing: Pairing): ReadingBook {
  const pair = pairOf(item, pairing);
  if (!pair) throw Error('本题还没有两篇可对读的稿件。');
  const paper = (i: 0 | 1) => ({
    text: openingExcerpt(pair[i].text),
    version: pair[i].hash,
    label: sampleLabels[pairings[pairing][i]],
  });
  const [first, second] = [paper(0), paper(1)];
  if (!first.text || !second.text) throw Error('开头太长，无法在整句处截取。请用整章盲读。');
  if (first.text.replace(/\s/gu, '') === second.text.replace(/\s/gu, ''))
    throw Error('两个开头相同，试试整章盲读。');
  const id = ['opening-v1', pairing, item.hash, first.version, second.version].join('.');
  return {
    id,
    title: '一题快读',
    expected: 1,
    spreads: [{ id, title: '', intent: '', notes: '', papers: [first, second] }],
  };
}
