// A fresh, side-specific address space for each pair of manuscripts.
// Only the reading copy gets labels. The proof always comes from the actual
// paragraph, never from a generated paraphrase, the brief or the opposite side.
export function readingPage(source: string, side: 'L' | 'R') {
  const passages = new Map<string, string>();
  const page = source.replace(/[^\r\n]+/g, (line) => {
    const quote = line.trim();
    if (!quote || /^#{1,6}(?:\s|$)/u.test(quote)) return line;
    const id = side + (passages.size + 1);
    passages.set(id, quote);
    return '〔' + id + '〕' + line;
  });
  return {
    page,
    // Bound the generated schema even on a manuscript with thousands of lines.
    field:
      passages.size && passages.size <= 192
        ? { type: 'string', enum: [...passages.keys()] }
        : { type: 'string' },
    quote(value: string) {
      if (passages.has(value)) return passages.get(value)!;
      // Some adapters return literal quotes. Require a contiguous match, and
      // never interpret a foreign or out-of-bounds reference as literal prose.
      if (value && !/^[〔\[]?[LR]\d+[〕\]]?$/iu.test(value) && source.includes(value)) return value;
      throw Error('未核实左右稿引文。请核对原文。');
    },
  };
}

export const choosePassages =
  '〔L…〕和〔R…〕是阅读定位用的段号，不属于正文。leftQuote 填左稿中最影响你判断的一个段号，rightQuote 填右稿对应的一个段号，只写字母和数字。请在 reason 里结合两段的实际措辞说明判断。';
