import { expect, it } from 'vitest';
import { editorQuestion, quickRead } from '../electron/main/agents/quick-read';

const quote = '定位句。';
const content = '# 第一章 标题\n\n前句。\n<!-- 隐藏句。 -->\n定位句。后句。\n重复。重复。';
const check = (evidence: string, changes = {}, editable = quote, sources: string[] = []) => {
  const issue = {
    kind: 'continuity',
    quote,
    evidence,
    impact: '影响',
    cause: '成因',
    direction: '方向',
    ...changes,
  };
  return quickRead({ content, editable, sources, notes: sources.join('\n') }).parse(
    JSON.stringify({ reading: '感受', keep: '前句。', why: '理由', issues: [issue] })
  );
};

it.each(['前句。', '后句。'])('选段之外的本章可见原句可作旁证 %s', (evidence) => {
  const result = check(evidence);
  expect(result.accepted).toBe(1);
  expect(result.request).toContain('旁证 · ' + evidence);
});
it.each(['', quote, '定位', '句。后句。', '重复。', '隐藏句。', '标题', '不存在。'])(
  '旁证不唯一、重叠、非正文或不存在时仅提示作者 %s',
  (evidence) => {
    const result = check(evidence);
    expect(result.accepted).toBe(0);
    expect(result.request).toBe('');
    expect(result.explanation).toContain('留给作者');
  }
);
it('原稿含有相同定位句时仍不可自证，可用确实只在附带资料里的旁证', () => {
  expect(check(quote, {}, quote, [quote]).accepted).toBe(0);
  expect(check('附带句。', {}, quote, ['附带句。']).accepted).toBe(1);
  expect(check('附带句。', {}, quote, ['<!--附带句。-->']).accepted).toBe(0);
});
it('截断的选段不能让隐藏内容或题目变成可修改正文', () => {
  for (const invisible of ['隐藏句。', '标题', '脱离原稿。']) {
    expect(check('', { kind: 'reading', quote: invisible }, invisible).accepted).toBe(0);
  }
});
it('证据成立也不把不确定的意见变成自动修订，普通阅读意见无需佐证', () => {
  expect(check('前句。', { kind: 'uncertain' }).accepted).toBe(0);
  expect(check('', { kind: 'reading' }).accepted).toBe(1);
});

it('开篇试读不预告创作安排，编辑核对人物动机，二者都可以没有修改建议', () => {
  const page = { content, editable: quote, sources: [] };
  const cold = quickRead(page);
  const edit = quickRead({ ...page, notes: '委托中的变化' });
  expect(cold.prompt).not.toContain('委托中的变化');
  expect(cold.prompt).not.toContain(editorQuestion);
  expect(edit.prompt).toContain('委托中的变化');
  expect(edit.prompt).toContain(editorQuestion);
  for (const session of [cold, edit]) {
    expect(session.prompt).toContain('issues 留空');
    const receipt = session.parse(JSON.stringify({ reading: '感受', keep: quote, why: '理由', issues: [] }));
    expect(receipt.request).toBe('');
    expect(receipt.total).toBe(0);
  }
});
