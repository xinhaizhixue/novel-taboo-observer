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
      !targets || targets.size!==1 || !target || hasDraftedChapter(target.content))
    throw Error('分次写作只能用于单独续写一个空章。');
  if (!save) throw Error('无法为前段保留本地历史，未开始分次写作。');
  return {
    prompt(context:string) {
      return [taskPrompt(input),context,outputInstructions(input),
        '作者选择分两次交一份完整初稿。这次只交前面约四成，写到一个自然的停顿处。余下的下一次接着写。篇幅按两段合计，不必为分段提前收尾。'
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
