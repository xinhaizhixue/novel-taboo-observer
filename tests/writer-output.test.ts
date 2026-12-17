import { it, expect } from 'vitest';
import {
  outputInstructions,
  outputSchema,
  prepareWriting,
  writingFormat,
} from '../electron/main/agents/writer-output';
import { hashText } from '../electron/main/utils';
import type { AgentRunRequest, WritingMode } from '../src/shared/types';
const path = 'manuscript/第1章.md';
const content = '# 标题\r\n\r\n先前有重复。\r\n　重复。\r\n后面。';
const hash = hashText(content);
const targets = new Map([[path, { path, content, hash, size: 1, modifiedAt: '' }]]);
const start = content.indexOf('　');
const quote = '　重复。\r\n';
const passage = { filePath: path, start, end: start + quote.length, quote, hash };
const input: AgentRunRequest = {
  adapterId: 'codex',
  scope: [path],
  role: 'writer',
  mode: 'continue',
  objective: '测试',
  completionCriteria: [],
};
const write = (text: string) => JSON.stringify({ action: 'write', text });
it('单一追加无需填写路径、附加理由和记忆。程序定位并保留旧换行', () => {
  const prompt = outputInstructions(input);
  expect(prompt).not.toMatch(/replacement|original|notes|files|路径/);
  expect(outputSchema(input).required).toEqual(['action', 'text']);
  expect(prepareWriting(input, targets, write('再写\n下一行。')).edits[0]).toMatchObject({
    path,
    before: content,
    hash,
    after: content + '\r\n\r\n再写\r\n下一行。',
  });
});
it.each(['polish', 'dialogue', 'compress', 'expand', 'rewrite', 'revise'] as WritingMode[])(
  '选段 %s 只替换选中实例，保留外部换行、缩进和作者保护句',
  (mode) => {
    const request = {
      ...input,
      mode,
      passage,
      keepPassages: [{ ...passage, quote: '　重复', end: start + 3 }],
    };
    expect(writingFormat(request)).toBe('passage');
    expect(prepareWriting(request, targets, write('重复的。')).edits[0].after).toBe(
      content.replace('　重复。', '　重复的。')
    );
    expect(() => prepareWriting(request, targets, write('抹掉。'))).toThrow();
    expect(() =>
      prepareWriting({ ...request, passage: { ...passage, hash: 'old' } }, targets, write('重复的。'))
    ).toThrow();
  }
);
it('保留和询问均无正文操作，不能把保留用于追加', () => {
  const keep = JSON.stringify({ action: 'keep', text: '声音合适' });
  expect(prepareWriting({ ...input, mode: 'polish', passage }, targets, keep)).toMatchObject({
    edits: [],
    advice: 'kept',
  });
  expect(prepareWriting(input, targets, JSON.stringify({ action: 'ask', text: '不确定' }))).toMatchObject({
    edits: [],
    advice: 'needs-input',
  });
  expect(() => prepareWriting(input, targets, keep)).toThrow();
});
it('异常回复、重新指定文件、夹带控制信息不能写入', () => {
  for (const message of [
    '无结构',
    '正文前言' + write('新'),
    write(''),
    write('# 再起一章\n私加正文'),
    write('<!--a-->插入'),
    write('a\0b'),
    JSON.stringify({ action: 'write', text: '改', path: '其他' }),
    JSON.stringify({ files: [], summary: '旧协议' }),
  ]) {
    expect(() => prepareWriting(input, targets, message)).toThrow();
  }
});
it('多章、整章非定点改稿和资料员保留逐条编辑校验', () => {
  for (const request of [
    { ...input, writePaths: [path, 'more'] },
    { ...input, mode: 'polish' as const },
    { ...input, role: 'researcher' as const },
  ]) {
    expect(writingFormat(request)).toBe('edits');
    expect(outputSchema(request).required).toContain('files');
  }
});
