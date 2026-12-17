import { it, expect } from 'vitest';
import { intentChoice } from '../src/shared/intent-choice';
import { taskPrompt } from '../electron/main/agents/prompts';

it.each([
  '按这本书原有的风格继续写。',
  '“帮我看看哪里有问题。”她说。',
  '别润色，继续写。',
  '别重写前面。',
  '“这一章只想解决两处。”她放下笔。',
  '别改这两处，接着写。',
  '改一点点也不行，继续写。',
  '我想推演三种可能，但今天请照旧。',
  '',
])('不擅自换写法 %s', (text) => expect(intentChoice(text)).toBeUndefined());
it.each([
  ['保留这几个细节，重写其他内容。', 'rewrite'],
  ['压缩一半', 'compress'],
  ['这一章只想解决两处。其他尽量不动。', 'revise'],
  ['只改这两个问题', 'revise'],
  ['请帮我润色这部分', 'polish'],
  ['试试，扩写这段', 'expand'],
])('可选的写法捷径 %s', (text, mode) => expect(intentChoice(text)).toEqual({ role: 'writer', mode }));
it('明确想看几种开篇，路线中呈现试写段落而非只有规划', () => {
  const base = { role: 'architect' as const, adapterId: 'codex' as const, scope: [], completionCriteria: [] };
  expect(taskPrompt({ ...base, objective: '帮我尝试几种不同的开篇。' })).toContain('试写一段真正的小说开头');
  expect(taskPrompt({ ...base, objective: '想几种发展方向。' })).not.toContain('试写一段真正的小说开头');
});
it.each([
  '不用比较两版，接着写',
  '“这次修改有变好吗？”他问。',
  '别加强感情',
  '这里情绪太平淡，请接着写她进门。',
])('不误读上下文和否定 %s', (text) => expect(intentChoice(text)).toBeUndefined());

import { threadLimit } from '../src/shared/intent-choice';
it.each([
  ['帮我检查前五十章有没有遗漏的伏笔。', 50],
  ['核对前５０章的承诺', 50],
  ['请梳理前一百二十三回的暗线', 123],
  ['帮我查前0章伏笔', undefined],
  ['“查前五十章伏笔。”他问。', undefined],
  ['检查前十章伏笔，还是检查前二十章？', undefined],
  ['不用检查前十章的伏笔', undefined],
  ['查看前两章时间线', undefined],
])('只将明确章节范围用作本地线索筛选 %s', (text, n) => expect(threadLimit(text)).toBe(n));
