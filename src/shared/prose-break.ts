const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

export function breakNear(text: string, ideal: number, radius: number) {
  const start = ideal - radius;
  const sample = text.slice(start, ideal + radius);
  // Avoid splitting a subtitle, a CRLF, a continuous quote or an ellipsis
  // merely to keep two parts the same size.
  const breaks = [
    /(?:\r?\n[ \t\u3000]*){2,}/gu,
    /\r?\n/gu,
    /(?:[。！？!?]+|…{2,})[”’」』）】]*/gu,
    /[，、；,;][”’」』）】]*/gu,
  ];
  for (const pattern of breaks) {
    let best: number | undefined;
    for (const match of sample.matchAll(pattern)) {
      const position = start + match.index! + match[0].length;
      if (/[”’」』。！？…]/u.test(text[position])) continue;
      if (best === undefined || Math.abs(position - ideal) < Math.abs(best - ideal)) best = position;
    }
    if (best !== undefined) return best;
  }
  const piece = graphemes.segment(sample).containing(radius);
  return piece ? start + piece.index : ideal;
}

/** A file offset may be a valid UTF-16 index but still split a CRLF,
 * a combining mark, an ideographic variation sequence or a joined emoji. */
export function characterEdges(text: string) {
  const segments = graphemes.segment(text);
  return (offset: number) =>
    offset === 0 ||
    offset === text.length ||
    (Number.isSafeInteger(offset) &&
      offset > 0 &&
      offset < text.length &&
      segments.containing(offset)?.index === offset);
}

// Do not join the two ends into what might look like one continuous claim.
export function previewEnds(text: string) {
  if (text.length <= 90) return { first: text, last: '' };
  const segments = graphemes.segment(text);
  const left = breakNear(text, 26, 15);
  const right = breakNear(text, text.length - 26, 15);
  const compact = (piece: string) => piece.replace(/\r\n?|\n/g, '↵').replace(/[ \t\u3000]+/gu, ' ');
  // The reading partitioner also serves existing reports, where cuts must
  // remain stable. Check the full grapheme here even if its start was far away.
  const at = segments.containing(right);
  const first = text.slice(0, segments.containing(left)?.index ?? 0);
  const last = text.slice(at && at.index < right ? at.index + at.segment.length : right);
  return {
    first: compact(first.replace(/[\r\n]+$/u, '')),
    last: compact(last.replace(/^[\r\n]+/u, '')),
  };
}
