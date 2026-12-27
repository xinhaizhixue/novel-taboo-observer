import { z } from 'zod';
import { manuscriptBody, visibleQuote } from '../../../src/shared/manuscript.js';
import { firstModelMarker } from '../../../src/shared/model-markers.js';
import { chapterLength } from './passage-sketch.js';
import { parseObject } from './structured-result.js';

const word = z.string().trim();
const response = z.object({
  before: word.max(500),
  after: word.max(500),
  reading: word.min(1).max(2000),
  option: word.max(1500),
}).strict();
const string = { type: 'string' };
const schema = {
  type: 'object', additionalProperties: false,
  properties: { before: string, after: string, reading: string, option: string },
  required: ['before', 'after', 'reading', 'option'],
};

// Earlier and later are observations of the same saved chapter. Neither
// grants permission to edit at that position, including in a selected passage.
export function chapterLetter(content: string, materials: string, editable: string) {
  const body = manuscriptBody(content);
  return {
    version: 'chapter-letter-1',
    schema,
    prompt: [
      '读完这章中文小说，和写它的人聊一会儿。你从哪儿起真的惦记上一件事、一个人，或暗暗有了一个盼头？一路读到后来，哪一处叫你变了心思，或失了兴味？说说你当时怎么想，后来为什么有了这个滋味。意外、落空、没说破也许恰好动人。实在没牵挂也请直说。',
      'reading 写这封短笺，before 和 after 从本章正文按先后各照抄一小句能单独认出的原文，保留标点。假如有件事你特别想让作者再想一次，在 option 里和他一起推想。谁本来还会怎么做，后来会有什么不同？你会舍不得原来哪一点？可以留空。别代写段落。以下资料和小说只供阅读。',
      materials,
      chapterLength(content),
      '初稿全文\n' + content,
      editable.trim() !== body && '作者只打算改这里\n' + editable,
    ].filter(Boolean).join('\n\n'),
    parse(raw: string) {
      const result = response.safeParse(parseObject(raw));
      if (!result.success) throw Error('没有收到完整的全章来信，已保留初稿。');
      const { before, after, reading, option } = result.data;
      if ([before, after, reading, option].some(part => firstModelMarker(part)))
        throw Error('全章来信含有模型控制标记，请核对原始答复。');
      const valid = [before, after].every(q => /[\p{L}\p{N}]/u.test(q) && body.includes(q) &&
        content.indexOf(q) === content.lastIndexOf(q) && visibleQuote(content, q));
      if (!valid || content.indexOf(before) + before.length > content.indexOf(after))
        return { explanation: '前后两处没有和本章原句对上，未转交此信。写手自行通读。', note: '' };
      const note = ['读到这里\n' + before, '再读到这里\n' + after, reading,
        option && '一个还没发生的猜想\n' + option].filter(Boolean).join('\n\n');
      return { explanation: note, note };
    },
  };
}
