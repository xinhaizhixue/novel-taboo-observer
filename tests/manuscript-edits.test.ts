import { afterEach, expect, it, vi } from 'vitest';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, mkdir, rm, readFile, copyFile, unlink, cp } from 'node:fs/promises';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import {
  excerptPositions,
  prosePositions,
  replaceProse,
  replacementIssue,
} from '../src/shared/manuscript-replace';
import { ManuscriptEdits } from '../electron/main/manuscript-edits';
import { ProjectService } from '../electron/main/project';
import { RecoveryStore } from '../electron/main/recovery';
import { recoveryLabel } from '../src/lib/recovery';
import * as utils from '../electron/main/utils';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const rule = { find: '青禾', replacement: '青和' };
const first = '# 第一章\r\n\r\n青禾问：“青禾？”\r\n<!-- 青禾 机密 -->\r\n';
const second = '青禾在楼上。\r有人喊她。';
async function fixture(series = false) {
  const base = await mkdtemp(path.join(tmpdir(), 'book-swap-'));
  roots.push(base);
  const root = path.join(base, 'book'),
    local = path.join(base, 'settings');
  const book = new ProjectService('edits');
  const state = await book.create({ root, title: '打字间', kind: series ? 'series' : 'novel' });
  const source = state.files.find((f) => f.category === 'manuscript')!.path;
  const another = path.posix.dirname(source) + '/第二卷/第一章.md';
  await mkdir(path.dirname(path.join(root, another)), { recursive: true });
  await writeFile(path.join(root, another), second);
  await writeFile(path.join(root, source), first);
  const recovery = new RecoveryStore(local, async () => DEFAULT_SETTINGS);
  const edits = new ManuscriptEdits(book, recovery, () => {});
  const text = async (file = source) => readFile(path.join(root, file), 'utf8');
  const apply = async (chosen = [0, 2]) =>
    edits.execute({ action: 'apply', id: (await edits.preview(rule)).id, chosen });
  return { book, root, local, base, recovery, edits, source, another, text, apply };
}

