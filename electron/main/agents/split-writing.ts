import { hanCharacters, hasDraftedChapter } from '../../../src/shared/manuscript.js';
import type { AgentRunRequest, FileReadResult } from '../../../src/shared/types.js';
import { hashText } from '../utils.js';
import type { FileDelivery } from './delivery.js';
import { taskPrompt } from './prompts.js';
import { parseObject } from './structured-result.js';
import { outputInstructions, prepareWriting, writingFormat } from './writer-output.js';
import { firstPartOf, withFirstPart } from './writer-variant.js';

/** Normal author flow. Neither the request nor an old task may supply text
 * as a pre-approved first part. Both calls share this turn's material. */
export function splitWriting(input:AgentRunRequest, targets:Map<string,FileReadResult>|undefined,
  save?: (edit:FileDelivery)=>Promise<void>) {
  if (!input.twoPart) return;
  const path = input.writePaths?.[0];
  const target = path && targets?.get(path);
  if (input.twoPart!==true || input.adapterId!=='codex' || writingFormat(input)!=='append' ||
      input.compareRevision || input.keepPassages?.length || firstPartOf(input) ||
      !targets || targets.size!==1 || !target)
    throw Error('分次写作只能用于单独续写一章。');
  const continuing = input.twoPartFromHash !== undefined;
  if (continuing) {
    if (input.twoPartFromHash !== target.hash || !hasDraftedChapter(target.content) ||
      !input.contextPack?.items.some(item => item.kind === 'current-buffer' && item.included &&
        !item.truncated && item.source === target.path && item.hash === target.hash && item.content === target.content))
      throw Error('未读到本次选定的完整原稿，请重新核对保存稿。材料里只有章尾时，请取消分次接写。');
  } else if (hasDraftedChapter(target.content)) {
    throw Error('这次按空章准备，章内已有正文。请重新选择是否分两次接写。');
  }
  if (!save) throw Error('无法为前段保留本地历史，未开始分次写作。');
  return {
    prompt(context:string) {
      return [taskPrompt(input),context,outputInstructions(input),
        continuing
          ? '这是已有原稿的接写。本次新增的内容分两段交，这次只交前面约四成，紧接原稿写到自然的停顿处。下一次再写完。全章篇幅包含原稿，新增篇幅按两段合计。'
          : '作者选择分两次交一份完整初稿。这次只交前面约四成，写到一个自然的停顿处。余下的下一次接着写。篇幅按两段合计，不必为分段提前收尾。'
      ].filter(Boolean).join('\n\n');
    },
    async hold(message:string, prompt:string) {
      // Reuse the normal validation for comments, duplicate titles and edits.
      const result = prepareWriting(input, targets, message);
      if (result.advice) return;
      const [edit] = result.edits;
      const text = (parseObject(message) as { text:string }).text.trim();
      if (result.edits.length!==1 || edit.path!==target.path || edit.hash!==target.hash)
        throw Error('前段与当前章节不一致，原稿未动。');
      const continuation = withFirstPart(input,text);
      await save(edit);
      return {continuation, saved:{hash:hashText(edit.after),han:hanCharacters(text),promptHash:hashText(prompt)}};
    },
  };
}
