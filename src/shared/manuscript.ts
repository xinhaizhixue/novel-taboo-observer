const authorNotes = /<!--[\s\S]*?(?:-->|$)/g;

// NUL cannot occur in an editable chapter or search term. A match
// cannot cross an author note even if the query contains spaces.
export function searchableProse(content: string) {
  return content.replace(authorNotes, (part) => '\0'.repeat(part.length));
}
export function sameAuthorNotes(before: string, after: string) {
  if (!before.includes('<!--') && !after.includes('<!--')) return true;
  const left = before.match(authorNotes) ?? [],
    right = after.match(authorNotes) ?? [];
  return left.length === right.length && left.every((note, i) => note === right[i]);
}

/** For display/export only. This removes embedded notes and changes offsets. */
export function withoutAuthorNotes(content: string) {
  return content.replace(authorNotes, '');
}

/** Mask author-only comments without shifting the UTF-16 anchors used by the editor. */
export function readingText(content: string) {
  return content.replace(authorNotes, (match) => match.replace(/[^\n\r]/g, ' '));
}

// The rendered reading and the literal saved passage must agree at the
// same offset. A visible duplicate cannot validate an anchor inside a note.
export function visibleQuote(text: string | undefined, quote: unknown, at?: number): quote is string {
  if (!text || typeof quote !== 'string' || !quote.trim()) return false;
  if (at !== undefined)
    return (
      Number.isSafeInteger(at) &&
      at >= 0 &&
      text.startsWith(quote, at) &&
      (!text.includes('<!--') || readingText(text).startsWith(quote, at))
    );
  let index = text.indexOf(quote);
  if (index < 0) return false;
  if (!text.includes('<!--')) return true;
  const visible = readingText(text);
  while (index >= 0) {
    if (visible.startsWith(quote, index)) return true;
    index = text.indexOf(quote, index + 1);
  }
  return false;
}

/** Visible prose only. Keep paragraph boundaries so the same rule can also serve export and reading. */
export function manuscriptBody(value: string): string {
  return withoutAuthorNotes(value)
    .replace(/^[\t \u3000]*#{1,6}(?:[\t \u3000]+[^\r\n]*)?[\t \u3000]*\r?$/gm, '')
    .replace(
      /^[\uFEFF\s]*第[〇零一二三四五六七八九十百千万两\d]+[卷部章回节话](?:[ \t\u3000:：·-]+[^\r\n]*)?(?=\r?\n|$)/u,
      ''
    )
    .trim();
}

/** Count Han code points separately from the existing non-whitespace total. */
export function hanCharacters(text: string) {
  const han = /\p{Script=Han}/u;
  let count = 0;
  // The editor recomputes this on input. Take the common unified block
  // directly and use Unicode properties for extensions and uncommon signs.
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (cp < 0x2e80) continue;
    if ((cp >= 0x4e00 && cp <= 0x9fff) || han.test(String.fromCodePoint(cp))) count++;
    if (cp > 0xffff) i++;
  }
  return count;
}

export function manuscriptSize(value: string) {
  const body = manuscriptBody(value);
  return { count: nonSpaceCharacters(body), han: hanCharacters(body) };
}

export function manuscriptCharacters(value: string) {
  return nonSpaceCharacters(manuscriptBody(value));
}

// The progress counter omits whitespace and counts code points. Selection
// limits use the exact UTF-16 length that the reader will receive.
export function manuscriptLengths(value: string) {
  const body = manuscriptBody(value);
  return { bodyCharacters: nonSpaceCharacters(body), readingLength: body.length };
}

// A selection may start in a heading, a note or a sentence beginning with
// a chapter number. Count its literal text instead of parsing it as a chapter.
export function nonSpaceCharacters(value: string) {
  const body = value.replace(/[\s\u200b]/g, '');
  return body.length - (body.match(/[\ud800-\udbff][\udc00-\udfff]/g)?.length || 0);
}

export function hasDraftedChapter(value: string) {
  return manuscriptCharacters(value) > 0;
}

/** Ignore unchanged common edges. An equally long replacement is still an edit. */
export function changedCharacters(before: string, after: string) {
  if (before === after) return 0;
  const a = manuscriptBody(before);
  const b = manuscriptBody(after);
  const shorter = Math.min(a.length, b.length);
  let left = 0;
  let right = 0;
  while (left < shorter && a[left] === b[left]) left++;
  while (left + right < shorter && a[a.length - 1 - right] === b[b.length - 1 - right]) right++;
  return Math.max(a.length, b.length) - left - right;
}
