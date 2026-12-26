const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CHINESE_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1_000 };
const ORDINAL = /第([0-9零〇一二两三四五六七八九十百千万]+)(部|卷|册|集|幕|篇|章|回|节)/gu;
// No 第 means the numeral and unit must be a separate label. Otherwise
// a title such as 一回头 or 一卷书信 could quietly move an entire chapter.
const SHORT_NUMBER = /^([0-9零〇一二两三四五六七八九十百千万]+)([部卷册集幕篇章回节])(?=$|[\s._\-—·:、])/u;
const UNIT_FIRST = /^([部卷册集幕篇章回节])([0-9零〇一二两三四五六七八九十百千万]+)(?=$|[\s._\-—·:、])/u;
function normalizeNumber(value: string) {
  return value.replace(SHORT_NUMBER, '第$1$2').replace(UNIT_FIRST, '第$2$1');
}

const COLLATOR = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });

export function chineseNumber(value: string) {
  if (/^\d+$/u.test(value)) return Number(value);
  if (!/[十百千万]/u.test(value)) {
    const digits = [...value].map((character) => CHINESE_DIGITS[character]);
    return digits.every((digit) => digit !== undefined) ? Number(digits.join('')) : undefined;
  }

  let total = 0;
  let section = 0;
  let digit = 0;
  for (const character of value) {
    if (CHINESE_DIGITS[character] !== undefined) {
      digit = CHINESE_DIGITS[character];
      continue;
    }
    if (character === '万') {
      total += (section + digit) * 10_000;
      section = 0;
      digit = 0;
      continue;
    }
    const unit = CHINESE_UNITS[character];
    if (!unit) return undefined;
    section += (digit || 1) * unit;
    digit = 0;
  }
  return total + section + digit;
}

const BARE_NUMBER = /^([零〇一二两三四五六七八九十百千万]+)(?=\.(?:md|markdown|txt)$|$)/iu;

// Preserve explicit numbered prefixes. Only independent paratext titles
// receive a special rank, never words such as 序列, 后记忆 or 番外传说.
function partRank(name: string) {
  if (/^(?:楔子|引子|序章|序幕|序言|引言|前言|序)(?:$|[ ._\-—·:、])/u.test(name)) return -1;
  if (/^(?:终章|终幕|尾章)(?:$|[ ._\-—·:、])/u.test(name)) return 1;
  if (/^(?:尾声|后记|跋|结语)(?:$|[ ._\-—·:、])/u.test(name)) return 2;
  if (/^(?:番外篇?|外传|附录)(?:$|[ ._\-—·:、0-9一二三四五六七八九十])/u.test(name)) return 3;
  return 0;
}

function sortableSegment(value: string) {
  const matchPart = value.replace(
    /^([上中下])([部卷册篇])(?=$|[\s._\-—·:、])/u,
    (_, part: string, unit: string) => '第' + ('上中下'.indexOf(part) + 1) + unit
  );
  return normalizeNumber(matchPart)
    .replace(BARE_NUMBER, '第$1章')
    .replace(ORDINAL, (match, rawNumber: string, unit: string) => {
      const parsed = chineseNumber(rawNumber);
      return parsed === undefined || !Number.isFinite(parsed)
        ? match
        : `第${String(parsed).padStart(12, '0')}${unit}`;
    });
}

/**
 * Sorts human-authored project paths by their visible ordinal meaning.
 * It understands Arabic and common Chinese ordinals such as 第二卷, 第十卷 and 第一百零二章,
 * while retaining locale-aware natural sorting for every other project name.
 */
export function compareNaturalPath(left: string, right: string) {
  const leftParts = left.split(/[\\/]/u);
  const rightParts = right.split(/[\\/]/u);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    if (leftParts[index] === undefined) return -1;
    if (rightParts[index] === undefined) return 1;
    const a = leftParts[index],
      b = rightParts[index];
    if (a === b) continue;
    const first = a.normalize('NFKC'),
      second = b.normalize('NFKC');
    const compared =
      partRank(first) - partRank(second) ||
      COLLATOR.compare(sortableSegment(first), sortableSegment(second)) ||
      COLLATOR.compare(first, second) ||
      (a < b ? -1 : 1);
    if (compared) return compared;
  }
  return 0;
}

