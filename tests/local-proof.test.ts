import { expect, it } from 'vitest';
import { proofHints } from '../src/shared/proofreading';
import { cleanChapter } from '../src/shared/submission';
import { firstModelMarker, modelMarkers } from '../src/shared/model-markers';

it('残留封口、格式诊断和结束标记连续出现才提示，按原文定位多处，不替作者删字', () => {
  const one = '}] (Invalid JSON in output)  [END]';
  const two = ']]}\nJSON parse error. [DONE]';
  const text = '第一章\r\n\r\n“𠮷。”' + one + '  {\r\n' + two + '\n后记 [im_end]';
  const match = firstModelMarker(text)!;
  expect(match.index).toBe(text.indexOf(one));
  expect(match[0]).toBe(one);
  expect([...modelMarkers(text)].sort()).toEqual([one, two, '[im_end]'].sort());
  const [hint] = proofHints(text);
  expect(text.slice(hint.start, hint.end)).toBe(one);
  expect(cleanChapter(text).text).toContain(one);
  for (const prose of ['“invalid JSON。”她说。 [END]', '[{"x":0}] [END]', ']]} JSON parse error',
    '“Invalid JSON.”\n}] [EOF]', '}} (broken JSON)\n她合上书。\n[END]', '}} malformed JSON ' + '字'.repeat(180) + '[END]'])
    expect(firstModelMarker(prose)).toBeFalsy();
});

it('无尖括号的交稿自检同时出现身份与答复说明时提示，普通英文仍是正文', () => {
  const cue = 'I am a model in the analysis channel';
  const tail = 'Check the word count. ' + cue + '. Final answer only.';
  const old = '“回来了。”' + tail;
  const [h] = proofHints(old);
  expect(old.slice(h.start, h.end)).toBe(cue);
  expect(cleanChapter(old).warnings.join()).toContain('模型控制标记');
  expect(firstModelMarker(old + ' [im_end]')?.[0]).toBe(cue);
  expect([...modelMarkers(old + ' [im_end]')].sort()).toEqual([cue,'[im_end]'].sort());
  for (const text of [cue, '“The final answer is up to you.”', 'I am a model in a fashion show. Final answer.',
    'The model in analysis class gave his final answer.', '字数已够。频道切换到了英文。',
    'Final answer.\n' + cue, 'Final answer. ' + '好'.repeat(520) + cue])
    expect(firstModelMarker(text)).toBeFalsy();
});

it.each(['</think>', '<|return|>', 'analysis channel invalid'])('交稿前在原稿中准确指出 %s，保留相邻文字', (token) => {
  const text = '第一章\r\n\r\n　“𠮷。”' + token + '其他文字。';
  const [hint] = proofHints(text);
  expect(hint.reason).toContain('模型控制标记');
  expect(hint.quote).toBe(token);
  expect(text.slice(hint.start, hint.end)).toBe(token);
  const result = cleanChapter(text);
  expect(result.text).toContain('其他文字。');
  expect(result.warnings.filter(w => w.includes('模型控制标记'))).toHaveLength(1);
  const note = '第一章\n\n测试。<!-- ' + token + ' -->';
  expect(proofHints(note)).toEqual([]);
  expect(cleanChapter(note).warnings).toEqual([]);
});

it('写到一半不催补引号。交稿核对双引号和成组直角引号，正确换段、引号内引号与英文撇号不报', () => {
  const text = '“第一行\r\n　“第二行「注记『子项』」。好。”\r\nDon’t';
  expect(proofHints(text, 'submission')).toEqual([]);
  for (const value of ['“进度未完', '𠮷。「示例', '『字段']) {
    expect(proofHints(value)).toEqual([]);
    const [hint] = proofHints(value, 'submission');
    expect(hint.reason).toContain('未闭合');
    expect(value.slice(hint.start, hint.end)).toBe(hint.quote);
    expect(cleanChapter('第一章\n\n' + value).warnings.join('')).toContain('未闭合');
  }
  expect(proofHints('」」')).toHaveLength(1);
  expect(proofHints('录入。”')[0].reason).toContain('后引号');
});
it('不检查注释或示例代码的引号，提示中的位置来自原稿。遇到生僻字或表情不截掉字的一半', () => {
  const text = '<!-- “🚤 -->\r\n~~~\r\n『代码\r\n~~~\r\n𠮷' + '字'.repeat(19) + '”' + '例'.repeat(19) + '🍊';
  const result = proofHints(text, 'submission');
  expect(result).toHaveLength(1);
  const [row] = result;
  expect(row.quote).toBe('𠮷' + '字'.repeat(19) + '”' + '例'.repeat(19) + '🍊');
  expect(row.quote).toBe(text.slice(row.start, row.end));
  expect(proofHints('<!--\n“例\n-->', 'submission')).toEqual([]);
});
it('精确定位连续长句和相隔数段的复现，短对白和短重复不作批改，留住两处原句', () => {
  const sentence = '以插件编号为准的示例检查文字'.repeat(2) + '。';
  for (const text of ['案例。' + sentence + sentence, [sentence, '短句。', '短句。', sentence].join('\r\n')]) {
    const result = proofHints(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      quote: sentence,
      start: text.lastIndexOf(sentence),
      previous: { quote: sentence, start: text.indexOf(sentence) },
    });
  }
  expect(proofHints('快！快！\n“是。”\n“是。”\n“是。”')).toEqual([]);
  expect(proofHints(sentence + '\n' + '小标题。\n'.repeat(7) + sentence)).toEqual([]);
});
it('畸形长稿只给有限条提醒。明显合并标记优先，不被成片重复埋掉', () => {
  expect(proofHints('“'.repeat(10000) + '”'.repeat(10000), 'submission')).toEqual([]);
  const lots = '“'.repeat(10000) + '”'.repeat(9998);
  expect(proofHints(lots, 'submission')).toHaveLength(2);
  const text = '重复原文用于校对检查重复原文用于校对检查。\n'.repeat(300) + '<<<<<<< HEAD';
  const results = proofHints(text);
  expect(results).toHaveLength(6);
  expect(results.at(-1)?.reason).toContain('合并');
});
