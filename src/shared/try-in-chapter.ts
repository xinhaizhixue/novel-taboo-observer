import { isPractice, visibleParts, writingRequest, type IdeaBook, type IdeaTurn } from './ideas.js';
import { ideaPage, type IdeaFileReader } from './idea-pages.js';
import { visibleQuote } from './manuscript.js';
import { firstModelMarker } from './model-markers.js';

/** The discussion is still readable after an edit, but can only stage an alternative
 * on the exact single source that was actually read. Never parse a model's prose as a command. */
export function practiceInBook(book: IdeaBook, turn: IdeaTurn) {
  const source = turn.answer?.practice;
  if (!source || turn.hidden || turn.problem || turn.receipt?.state !== 'completed' || !isPractice(turn)) return;
  const { path, hash, quote, example } = source;
  const page = turn.pages?.find(p => p.path === path && p.hash === hash);
  if (!page || !quote.trim() || !example.trim() || quote === example ||
      firstModelMarker(example) || /<!--|^\s*#/m.test(example)) return;
  const pair = quote + '\n\n试笔 · 未改原稿\n' + example;
  if (!visibleParts(book, turn.id, true)(turn.answer!.reply).some(part => part.includes(pair))) return;
  return { ...source, characters: page.characters };
}

export type PracticePair = NonNullable<ReturnType<typeof practiceInBook>> & { tradeoff?: string };

/** The v1 exercise stored the editor's last paragraph in its display text.
 * Only offer a separate, intact suffix of the one verified example. It stays
 * outside the writing request unless the author also selects this paragraph. */
export function practiceTradeoff(book: IdeaBook, turn: IdeaTurn) {
  const pair = practiceInBook(book, turn);
  if (!pair) return;
  const text = turn.answer!.reply;
  const block = pair.quote + '\n\n试笔 · 未改原稿\n' + pair.example + '\n\n';
  const at = text.indexOf(block);
  if (at < 0 || text.lastIndexOf(block) !== at) return;
  const note = text.slice(at + block.length);
  if (!note.trim() || note.length > 600 || firstModelMarker(note) || /<!--|^\s*#/m.test(note)) return;
  if (visibleParts(book, turn.id, false)(note).length !== 1) return;
  return note;
}
export function placePractice(pair: PracticePair, file: Awaited<ReturnType<IdeaFileReader>>) {
  const { path, hash, quote, example, characters } = pair;
  if (file.path !== path || file.hash !== hash) throw Error('原章已变动，请重新选读。这段试笔仍在讨论里。');
  const { text } = ideaPage(file);
  const index = text.indexOf(quote);
  const raw = file.content.indexOf(quote);
  if (text.length !== characters || index < 0 || index !== text.lastIndexOf(quote) ||
      raw < 0 || raw !== file.content.lastIndexOf(quote) || !visibleQuote(file.content, quote, raw))
    throw Error('无法在保存稿中唯一找到这句原话，请回原章核对。');
  return { before: text.slice(0, index), after: text.slice(index + quote.length), quote, example };
}

export function practiceRequest({ quote, example, tradeoff }: PracticePair) {
  return writingRequest(
    '请把这一处放回整章通读，自己决定怎么写最好。可以借用试笔，另写几句，或保留原文。试笔里的事还没发生，别把它当成设定。',
    '原稿这里\n' + quote + '\n\n供参考的一种写法\n' + example +
      (tradeoff ? '\n\n搭档谈这处改动的得失，供参考，是否采用仍需判断\n' + tradeoff : '')
  );
}