it.each(['', '   ', '\u0000', '\uD800', 'a\nb', '换\r行', 'a\u2029b', 'x'.repeat(129)])(
  '拒绝无效的一行文字 %j',
  (word) => {
    expect(replacementIssue({ ...rule, find: word })).toBeTruthy();
    expect(replacementIssue({ ...rule, replacement: word })).toBeTruthy();
  }
);
it('逐字匹配、左起不重叠，保留混合换行和增补汉字，跳过所有隐藏内容', () => {
  const content = '𠮷ＡA。青禾青禾青禾\r\n<!--青禾-->青禾\r尾巴\n<!--青禾';
  const starts = prosePositions(content, rule.find);
  expect(starts).toHaveLength(4);
  const excerpts = excerptPositions(content, rule.find, starts);
  expect(excerpts.map((item) => item.line)).toEqual([1, 1, 1, 2]);
  expect(excerpts[3]).toMatchObject({ left: '', right: '' });
  expect(excerpts[0].left).toBe('𠮷ＡA。');
  expect(replaceProse(content, { ...rule, replacement: '阿$&𠮷' }, [starts[1], starts[3]])).toBe(
    '𠮷ＡA。青禾阿$&𠮷青禾\r\n<!--青禾-->阿$&𠮷\r尾巴\n<!--青禾'
  );
  expect(prosePositions('哈哈哈', '哈哈')).toEqual([0]);
  expect(prosePositions('ＡA', 'A')).toEqual([1]);
  expect(() => replaceProse('哈哈哈', { find: '哈哈', replacement: '哈' }, [1])).toThrow(/位置/);
  expect(() => replaceProse('<!--青禾-->', rule, [4])).toThrow(/位置/);
  expect(() => replaceProse('<!青禾正文', { ...rule, replacement: '--' }, [2])).toThrow(/批注/);
  expect(() => prosePositions('好'.repeat(5001), '好')).toThrow(/缩小/);
});
it('预览不写磁盘，两个同名章独立选择，重启还能一次撤销，不动资料和批注', async () => {
  const { book, root, local, recovery, edits, source, another, text } = await fixture();
  const notes = 'planning/备忘.txt';
  await writeFile(path.join(root, notes), '青禾');
  const bad = 'manuscript/不可读.txt';
  await writeFile(path.join(root, bad), Buffer.from([0xff, 0xfe, 0xaa]));
  const review = await edits.preview(rule);
  expect(review.skipped).toEqual([bad]);
  expect(review.scanned).toBe(2);
  expect(review.chapters.map((c) => [c.path, c.hits.length])).toEqual([
    [source, 2],
    [another, 1],
  ]);
  expect(JSON.stringify(review)).not.toContain('机密');
  expect(await text()).toBe(first);
  expect(await edits.last()).toBeNull();
  const decision = { action: 'apply', id: review.id, chosen: [2, 0] } as const;
  const result = await edits.execute({ ...decision, chosen: [...decision.chosen] });
  expect(result.count).toBe(2);
  expect(result.undo!.paths).toEqual([source, another]);
  expect(await text()).toBe(first.replace('青禾', '青和'));
  expect(await text(another)).toBe(second.replace('青禾', '青和'));
  expect(await text(notes)).toBe('青禾');
  const repo = book.activeManifest.projectId;
  const copies = await recovery.list(repo, undefined, book.localCopyId);
  expect(copies).toHaveLength(2);
  expect(copies.every((copy) => recoveryLabel(copy) === '跨章替换前')).toBe(true);
  expect(JSON.stringify(copies)).not.toContain('positions');
  expect(await recovery.list(repo, undefined, book.localCopyId, true)).toHaveLength(0);
  await expect(edits.execute({ action: 'apply', id: review.id, chosen: [1] })).rejects.toThrow(/过期/);
  const reopened = new ProjectService('reopen');
  await reopened.open(root);
  const live = new ManuscriptEdits(reopened, new RecoveryStore(local, async () => DEFAULT_SETTINGS), () => {});
  const latest = await live.last();
  expect(latest).toMatchObject({ ...rule, id: result.undo!.id, paths: [source, another], count: 2 });
  expect(latest?.unavailable).toBeUndefined();
  const undo = { action: 'undo', id: latest!.id } as const;
  await live.execute(undo);
  expect(await live.last()).toBeNull();
  expect(await text()).toBe(first);
  expect(await text(another)).toBe(second);
  await expect(live.execute(undo)).rejects.toThrow(/撤销/);
  expect((await recovery.list(repo)).filter((e) => e.reason === 'before-manuscript-undo')).toHaveLength(2);
});
it('替换不改变最后动笔的章节，卷内范围显式并校验起止顺序', async () => {
  const { book, source, another, edits, apply } = await fixture();
  await book.eventStore.append(
    'file.changed',
    { path: source, origin: 'author', hash: utils.hashText(first) },
    'author'
  );
  const old = (await book.state()).continueCard;
  expect((await edits.preview({ ...rule, from: another })).chapters.map((row) => row.path)).toEqual([another]);
  await expect(edits.preview({ ...rule, from: another, to: source })).rejects.toThrow(/起止/);
  await expect(edits.preview({ ...rule, from: 'planning/备忘.md' })).rejects.toThrow(/起止/);
  await apply();
  const next = (await book.state()).continueCard;
  expect(old.lastWritten).toBe(source);
  expect(next.lastWritten).toBe(old.lastWritten);
});
it('未选章后来改动不拦截，重复、越界、旧令牌不能换写其他位置', async () => {
  const { root, edits, another, text } = await fixture();
  const bad = await edits.preview(rule),
    preview = await edits.preview(rule);
  await expect(edits.execute({ action: 'apply', id: bad.id, chosen: [0] })).rejects.toThrow(/过期/);
  for (const chosen of [[], [0, 0], [-1], [1.1], [3], ['0']]) {
    await expect(
      edits.execute({ action: 'apply', id: preview.id, chosen: chosen as number[] })
    ).rejects.toThrow(/选择|勾选/);
  }
  await writeFile(path.join(root, another), '继续写。');
  await edits.execute({ action: 'apply', id: preview.id, chosen: [1] });
  expect(await text()).toBe(first.replace('“青禾', '“青和'));
  expect(await text(another)).toBe('继续写。');
});
it.each([false, true])('预览后或整批撤销前，任何一章有新稿则完全不动其他章，撤销 %s', async (undo) => {
  const { root, another, text, apply, edits } = await fixture();
  const task = undo
    ? ({ action: 'undo', id: (await apply()).undo!.id } as const)
    : ({ action: 'apply', id: (await edits.preview(rule)).id, chosen: [0, 2] } as const);
  const initial = await text();
  await writeFile(path.join(root, another), '另一个新版。');
  await expect(edits.execute({ ...task } as never)).rejects.toThrow(/已改/);
  expect(await text()).toBe(initial);
  expect(await text(another)).toBe('另一个新版。');
  if (undo) expect((await edits.last())?.unavailable).toContain('已改');
});
it('旧文件移走后新建相同内容，不能沿用先前预览；另一个本地副本看不到撤销入口', async () => {
  const { root, source, book, edits, base, recovery, text, apply } = await fixture();
  const old = await edits.preview(rule);
  const temp = path.join(base, 'temp.txt');
  await copyFile(path.join(root, source), temp);
  await unlink(path.join(root, source));
  await copyFile(temp, path.join(root, source));
  await expect(edits.execute({ action: 'apply', id: old.id, chosen: [0] })).rejects.toThrow(/已改/);
  expect(await text()).toBe(first);
  const result = await apply();
  const clone = path.join(base, 'clone');
  await cp(root, clone, { recursive: true });
  const other = new ProjectService('clone');
  await other.open(clone);
  expect(book.localCopyId).not.toBe(other.localCopyId);
  const service = new ManuscriptEdits(other, recovery, () => {});
  expect(await service.last()).toBeNull();
  await expect(service.execute({ action: 'undo', id: result.undo!.id })).rejects.toThrow();
});
it('系列分部切换使旧预览失效，备份和撤销只认原来的分部', async () => {
  const { book, source, another, edits, apply, text } = await fixture(true);
  const stale = await edits.preview(rule);
  const other = (await book.addWork('后续')).manifest.activeWorkId!;
  await expect(edits.execute({ action: 'apply', id: stale.id, chosen: [0] })).rejects.toThrow(/切换/);
  expect((await edits.preview(rule)).chapters).toEqual([]);
  await book.activateWork('work-1');
  expect((await edits.preview(rule)).chapters.map((row) => row.path)).toEqual([source, another]);
  const { undo } = await apply();
  await book.activateWork(other);
  expect(await edits.last()).toBeNull();
  await expect(edits.execute({ action: 'undo', id: undo!.id })).rejects.toThrow();
  await book.activateWork('work-1');
  await edits.execute({ action: 'undo', id: undo!.id });
  expect(await text()).toBe(first);
});
it('备份不成功不写任何文件，破损的原件阻止整批撤销', async () => {
  const { root, local, book, recovery, another, edits, apply, text } = await fixture();
  vi.spyOn(recovery, 'protectReplacement').mockRejectedValueOnce(new Error('disk full'));
  await expect(apply()).rejects.toThrow(/disk full/);
  expect(await text()).toBe(first);
  expect(await text(another)).toBe(second);
  const { undo } = await apply();
  const before = await text();
  await writeFile(
    path.join(local, 'recovery', book.activeManifest.projectId, 'blobs', utils.hashText(second) + '.gz'),
    'invalid'
  );
  await expect(edits.execute({ action: 'undo', id: undo!.id })).rejects.toThrow();
  expect(await text()).toBe(before);
  expect(await readFile(path.join(root, another), 'utf8')).toBe(second.replace('青禾', '青和'));
});
it.each([false, true])('写到一半失败只还原本轮原样写入的文件，途中作者另存 %s', async (intervene) => {
  const { root, another, apply, text, source, edits } = await fixture();
  const original = utils.atomicWrite;
  let touched = false;
  vi.spyOn(utils, 'atomicWrite').mockImplementation(async (file, content, options) => {
    if (file === path.join(root, another) && !touched) {
      touched = true;
      if (intervene) await writeFile(path.join(root, source), '作者已另存');
      throw new Error('写入失败');
    }
    return original(file, content, options);
  });
  await expect(apply()).rejects.toThrow(intervene ? /保留现场/ : /写入失败/);
  expect(touched).toBe(true);
  expect(await text()).toBe(intervene ? '作者已另存' : first);
  expect(await text(another)).toBe(second);
  if (intervene) expect((await edits.last())?.unavailable).toContain('逐章核对');
  else expect(await edits.last()).toBeNull();
});
it('写入已验证后记录中断，告知正文已经保存，阻止误重试', async () => {
  const { recovery, book, text, apply, edits } = await fixture();
  vi.spyOn(recovery, 'markReplacement').mockRejectedValueOnce(new Error('index'));
  vi.spyOn(book.eventStore, 'appendBatch').mockRejectedValueOnce(new Error('journal'));
  const result = await apply();
  expect(result.warning).toMatch(/正文已保存.*撤销记录.*修改记录/);
  expect(result.undo).toBeUndefined();
  expect(await text()).toBe(first.replace('青禾', '青和'));
  expect((await edits.last())?.unavailable).toBeTruthy();
});

