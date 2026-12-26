import type { AgentRunRequest } from '../../../src/shared/types.js';
import { currentWritingIntent } from '../../../src/shared/ideas.js';

export function styleFile(source: string) {
  return /^canon\/(?:[^/]+\/)*(?:作品风格|创作约定)\.(?:md|markdown|txt)$/iu.test(source);
}

const inactive =
  /^(?:候选|待确认|未确认|未采用|已停用|停用|已拒绝|拒绝项|已废弃|废弃规则|已撤销|不再使用)|[（(【\[]\s*(?:待确认|候选|未采用|已停用|已拒绝|已撤销)/u;
const marked =
  /^(?:[-+*]\s+|\d+[.、]\s*)?(?:【|\[|（|\()?(?:待确认|未确认|候选(?:规则)?|未采用|已停用|已拒绝|已撤销)(?:】|\]|）|\)|[：:])/u;

/** Only derive a transmission view. Preserve line endings for exact quotes,
 * the full original on disk and its hash for freshness checks. */
export function activeStyleText(raw: string) {
  let skipDepth = 0;
  let skipIndent: number | undefined;
  let fence: string | undefined;
  return raw
    .split(/(?<=\n)/u)
    .filter((line) => {
      const plain = line.trim();
      const marker = /^([\x60~])\1{2,}/u.exec(plain)?.[0];
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length && marker === plain) fence = undefined;
        return !skipDepth && skipIndent === undefined;
      }
      if (marker) {
        fence = marker;
        return !skipDepth && skipIndent === undefined;
      }
      const header = /^(#{1,6})\s*(.+)$/u.exec(plain);
      if (header) {
        if (skipDepth && header[1].length > skipDepth) return false;
        skipIndent = undefined;
        skipDepth = inactive.test(header[2].replace(/^\*+/u, '')) ? header[1].length : 0;
        return !skipDepth;
      }
      if (skipDepth) return false;
      const indent = line.length - line.trimStart().length;
      if (skipIndent !== undefined && (!plain || indent > skipIndent)) return false;
      skipIndent = undefined;
      if (marked.test(plain.replace(/\*\*/gu, ''))) {
        skipIndent = indent;
        return false;
      }
      return true;
    })
    .join('');
}

function confirmedRules(content: string,multiple:boolean): string[] {
  try {
    const rules = JSON.parse(content)?.authorProfileSnapshot?.rules;
    return Array.isArray(rules)
      ? rules.flatMap((row) => (row?.status === 'confirmed' && !row.onlyFor &&
          (!multiple || !row.filePath) && typeof row.text === 'string' ? [row.text] : []))
      : [];
  } catch {
    return [];
  }
}

// These are conservative hints, not semantic facts. Do not derive a genre
// from the quoted story, evidence notes, a prior model's critique or file IDs.
function directions(text: string) {
  return text
    .replace(/^\s*>[^\n]*/gmu, '')
    .replace(
      /(?:示例|原句|例句|原文|台词|对白|举例|比如|例如|他说|她说)[：:，,]?\s*[「“『"][^」”』"\n]*[」”』"]/gu,
      ''
    )
    .split(/[，。！？；\n]/u)
    .map((value) => value.trim())
    .filter(Boolean);
}

const negative =
  /(?:不要|避免|不想|不写|别写|不是|不必|不需要|不再|舍弃|禁止|并非|拒绝|别用|别改|别换|不用|无需|取消|删除|改掉|移除|去掉|放弃|排除|不采用|不使用|撤掉|不走|不加|去除|弱化)[^，。！？；]{0,14}$/u;
const replaced =
  /^(?:口吻|风格|元素|线|视角|写法|效果|部分|叙事|叙述)?(?:改为|改用|换成|改成|删掉|取消|去掉|换为|不写|不要|不用|不再用|先放下)/u;
function denied(part: string, at: number, size: number) {
  // A new direction can follow a rejection, but “不要改用” rejects the new direction itself.
  const before=part.slice(0,at);
  const lead=before.split(/(?<!不要|不必|避免|别|无需|禁止|不再|不用|不想)(?:改为|改用|换成|改成|换为|转为)|但要|只要/u).at(-1)??'';
  return negative.test(lead) || replaced.test(part.slice(at + size));
}

export function writingHints(input: AgentRunRequest) {
  const rows = input.contextPack?.items.filter((item) => item.included) ?? [];
  const request = input.commentIds?.length ? input.revisionNote ?? '' : currentWritingIntent(input.objective);
  const current = [
    ...rows
      .filter((row) => row.kind === 'author-note')
      .map((row) => row.content)
      .reverse(),
    request,
  ];
  const signals = [
    ...current,
    ...rows.filter((row) => row.kind === 'author-profile').flatMap((row) => confirmedRules(row.content,(input.writePaths??input.scope)?.length>1)),
    ...rows
      .filter((row) => row.kind === 'canon' && styleFile(row.source))
      .map((row) => activeStyleText(row.content)),
  ].map(directions);
  function rank(pattern: RegExp, currentOnly = false) {
    // A selection can request a genre, but it does not inherit the book's genre checklist.
    const sources = input.passage || currentOnly ? signals.slice(0, current.length) : signals;
    for (let i = 0; i < sources.length; i++) {
      const parts = sources[i];
      for (let j = parts.length - 1; j >= 0; j--) {
        const match = Array.from(parts[j].matchAll(pattern)).at(-1);
        if (match)
          return denied(parts[j], match.index, match[0].length)
            ? undefined
            : { source: i, clause: j, offset: match.index };
      }
    }
    return undefined;
  }
  // In "第三人称，贴着某人" the second clause narrows the first. A
  // character simply following someone is not a choice of narrator.
  function viewpoint(): 'first' | 'close' | undefined {
    for (const parts of signals) {
      for (let j = parts.length - 1; j >= 0; j--) {
        const part = parts[j];
        const matches = Array.from(
          part.matchAll(/第一人称|限知|单一视角|贴身视角|内聚焦|全知|上帝视角|第二人称|第三人称/gu)
        );
        for (const match of matches.reverse()) {
          const off = denied(part, match.index, match[0].length);
          if (/全知|上帝视角|第二人称|第三人称/u.test(match[0])) {
            if (off) continue;
            if (match[0] === '第三人称') {
              if (/限知|贴身视角|单一视角|内聚焦/u.test(part)) continue;
              const detail = part.slice(match.index + match[0].length)
                .replace(/^(?:叙述|叙事|视角|来写)?[：:、\s]*/u, '') || parts[j + 1] || '';
              if (/^(?:视角|镜头|叙述)?(?:只|始终|紧)?(?:贴着|紧贴|跟着|跟随)[\p{L}]/u.test(detail))
                return 'close';
            }
            return;
          }
          if (off) return;
          return match[0] === '第一人称' ? 'first' : 'close';
        }
      }
    }
  }
  return { rank, viewpoint };
}
