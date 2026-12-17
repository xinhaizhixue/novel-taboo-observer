import { chineseNumber } from './natural-sort.js';
import type { WritingMode } from './types.js';

type Advice = { role: 'architect' | 'editor' | 'canon-keeper' | 'style-coach' };
type Writing = {
  role: 'writer';
  focus?: 'emotion';
  mode: Extract<WritingMode, 'rewrite' | 'dialogue' | 'expand' | 'compress' | 'polish' | 'revise'>;
};
export type IntentChoice = Advice | Writing;

function clauses(text: string) {
  return text
    .replace(/[“「『‘《][^”」』’》\n]*[”」』’》]|"[^"\n]*"/gu, '')
    .split(/[，。！？；!?;,\n]/u)
    .map((t) => t.trim().replace(/^(?:(?:麻烦|请|可以|你|先|帮我|替我|能不能|这次|这一回)\s*)+/u, ''))
    .filter(Boolean);
}
const openings =
  /(?:试|写|来|给|比较|看看|想).{0,9}(?:不同|几|两|二|三|四|[234]).{0,7}(?:开头|开篇|起笔|开场)/u;

export function sampleOpenings(text: string) {
  return clauses(text).some((t) => !denied(t) && openings.test(t));
}
const denied = (part: string) => /^(?:不要|别|不必|不用|无需|禁止|取消)/u.test(part);

/** Local story records only. A number in the request never grants any text to a model. */
export function threadLimit(text: string) {
  const parts = clauses(text).filter((t) => !denied(t));
  if (!parts.some((t) => /伏笔|承诺|暗线|回收/u.test(t))) return;
  const ranges = parts.flatMap((part) => [
    ...part.matchAll(/(?:^|[查对看读点理顾从])前\s*([0-9０-９零〇一二两三四五六七八九十百千]+)\s*[章回篇]/gu),
  ]);
  if (ranges.length !== 1) return;
  const value = chineseNumber(ranges[0][1].normalize('NFKC'));
  return value && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function comparing(part: string) {
  return (
    /(?:比较|对比|对照|盲读).{0,15}(?:两[份版篇]?稿|原稿|改前|改后|前后|两版|两个版本|修改)/u.test(part) ||
    /(?:修改|改写|改动|改完|改了|改稿|这一版|新版|修订).{0,14}(?:变好|改好|更好|变差|改善|进步|不如|退步|值不值得)/u.test(
      part
    )
  );
}
export function wantsComparison(text: string) {
  return clauses(text).some((part) => !denied(part) && comparing(part));
}

/** A shortcut, never a target, file selection, or a grant. Only offered on a fresh request. */
export function intentChoice(text: string): IntentChoice | undefined {
  const parts = clauses(text);
  if (!parts.length) return;
  for (const part of parts.reverse()) {
    if (denied(part)) continue;
    if (openings.test(part)) return { role: 'architect' };
    if (/^(?:接着写|续写|继续写|往下写|写完|往后写|按.{0,16}(?:接着写|继续写|续写))/u.test(part)) return;
    if (comparing(part)) return { role: 'editor' };
    if (/^(?:润色|顺一顺|理顺语句|把.{0,15}润色)/u.test(part)) return { role: 'writer', mode: 'polish' };
    if (/^(?:扩写|展开描写|把.{0,16}扩写)/u.test(part)) return { role: 'writer', mode: 'expand' };
    if (/^(?:压缩|精简|缩写|删繁就简|把.{0,16}(?:压缩|精简|缩短))/u.test(part))
      return { role: 'writer', mode: 'compress' };
    if (/^(?:重写|重新写|重构|把.{0,16}重写)/u.test(part)) return { role: 'writer', mode: 'rewrite' };
    if (
      /^(?:这里|这(?:一)?[章节段场]|这场戏|结尾|开头)?(?:我)?(?:只想|只要|只用|就|只)?(?:改|解决|修正|调整)(?:这|下面|以下)?(?:[一二两三四五几1-9](?:个问题|处)|[两三四五几2-9]点)/u.test(
        part
      )
    )
      return { role: 'writer', mode: 'revise' };
    if (
      /^(?:(?:这里|这一段|这段|这章|这一章|结尾|开头|这场戏)(?:的)?(?:情绪|感情|情感)(?:太|有点|不够|过于|没能|没上来)|(?:加强|增强|强化|加深|收一收|收敛).{0,7}(?:情绪|感情|情感))/u.test(
        part
      )
    )
      return { role: 'writer', mode: 'revise', focus: 'emotion' };
    if (
      /^(?:调整|改一改|改改|改下|改一下|把).{0,12}(?:对白|对话|台词)/u.test(part) ||
      (/^(?:调整|改一改|改改|改下|改一下)/u.test(part) && /对白|对话|台词/u.test(text))
    )
      return { role: 'writer', mode: 'dialogue' };
    if (
      /^(?:检查|找找|清点|核对|梳理|回顾|查查|盘点).{0,24}(?:设定|伏笔|承诺|暗线|线索|时间线|知情|矛盾|前后|人物关系)/u.test(
        part
      )
    )
      return { role: 'canon-keeper' };
    if (
      /^(?:推演|想想|比较|设计|给我|帮忙想|想几|试几|试试|尝试|分析).{0,20}(?:路线|方向|走法|走向|可能性|发展|剧情|结局|后续)/u.test(
        part
      ) ||
      /^(?:把|将|怎么|想把|发展成).{0,18}(?:写成|发展成|值得写的).{0,8}(?:故事|小说)/u.test(part)
    )
      return { role: 'architect' };
    if (
      /^(?:看看|帮忙看|看下|判断|看一看|说说|诊断|检查|指出|分析|评价).{0,25}(?:哪里|问题|读起来|好不好|合不合理|不自然|节奏|值不值得|怎么样|如何|出戏|好看|变好)/u.test(
        part
      ) ||
      /^(?:这(?:一)?章)?我(?:想|来)?自己写$/u.test(part)
    )
      return { role: 'editor' };
    if (/^(?:分析|看看|找找|揣摩|听听).{0,10}(?:文风|风格|口吻|语感)/u.test(part))
      return { role: 'style-coach' };
  }
}