it('百万字目录一次扫描，重复预览复用索引，只备份和还原勾选项', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'replace-load-'));
  roots.push(base);
  const book = new ProjectService('long');
  const chapters = Array.from({ length: 320 }, (_, i) => ({
    path: '第' + (i + 1) + '章.md',
    content:
      '# 第' +
      (i + 1) +
      '章\n\n' +
      '可见正文的连续排版样本。'.repeat(290) +
      '青禾出门。\n<!--青禾 #' +
      i +
      '-->\n青禾过桥。\n',
  }));
  const state = await book.create(
    { root: path.join(base, 'book'), title: '长篇替换', kind: 'novel' },
    chapters
  );
  const recovery = new RecoveryStore(path.join(base, 'settings'), async () => DEFAULT_SETTINGS);
  const service = new ManuscriptEdits(book, recovery, () => {});
  const start = performance.now();
  const preview = await service.preview(rule);
  expect(preview.scanned).toBe(320);
  expect(preview.chapters).toHaveLength(320);
  expect(preview.chapters.every((c) => c.hits.length === 2)).toBe(true);
  expect(JSON.stringify(preview)).not.toContain('<!--');
  const warm = book.indexStats.textReads;
  const repeat = await service.preview(rule);
  expect(book.indexStats.textReads).toBe(warm);
  const choices = process.env.TEST_FULL_REPLACEMENT ? Array.from({ length: 640 }, (_, i) => i) : [0, 319, 639];
  const endPreview = performance.now();
  const result = await service.execute({ action: 'apply', id: repeat.id, chosen: choices });
  const published = performance.now();
  expect(result.count).toBe(choices.length);
  expect(result.paths).toHaveLength(choices.length === 3 ? 3 : 320);
  const history = await recovery.list(state.manifest.projectId);
  expect(history).toHaveLength(result.paths.length);
  expect((await book.readFile('manuscript/第320章.md')).content).toContain('<!--青禾 #319-->\n青和过桥。');
  await service.execute({ action: 'undo', id: result.undo!.id });
  const end = performance.now();
  for (const file of result.paths) {
    const original = chapters.find((row) => 'manuscript/' + row.path === file)!;
    expect((await book.readFile(file)).content).toBe(original.content);
  }
  if (process.env.TEST_FULL_REPLACEMENT)
    console.info('临时夹具性能', {
      characters: state.manuscriptStats.totalCharacters,
      files: result.paths.length,
      selected: result.count,
      previewBytes: Buffer.byteLength(JSON.stringify(preview)),
      twoPreviewsMs: Math.round(endPreview - start),
      applyMs: Math.round(published - endPreview),
      undoMs: Math.round(end - published),
    });
}, 60000);
