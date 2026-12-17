// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkdownPreview } from '../src/components/Editor';
function preview(content: string) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<MarkdownPreview content={content} />);
  return host;
}
it('粘贴的章节只有一个换行时按行识别标题，正文与资料列表不被放大', () => {
  const h = preview(
    '# 第一章 雾\r\n窗外没有人。\r\n母亲没应声。\r\n## 手记\r\n- 头一封\r\n- 第二封\r\n\r\n过了两天。\r\n### 下一节'
  );
  expect(h.querySelector('h1')?.textContent).toBe('第一章 雾');
  expect(h.querySelector('h2')?.textContent).toBe('手记');
  expect(h.querySelector('h3')?.textContent).toBe('下一节');
  expect(h.querySelectorAll('li')).toHaveLength(2);
  expect(h.querySelector('p')?.textContent).toContain('窗外没有人。');
  expect(h.querySelectorAll('p')).toHaveLength(2);
});
it('预览只展示读者可见内容，保留中文空格、空行和原文字面标记', () => {
  const h = preview(
    '<!--暂存灵感-->\n# 车站\n\n　　雨<!--暗号\n稍后提及-->停了。\n手中有<一封信>。  \n\n下一站。\n<!--结局没想好'
  );
  expect(h.textContent).not.toMatch(/暂存|暗号|稍后|结局|<!--/);
  expect(h.querySelector('p')!.textContent).toContain('　　雨停了。');
  expect(h.textContent).toContain('手中有<一封信>。');
  expect(h.querySelectorAll('p')).toHaveLength(2);
});
it('只写章题和备忘时不把灵感当作已有正文', () => {
  const h = preview('# 新章\n\n<!-- 作者备忘 -->');
  expect(h.querySelectorAll('p')).toHaveLength(0);
  expect(h.querySelector('h1')?.textContent).toBe('新章');
});

it('一万行正文保持换行，行数不增加渲染节点数', () => {
  const lines = Array.from({ length: 10000 }, (_, i) => '第' + i + '封信。').join('\n');
  const h = preview('# 来信\n' + lines);
  expect(h.querySelector('p')?.textContent).toBe(lines);
  expect(h.querySelector('p')?.childNodes.length).toBe(1);
  expect(h.querySelector('article')?.tabIndex).toBe(0);
});