export function asChinese(ordinal: number): string {
  if (ordinal >= 10000) return String(ordinal);
  const digits = '零一二三四五六七八九',
    units = ['', '十', '百', '千'];
  let result = '',
    zero = false;
  for (let power = 3; power >= 0; power--) {
    const digit = Math.floor(ordinal / 10 ** power) % 10;
    if (!digit) {
      if (result) zero = true;
      continue;
    }
    if (zero) result += '零';
    zero = false;
    if (!(power === 1 && !result && digit === 1)) result += digits[digit];
    result += units[power];
  }
  return result;
}

/** Match author numbering when possible, including holes left by moved chapters. */
export function nextChapterName(paths: string[]) {
  const chapters = paths.flatMap((file) => {
    const label = file.split('/').at(-1)?.normalize('NFKC') ?? '';
    const match = normalizeNumber(label).match(/^第([0-9零〇一二两三四五六七八九十百千万]+)(章|回|节)/u);
    const ordinal = match && chineseNumber(match[1]);
    return match && ordinal != null && Number.isSafeInteger(ordinal) && ordinal < 1_000_000_000
      ? [
          {
            ordinal,
            spelling: match[1],
            unit: match[2],
            unitFirst: UNIT_FIRST.test(label),
            short: SHORT_NUMBER.test(label),
          },
        ]
      : [];
  });
  const last = chapters.sort((a, b) => b.ordinal - a.ordinal)[0];
  if (!last) return '第' + asChinese(paths.length + 1) + '章';
  const value = last.ordinal + 1;
  const number = /^\d+$/.test(last.spelling)
    ? String(value).padStart(last.spelling.length, '0')
    : asChinese(value);
  return last.unitFirst ? last.unit + number : (last.short ? '' : '第') + number + last.unit;
}

/** Match only labels. Manuscript search keeps its literal text and offsets.
 * Within a volume, typing 12 should find 第十二章 as well as 第012章.
 * An unqualified number refers to the chapter, never the internal work id. */
export function chapterQuery(input: string) {
  const canonical = (text: string) =>
    text
      .normalize('NFKC')
      .toLowerCase()
      .split(/([/\\]|\s+·\s+)/u)
      .map(normalizeNumber)
      .join('')
      .replace(ORDINAL, (match, n, unit) => {
        const number = chineseNumber(n);
        return number == null || !Number.isSafeInteger(number) ? match : '第' + number + unit;
      });
  const terms = canonical(input.trim())
    .split(/\s+/u)
    .filter(Boolean)
    .map((raw) => {
      const text = normalizeNumber(raw);
      const count = /^第?([0-9零〇一二两三四五六七八九十百千万]+)([部卷册集幕篇章回节])?$/u.exec(text);
      const number = count && chineseNumber(count[1]);
      return { text, number, unit: count?.[2] };
    });
  return (label: string) => {
    if (!terms.length) return true;
    const text = canonical(
      label.replace(/^manuscript\/(?:work-[^/]+\/)?/, '').replace(/\.(?:md|markdown|txt)$/iu, '')
    );
    const chapter =
      text
        .split(/\s+·\s+|[/\\]/u)
        .filter((part) => part !== '仅章题')
        .at(-1) ?? text;
    return terms.every(({ text: term, number, unit }) => {
      if (number == null || !Number.isSafeInteger(number)) return text.includes(term);
      if (unit) return text.includes('第' + number + unit) || text.includes(term);
      if ([...chapter.matchAll(ORDINAL)].some(([, n, u]) => /[章回节]/u.test(u) && chineseNumber(n) === number))
        return true;
      if (/^\d+$/u.test(term)) return [...chapter.matchAll(/[0-9]+/gu)].some(([n]) => Number(n) === number);
      return chapter.includes(term);
    });
  };
}
