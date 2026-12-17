import { hanCharacters, nonSpaceCharacters } from '../shared/manuscript';

export function passageExtent(quote: string) {
  const paragraphs = quote.match(/[^\s\u200b][^\r\n]*/gu)?.length ?? 0;
  return (
    nonSpaceCharacters(quote) +
    ' 字' +
    (paragraphs > 1 ? ' · ' + paragraphs + ' 段' : '') +
    ' · ' +
    hanCharacters(quote) +
    ' 汉字'
  );
}
