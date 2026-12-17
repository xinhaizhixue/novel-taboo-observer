// Intent text can narrow a grant, it cannot create one. These phrases
// only advise the author when the selected action would change a file.
const polite = /^(?:这次|这回|本次|请|先|麻烦|帮我|你){0,4}\s*/u;
// A quoted sentence can contain a full stop and even an imperative. Keep
// its place, so adjoining words cannot combine to form a new instruction.
function instructions(text: string) {
  return text
    .replace(/“[^“”]*”|「[^「」]*」|『[^『』]*』|‘[^‘’]*’|《[^《》]*》|"[^"]*"|'[^']*'/gu, '〈引语〉')
    .split(/[，。！？、；：\n,!?;:]+/u)
    .map((s) => s.trim().replace(polite, ''))
    .filter(Boolean);
}
// Offer a narrower default; never infer file names from a sentence.
const thisChapter =
  /^(?:只|仅)(?:读|阅读|看|分析|审阅|检查)(?:当前章|本章|这(?:一)?章)节?(?=的|里|中|开头|结尾|原文|全文|正文|内容|\s|$)/u;
export function asksForThisChapter(text: string) {
  return instructions(text).some((part) => thisChapter.test(part));
}
export function requestsAdviceOnly(text: string) {
  const plain = text.trim();
  if (!plain) return false;
  const noChange =
    /^(?:不要|别|不用|无需|不许|不能|禁止|不)(?:直接)?(?:动|改动?|修改|重写|写入|写|续写|润色|动笔)(?:我的|这份)?(?:正文|原文|稿件|原稿|文稿|稿|文件)?$/u;
  const advice =
    /^(?:只看不改|(?:只|仅)(?:给我?|提|提供)(?:意见|修改建议|建议|反馈|思路)|(?:只|仅)(?:分析|诊断|点评|审阅)(?:一下|本章|这一章|这章|这段话?|原文|正文|稿件)?)$/u;
  const read =
    /^(?:只|仅)读(?:稿件|原文|稿|正文|本章|这(?:一)?[章节段]|第[一二三四五六七八九十百零〇两0-9]+章)?$/u;
  const clauses = instructions(plain);
  if (!clauses.length) return false;
  const first = clauses[0];
  if (/^[“「『‘"'《]/u.test(first)) return false;
  if (clauses.some((s) => noChange.test(s) || advice.test(s))) return true;
  return (
    (read.test(first) || clauses.some((s) => thisChapter.test(s))) &&
    !clauses.some(
      (s) => !thisChapter.test(s) && /(?:续写|接着写|继续写|写(?:第|下|一|这|完|出)|扩写|润色|改写|重写|压缩|精简|往下写)/u.test(s)
    )
  );
}
