import { STORY_GROUPS } from './story.js';
import { awareness, perspective } from './story-awareness.js';
import type { StoryDraft } from './types.js';

export interface StudyMemory extends StoryDraft {
  chapter: number;
  quote: string;
}

/** Optional author-supplied memory in an isolated trial. Preserve the same
 * input for ordinary reading and for the real notebook evidence checks. */
export function memoryNotes(raw: string[] | undefined, history: string[]) {
  if (!raw) return [];
  if (raw.length > 12) throw Error('本次原句记录最多十二条。');
  return raw.map((value): StudyMemory => {
    const [header, quote, statement, ...rest] = value.split('\n').map((t) => t.trim());
    const fields = header.split('｜').map((t) => t.trim());
    const [number, group, subject, when, knownBy, unknownTo] = fields;
    const category = Object.entries(STORY_GROUPS).find(([, name]) => name === group)?.[0] as
      | StoryDraft['category']
      | undefined;
    const chapter = Number(number);
    const content = history[chapter - 1];
    if (
      !Number.isInteger(chapter) ||
      chapter <= 0 ||
      !content ||
      !category ||
      !subject ||
      subject.length > 150 ||
      fields.length > 6 ||
      !quote ||
      !statement ||
      quote.length > 1000 ||
      statement.length > 500 ||
      rest.length ||
      (when?.length ?? 0) > 200 ||
      !content.includes(quote) ||
      content.indexOf(quote) !== content.lastIndexOf(quote)
    )
      throw Error('请核对原句记录的前文序号、分类、对象、原句和说明。原句须在对应前文逐字唯一。');
    return {
      chapter,
      quote,
      statement,
      subject,
      category,
      when: when || undefined,
      ...awareness({ knownBy, unknownTo }),
    };
  });
}
export function readingNotes(raw: string[] | undefined, history: string[]) {
  return memoryNotes(raw, history).map((note) =>
    [
      '作者确认 · 前文 ' + note.chapter + ' · ' + STORY_GROUPS[note.category] + ' · ' + note.subject,
      note.when && '故事时间 · ' + note.when,
      note.statement,
      perspective(note),
      '原句「' + note.quote + '」',
    ]
      .filter(Boolean)
      .join('\n')
  );
}
