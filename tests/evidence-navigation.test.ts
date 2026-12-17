import { expect, it } from 'vitest';
import {
  moveEvidenceReturn,
  commentLocation,
  locateEvidence,
  evidenceTarget,
} from '../src/lib/evidence-navigation';
import { readingFixture } from './reading-fixture';

const path = 'manuscript/1.md',
  quote = '他先停下来。';
const report = readingFixture([path], 'h', quote);
const target = evidenceTarget(report, 'start', { filePath: path, quote })!;
const content = '🪷\r\n' + quote + '她才跑。';
const buffer = { path, diskHash: 'h', content, savedContent: content };
it('使用未规范化的 UTF-16 原文定位，拒绝错书、变稿和重复引句', () => {
  expect(locateEvidence(target, buffer)).toEqual({ path, quote, start: 4, end: 4 + quote.length });
  for (const item of [
    { path: 'manuscript/2.md' },
    { content: content + 'x' },
    { diskHash: 'x' },
    { content: quote + quote, savedContent: quote + quote },
  ])
    expect(() => locateEvidence(target, { ...buffer, ...item })).toThrow();
  const repeated = { ...buffer, content: quote + quote, savedContent: quote + quote };
  expect(locateEvidence({ ...target, start: quote.length }, repeated).start).toBe(quote.length);
  expect(() => locateEvidence({ ...target, start: 1 }, repeated)).toThrow();
});
it('历史判断、句子为空或引用未送审章节时不创建跳转', () => {
  expect(evidenceTarget({ ...report, stale: true }, 'p', { filePath: path, quote })).toBeUndefined();
  expect(evidenceTarget(report, 'p', { filePath: 'unknown', quote })).toBeUndefined();
  expect(evidenceTarget(report, 'p', { filePath: path, quote: '  ' })).toBeUndefined();
});

const left = '天黑时才跑完了那段路。',
  right = '她在门前站了几秒，才把伞合起来。';
const anchor = {
  filePath: path,
  snapshotId: 'id',
  snapshotHash: 'h',
  quote,
  prefix: left,
  suffix: right,
  start: left.length,
  end: left.length + quote.length,
};
it('改稿后只比较两侧唯一原文之间的段落，删除原句也不会跑去另一处选中同句', () => {
  for (const word of ['他也跑了起来。', '']) {
    const draft = left + word + right + quote;
    const where = commentLocation(anchor, { ...buffer, content: draft });
    expect(where.comparison?.message).toContain('未保存');
    expect(where.comparison?.text).toBe(word);
    expect(where.location).toMatchObject({
      caretOnly: true,
      start: left.length,
      end: left.length + word.length,
      quote: word,
    });
  }
  const saved = left + '他也跑了起来。' + right;
  expect(
    commentLocation(anchor, { ...buffer, content: saved, savedContent: saved, diskHash: 'v2' }).comparison
      ?.message
  ).not.toContain('未保存');
});
it('旧判断只供对照，重复句、选字、冲突和串章不会定位，原版有精确偏移可以选中', () => {
  const repeated = (left + quote + right).repeat(2);
  const saved = { ...buffer, content: repeated, savedContent: repeated };
  expect(commentLocation(anchor, saved).location).toMatchObject({
    caretOnly: false,
    start: left.length,
    quote,
  });
  for (const diff of [
    { path: 'manuscript/2.md' },
    { diskHash: 'other' },
    { composing: true },
    { conflict: { diskContent: '', actualHash: 'other' } },
  ])
    expect(commentLocation(anchor, { ...saved, ...diff }).location).toBeUndefined();
  const shifted = { ...saved, content: '往前。' + left + quote + right };
  expect(commentLocation(anchor, shifted).location).toMatchObject({ caretOnly: true, start: left.length + 3 });
  expect(commentLocation({ ...anchor, start: -1 }, saved).location).toBeUndefined();
});

