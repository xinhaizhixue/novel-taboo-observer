import { it, expect } from 'vitest';
import { UnsentText } from '../src/lib/unsent-text';
import { writingRequest } from '../src/shared/ideas';
import type { ContextPack, ProjectFile } from '../src/shared/types';

const path = 'manuscript/a.md';
it('从讨论带到写作页后可以用原章身份找回整份原话，重复带入不复制，实际发送才清理', () => {
  const book = new UnsentText(), reopen = new UnsentText(), moved = 'manuscript/b.md';
  const text = writingRequest('不急着开门', '这一次保留那句话。');
  book.retain([{path} as ProjectFile], { [path]: 'one' });
  const row = book.fromDiscussion(path, text);
  expect(book.fromDiscussion(path, text)).toBe(row);
  expect(book.savedRows()).toEqual([{target:'one', text, role:'writer', mode:'continue', kind:'intent'}]);
  reopen.retain([{path:moved} as ProjectFile], { [moved]: 'one' });
  reopen.recover(book.savedRows());
  const found = reopen.snapshot()[0];
  expect(found).toMatchObject({path:moved, text});
  reopen.onSubmission(path, 'writer', found)();
  expect(reopen.snapshot()).toEqual([found]);
  reopen.onSubmission(moved, 'writer', found)();
  expect(reopen.snapshot()).toEqual([]);
});
it('带去通读的试笔不能与同文的续写要求混用，恢复仍保留独立任务', () => {
  const book = new UnsentText();
  const next = book.fromDiscussion(path, '问问写手');
  const again = book.fromDiscussion(path, next.text, 'reread');
  expect(again.mode).toBe('reread');
  expect(book.fromDiscussion(path, next.text, 'reread')).toBe(again);
  expect(book.snapshot()).toEqual([again, next]);
});
it('带入讨论不静默挤掉已有的手填文字，超长时不带入', () => {
  const book = new UnsentText();
  expect(()=>book.fromDiscussion(path,'字'.repeat(200001))).toThrow(/20 万/);
  for (let i=0; i<24; i++) book.fromDiscussion(path, '第'+i+'场');
  const before = book.snapshot();
  expect(()=>book.fromDiscussion(path,'另一场')).toThrow(/24/);
  expect(book.snapshot()).toBe(before);
  expect(book.fromDiscussion(path,'第0场')).toBe(before[23]);
});
const ask = { path, kind: 'intent', text: '帮我收短', role: 'writer', mode: 'compress' } as const;
const note = { path, kind: 'note', text: ' 保留这句。 ', role: 'writer' } as const;
const items = [{ id: 'n1', kind: 'author-note', content: '保留这句。', included: true }];
it('发送时只移出实际采用的那份文字，迟到的回执不清理新的创作意图和未加入的补充', () => {
  const all = new UnsentText();
  const intent = all.edit(undefined, ask);
  all.stage(all.edit(undefined, note)!, 'n1');
  all.stage(all.edit(undefined, note)!, 'n2');
  const newNote = all.edit(undefined, note);
  const sent = all.onSubmission(path, 'writer', intent, {
    items: [...items, { ...items[0], id: 'n2', included: false }],
  } as ContextPack);
  expect(all.snapshot()).toHaveLength(4);
  const newer = all.edit(intent, { ...ask, text: '新意图' });
  sent();
  expect(all.snapshot()).toEqual([newer, newNote, expect.objectContaining({ noteId: 'n2' })]);
  expect(all.snapshot().some((row) => row.noteId === 'n1')).toBe(false);
});
it('换部、换副本使用独立存储，改名沿用文字，删除后即使同名重建也不恢复', () => {
  const one = new UnsentText(),
    other = new UnsentText();
  const renamed = 'manuscript/b.md';
  const file = { path: renamed } as ProjectFile;
  one.edit(undefined, ask);
  one.edit(undefined, { ...ask, path: renamed, text: '同名旧目标' });
  one.followMove(path, renamed);
  one.retain([file]);
  expect(one.snapshot()).toEqual([expect.objectContaining({ ...ask, path: renamed })]);
  expect(other.snapshot()).toHaveLength(0);
  one.retain([]);
  one.retain([file]);
  expect(one.snapshot()).toHaveLength(0);
});
it('输入、主动清空和放弃只影响本人这一份，保留最近 24 份', () => {
  const all = new UnsentText();
  const first = all.edit(undefined, ask);
  all.edit(first, { ...ask, text: '' });
  expect(all.snapshot()).toHaveLength(0);
  for (let i = 1; i <= 25; i++) all.edit(undefined, { ...ask, text: String(i) });
  expect(all.snapshot()).toHaveLength(24);
  expect(all.snapshot().at(-1)?.text).toBe('2');
  const before = all.snapshot()[0];
  all.edit(before, { ...ask, text: '今天' });
  all.drop(before);
  expect(all.snapshot()[0].text).toBe('今天');
});

it.each(['manuscript', 'planning', 'research'])(
  '工作台内 %s 改名两次，文字随原件走，同名新文档没有旧提问',
  (folder) => {
    const store = new UnsentText();
    const from = folder + '/旧名.md',
      to = folder + '/新名.md',
      last = folder + '/三.md';
    const files = (...rows: string[]) => rows.map((path) => ({ path } as ProjectFile));
    store.retain(files(from), {});
    store.edit(undefined, { ...ask, path: from });
    store.followMove(from, to);
    store.retain(files(to, from), { [to]: from, [from]: 'replaced' });
    expect(store.snapshot()).toEqual([expect.objectContaining({ path: to, text: ask.text })]);
    store.followMove(to, last);
    store.retain(files(to, from, last), { [last]: from, [to]: 'new', [from]: 'replaced' });
    expect(store.snapshot()).toEqual([expect.objectContaining({ path: last, text: ask.text })]);
  }
);
