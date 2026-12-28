import { compareNaturalPath } from './natural-sort.js';
import type { ObserverRunRequest } from './types.js';

export function readsTogether(input: Pick<ObserverRunRequest, 'bundle'>) {
  return (input.bundle?.sources.filter(row => !row.referenceOnly).length ?? 0) > 1;
}

/** Use the reading order of the supplied manuscript, never the order of the reply. */
export function previousReading<T extends {filePath: string; referenceOnly?: boolean}>(
  sources: readonly T[], filePath: string
) {
  const chapters = sources.filter(row => !row.referenceOnly);
  const previous = chapters[chapters.findIndex(row => row.filePath === filePath) - 1];
  return previous && compareNaturalPath(previous.filePath, filePath) < 0 ? previous : undefined;
}

export type SpeechReference = { turns: readonly { quote: string }[]; index: number };
const body = (line: string) => line.match(/^[“「『"]([^\r\n“”「」『』"]+)[”」』"]$/u)?.[1]?.trim() || line;
type Span = { start: number; literal: string };

function lineEdge(content: string, at: number, step: number) {
  while (at >= 0 && at < content.length && /[\t \u3000]/u.test(content[at])) at += step;
  return at < 0 || at === content.length || content[at] === '\r' || content[at] === '\n';
}

/** The reader checks each short line standing on its own and can also
 * discuss inline speech. Keep the original UTF-16 offsets, including the
 * opening mark, so a repeated word in narration cannot stand in for a reply.
 * An incomplete list of identical inline replies is ambiguous for jumping. */
export function alignDialogue(content: string, turns: SpeechReference['turns']) {
  const utterances = new Map<string, Span[]>();
  const standalone = new Map<string, Span[]>();
  for (const match of content.matchAll(/[“「『"]([^\r\n“”「」『』"]+)[”」』"]/gu)) {
    const line = match[1].trim();
    if (!line) continue;
    const start = match.index;
    const atEnd = start + match[0].length;
    const short = [...line.replace(/\s/g, '')].length <= 8;
    const own = short && lineEdge(content, start - 1, -1) && lineEdge(content, atEnd, 1);
    const span = { start, literal: match[0] };
    const all = utterances.get(line) ?? [];
    all.push(span);
    utterances.set(line, all);
    if (own) {
      const list = standalone.get(line) ?? [];
      list.push(span);
      standalone.set(line, list);
    }
  }
  const counts = new Map<string, number>();
  const order = turns.map((turn) => {
    const quote = typeof turn?.quote === 'string' ? turn.quote.trim() : '';
    const line = body(quote);
    const rank = counts.get(line) ?? 0;
    counts.set(line, rank + 1);
    return { line, quote, rank };
  });
  const missing = [...standalone]
    .filter(([line, spans]) => (counts.get(line) ?? 0) < spans.length)
    .map(([line]) => line);
  const positions = order.map(({ line, quote, rank }) => {
    const required = standalone.get(line);
    const all = utterances.get(line);
    const total = counts.get(line);
    const spans = required?.length === total ? required : all;
    if (spans) {
      const found = spans[rank];
      const inside = found?.literal.indexOf(quote) ?? -1;
      const position = found && inside >= 0 ? found.start + inside : -1;
      return { line, position, exact: total === spans.length };
    }
    // A longer quotation can include a speech tag. It has no implicit
    // occurrence number and must be unique for a direct jump.
    const position = quote ? content.indexOf(quote) : -1;
    return { line, position, exact: total === 1 && position === content.lastIndexOf(quote) };
  });
  return { missing, positions };
}