it('移动引文章或主章后仍从正确的文件回到报告，不借用空出的旧文件名', () => {
  const initial = {
    reportId: 'read',
    point: 'quote',
    filePath: 'first',
    browser: { file: 'second', chapterOnly: true, size: 2, scope: 'sequence' as const, query: '桥上' },
  };
  expect(moveEvidenceReturn({ ...initial, editorPath: 'third' }, 'third', 'moved')).toMatchObject({
    editorPath: 'moved',
    filePath: 'first',
    browser: { file: 'second' },
  });
  const quote = moveEvidenceReturn(initial, 'first', 'new-first')!;
  expect(quote).toEqual({ ...initial, filePath: 'new-first' });
  const chapter = moveEvidenceReturn(quote, 'second', 'new-second')!;
  expect(chapter).toEqual({ ...quote, browser: { ...initial.browser, file: 'new-second' } });
  expect(moveEvidenceReturn(chapter, 'first', 'another')).toBe(chapter);
  expect(moveEvidenceReturn(undefined, 'second', 'third')).toBeUndefined();
  expect(moveEvidenceReturn({ ...initial, filePath: 'second' }, 'second', 'last')).toMatchObject({
    filePath: 'last',
    browser: { file: 'last' },
  });
  expect(initial.browser.file).toBe('second');
});

it('修改后只剩批注里还含原句，不把批注定位为新稿证据', () => {
  const newText = '<!--' + quote + '-->' + '新版本';
  const note = {
    filePath: path,
    quote,
    start: 0,
    end: quote.length,
    snapshotHash: 'old',
    snapshotId: 'before',
    prefix: '',
    suffix: '',
  };
  const current = { ...buffer, content: newText, savedContent: newText };
  expect(commentLocation(note, current).location).toBeUndefined();
  expect(
    commentLocation({ ...note, snapshotHash: 'h', start: 4, end: 4 + quote.length }, current).location
  ).toBeUndefined();
  expect(() => locateEvidence(target, current)).toThrow();
});

it('同声应答按独立话轮定位。保留原文件换行和前面的表情位置，不跳到批注、标签或较长词中', () => {
  const story = '🪷<!-- “好。” -->\r\n放好。“好。”她笑。\r\n　“好。”\r\n“好。”';
  const current = { ...buffer, content: story, savedContent: story };
  const turns = [{ quote: '好。' }, { quote: '“好。”' }];
  const locations = turns.map((turn, index) =>
    locateEvidence({ ...target, ...turn, speech: { turns, index } }, current)
  );
  expect(locations.map((x) => x.start)).toEqual([story.indexOf('　“好。”') + 2, story.lastIndexOf('“好。”')]);
  expect(locations.map((x) => story.slice(x.start, x.end))).toEqual(turns.map((t) => t.quote));
  expect(() =>
    locateEvidence({ ...target, ...turns[0], speech: { turns: [turns[0]], index: 0 } }, current)
  ).toThrow(/多次/);
});
it('夹在动作里的应答能排除叙述的同字，两次都是相同说法时必须有充足的记录才能跳转', () => {
  const story = '他开好门，摆摆手说：“好”。';
  const current = { ...buffer, content: story, savedContent: story };
  const spoken = { ...target, quote: '好', speech: { turns: [{ quote: '好' }], index: 0 } };
  expect(locateEvidence(spoken, current).start).toBe(story.lastIndexOf('好'));
  const twice = story + story;
  expect(() => locateEvidence(spoken, { ...current, content: twice, savedContent: twice })).toThrow(/多次/);
  expect(() =>
    locateEvidence({ ...spoken, speech: { turns: [{ quote: '另一个字' }], index: 0 } }, current)
  ).toThrow();
});

it('旧稿意见可用上次复查原句作对照，不选中、不据此判新稿，变动中、重复和批注均不猜位置', () => {
  const proof = '他在树下停了下来。';
  const revised = '🪷\r\n' + proof + right;
  const version = { ...buffer, diskHash: 'v3', savedContent: revised, content: revised };
  const visit = commentLocation(anchor, version, proof);
  expect(visit.location).toMatchObject({ caretOnly: true, quote: proof, start: 4, end: 4 + proof.length });
  expect(visit.comparison?.message).toContain('上次复查');
  expect(visit.comparison?.message).toContain('仅供对照');
  for (const sample of [
    { content: '其他修改' + revised },
    { content: revised + proof, savedContent: revised + proof },
    { content: '<!--' + proof + '-->', savedContent: '<!--' + proof + '-->' },
    { path: 'manuscript/2.md' },
    { composing: true },
    { conflict: { diskContent: '改过', actualHash: 'v4' } },
  ])
    expect(commentLocation(anchor, { ...version, ...sample }, proof).location).toBeUndefined();
});
