export interface FoundText {
  content: string;
  query: string;
  starts: number[];
}

// Manuscript spelling is literal. In particular, Ａ and A, … and ...,
// and a Chinese name and an ideographic compatibility variant stay distinct.
export function findInText(content: string, query: string, limit = Infinity): FoundText {
  const starts: number[] = [];
  if (limit > 0 && query && !/[\r\n]/u.test(query)) {
    for (
      let from = content.indexOf(query);
      from >= 0 && starts.length < limit;
      from = content.indexOf(query, from + query.length)
    )
      starts.push(from);
  }
  return { content, query, starts };
}

export const batchLimit = 5000;
export function oversizedEdit(count: number, query: string, replacement: string) {
  return count > batchLimit || count * Math.max(0, replacement.length - query.length) > 2_000_000;
}
