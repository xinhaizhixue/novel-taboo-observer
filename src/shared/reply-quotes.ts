import { ideaPage, manuscriptPath, pageCount, type IdeaFileReader, type IdeaReference } from './idea-pages.js';
import { phraseLimit, searchableBody } from './prior-phrases.js';
import { characterEdges } from './prose-break.js';

type Hit = IdeaReference & {before:string; after:string};
export type ReplyCheck = {
  matches: {quote:string; hits:Hit[]}[];
  skipped: {path:string; issue:string}[];
};

export function replyQuotes(reply:string) {
  const quotes = new Set<string>();
  for (const match of reply.matchAll(/“([^“”\r\n]+)”|「([^「」\r\n]+)」|『([^『』\r\n]+)』|"([^"\r\n]+)"/gu)) {
    const quote = match[0].slice(1,-1);
    if (quote.length <= phraseLimit && !quote.includes('\0') && (quote.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4)
      quotes.add(quote);
  }
  return Array.from(quotes);
}

// Compare with this turn's sources only. No search of later chapters or newer
// versions. A literal match doesn't establish who said it or what it means.
export async function checkReplyQuotes(
  quotes:string[], refs:IdeaReference[], read:IdeaFileReader
):Promise<ReplyCheck> {
  if (!refs.length || refs.length>pageCount || refs.length!==new Set(refs.map(r=>r.path)).size ||
    refs.some(r=>!manuscriptPath(r.path) || !/^[0-9a-f]{64}$/.test(r.hash)))
    throw Error('这轮的选读记录不完整，请重新选读。');
  const matches = quotes.map(quote => ({quote, hits:[] as Hit[]}));
  const skipped:ReplyCheck['skipped'] = [];
  for (const {path,hash} of refs) {
    let text:string;
    try {
      const file = await read(path);
      if (file.path!==path || file.hash!==hash) {
        skipped.push({path, issue:'版本不符'});
        continue;
      }
      // Keep the original gaps. Removing comments would manufacture a
      // continuous quote out of two separate passages.
      ideaPage(file);
      text = searchableBody(file.content);
    } catch {
      skipped.push({path,issue:'未保存、已移走或无法读取'});
      continue;
    }
    const edge = characterEdges(text);
    for (const {quote,hits} of matches) {
      if (!quote || quote.includes('\0')) continue;
      for (let i=text.indexOf(quote); i>=0; i=text.indexOf(quote,i+1)) {
        const end = i+quote.length;
        if (!edge(i) || !edge(end)) continue;
        let left=Math.max(i-110,0),right=Math.min(end+110,text.length);
        while (left<i && !edge(left)) left++;
        while (right>end && !edge(right)) right--;
        const before=text.slice(left,i).split('\0').at(-1)!;
        const after=text.slice(end,right).split('\0')[0];
        hits.push({path,hash,before,after});
        break;
      }
    }
  }
  return {matches,skipped};
}
