// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi, expect, it, beforeEach, afterEach } from 'vitest';
import { BackupLibrary, DraftReminder } from '../src/components/BackupLibrary';
import { RecoveryDialog } from '../src/components/RecoveryDialog';
import { viewScope } from '../src/shared/work-scope';
import type { ProjectState, BackupEntry } from '../src/shared/types';
import { createBrowserWorkbench } from '../src/browser-workbench';
import { GitPanel } from '../src/components/GitPanel';

let root: Root, host: HTMLDivElement, project: ProjectState;
const file = 'manuscript/卷一/第0033章.md';
const lost = 'manuscript/卷一/第0998章.md';
const entry: BackupEntry = {
  id: 'item',
  path: file,
  reason: 'session-end',
  size: 300,
  createdAt: '2026-05-03T04:00:00Z',
  contentHash: 'unwritten',
};
const button = (part: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(part))!;
const press = async (part: string) => act(async () => button(part).click());
const onClose = vi.fn(),
  onHistory = vi.fn();
const readBackup = vi.fn(async () => '旧稿原文\r\n\r\n看过再决定。');
const exportBackup = vi.fn(async () => '/验收/副本.txt');
const listRecovery = vi.fn(async () => [entry] as BackupEntry[]);
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  host.id = 'root';
  document.body.append(host);
  root = createRoot(host);
  const fixture = createBrowserWorkbench();
  project = await fixture.openProject('in-memory');
  project.files = [{ ...project.files[0], path: file, hash: 'disk', modifiedAt: '2026-04-03T04:00:00Z' }];
  vi.stubGlobal('workbench', {
    ...fixture,
    listRecovery,
    readBackup,
    exportBackup,
    writeFile: vi.fn(),
    restoreRecovery: vi.fn(),
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it('写作首页只提醒本副本较新、不同、未保存的稿件，每份一次，不误报助手基线和其他章节', async () => {
  const other = 'manuscript/卷一/第0034章.md';
  project.files.push({ ...project.files[0], path: other });
  listRecovery.mockResolvedValueOnce([
    entry,
    { ...entry, id: 'two' },
    { ...entry, path: lost },
    ...[
      { reason: 'before-writer' },
      { reason: 'after-writer' },
      { legacy: true },
      { contentHash: 'disk' },
      { createdAt: '2020-01-01' },
    ].map((item, i) => ({ ...entry, id: String(i), path: other, ...item })),
  ]);
  const paint = async (skip?: string) =>
    act(async () => root.render(<DraftReminder project={project} skip={skip} onHistory={onHistory} />));
  await paint();
  expect(host.textContent).toContain('较新的本机备份');
  expect(host.textContent).toContain('第0033章');
  expect(host.textContent).not.toMatch(/第0034章|第0998章/);
  expect(host.querySelectorAll('button')).toHaveLength(1);
  await press('第0033章');
  expect(onHistory).toHaveBeenCalledWith({ id: 'item', path: file, contentHash: 'unwritten' });
  await paint(file);
  expect(host.textContent).toBe('');
  project = { ...project, files: project.files.map((row) => ({ ...row, modifiedAt: '2026-06-01' })) };
  await paint();
  expect(host.textContent).toBe('');
  expect(listRecovery).toHaveBeenCalledTimes(1);
  expect(readBackup).not.toHaveBeenCalled();
});
it('从版本页打开跨章备份，检索到目录外的原章并预览，取消另存、出错和成功都不写回正文', async () => {
  const missing = { ...entry, id: 'lost', path: lost };
  listRecovery.mockResolvedValueOnce([
    ...Array.from({ length: 64 }, (_, i) => ({ ...entry, id: String(i) })),
    missing,
  ]);
  await act(async () => root.render(<GitPanel project={project} onRefresh={vi.fn()} onHistory={onHistory} />));
  await press('找回本机备份');
  expect(listRecovery).toHaveBeenCalledWith(undefined, viewScope(project));
  expect(readBackup).not.toHaveBeenCalled();
  expect(document.querySelectorAll('.backup-browser article').length).toBeLessThanOrEqual(24);
  const search = document.querySelector<HTMLInputElement>('[aria-label="查找备份"]')!;
  search.focus();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '其他');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelector('.recovery-list')).toBeNull();
  expect(document.querySelector('.backup-browser [role=status]')?.textContent).toBe('没有匹配的备份');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '第九百九十八章');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.activeElement).toBe(search);
  expect(
    document.querySelectorAll('.backup-browser [role=region][aria-label="匹配的备份"] article')
  ).toHaveLength(1);
  expect(document.querySelector('.backup-browser')?.textContent).toContain('目录中未找到');
  await press('查看全文');
  expect(readBackup).toHaveBeenCalledWith(
    { id: 'lost', path: lost, contentHash: 'unwritten' },
    viewScope(project)
  );
  expect(document.querySelector('textarea')?.value).toContain('看过再决定');
  expect(button('比较现稿')).toBeUndefined();
  exportBackup.mockResolvedValueOnce(null as never).mockRejectedValueOnce(new Error('同名文件，未覆盖'));
  await press('另存副本');
  expect(document.body.textContent).not.toContain('已另存');
  await press('另存副本');
  expect(document.body.textContent).toContain('未覆盖');
  await press('另存副本');
  expect(document.body.textContent).toContain('/验收/副本.txt');
  expect(document.body.textContent).not.toContain('未覆盖');
  await press('返回列表');
  expect(document.querySelector<HTMLInputElement>('[aria-label="查找备份"]')!.value).toBe('第九百九十八章');
  expect(document.activeElement?.textContent).toContain('查看全文');
  expect(window.workbench.writeFile).not.toHaveBeenCalled();
  expect(window.workbench.restoreRecovery).not.toHaveBeenCalled();
});
it('备份预览出错仍能重选。旧备份先说明歧义。实际打开比较前不触碰文件', async () => {
  listRecovery.mockResolvedValueOnce([{ ...entry, legacy: true }]);
  readBackup.mockRejectedValueOnce(new Error('备份损坏'));
  await act(async () => root.render(<BackupLibrary {...{ project, onHistory, onClose }} />));
  await press('查看全文');
  expect(document.body.textContent).toContain('备份损坏');
  expect(button('另存副本')).toBeUndefined();
  await press('查看全文');
  expect(document.body.textContent).toContain('早期备份');
  expect(document.body.textContent).not.toContain('备份损坏');
  expect(exportBackup).not.toHaveBeenCalled();
  await press('比较现稿');
  expect(onHistory).toHaveBeenCalledWith({ id: 'item', path: file, contentHash: 'unwritten', legacy: true });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('切书后才回传的旧备份名称不进入新作品', async () => {
  const pending = Promise.withResolvers<BackupEntry[]>();
  listRecovery.mockImplementationOnce(() => pending.promise).mockResolvedValueOnce([]);
  await act(async () => root.render(<DraftReminder project={project} onHistory={onHistory} />));
  const next = { ...project, localCopyId: 'next' };
  await act(async () => root.render(<DraftReminder project={next} onHistory={onHistory} />));
  await act(async () => pending.resolve([entry]));
  expect(host.textContent).toBe('');
  expect(readBackup).not.toHaveBeenCalled();
});

it('回收站里的稿件与后来同名章分开，可读和另存，首页不把它当新稿的未存草稿', async () => {
  const saved = { ...entry, detached: true };
  listRecovery.mockResolvedValueOnce([saved]).mockResolvedValueOnce([saved, { ...entry, id: 'new-entry' }]);
  await act(async () => root.render(<DraftReminder project={project} onHistory={onHistory} />));
  expect(document.querySelector('.draft-reminder')).toBeNull();
  await act(async () =>
    root.render(<BackupLibrary project={project} onHistory={onHistory} onClose={vi.fn()} />)
  );
  expect(document.body.textContent).toContain('原稿已移入回收站');
  await act(async () =>
    document.querySelector<HTMLInputElement>('.backup-browser input[type=checkbox]')!.click()
  );
  expect(document.querySelectorAll('.backup-browser article')).toHaveLength(1);
  await press('查看全文');
  expect(readBackup).toHaveBeenCalledWith(
    { id: entry.id, path: entry.path, contentHash: entry.contentHash, detached: true },
    viewScope(project)
  );
  expect(button('比较现稿')).toBeUndefined();
  expect(button('另存副本')).toBeDefined();
});

const exitEntry = { ...entry, createdAt: '2026-12-16T16:05:22.171Z' };
const blurEntry = { ...entry, id: 'blur', reason: 'window-blur', createdAt: '2026-12-16T16:05:22.154Z' };
it('只合并本副本关窗时连续重复的两个恢复点。其他原因、章节、时间和历史原件仍分列', async () => {
  const visible = [
    exitEntry,
    { ...blurEntry, path: lost, id: 'lost' },
    blurEntry,
    { ...exitEntry, id: 'b' },
    { ...blurEntry, id: 'legacy', legacy: true },
    { ...exitEntry, id: 'c' },
    { ...blurEntry, id: 'detached', detached: true },
    { ...exitEntry, id: 'd' },
    { ...blurEntry, id: 'other', contentHash: 'changed' },
    { ...exitEntry, id: 'e' },
    { ...blurEntry, id: 'merge', reason: 'merge-interrupted' },
    { ...exitEntry, id: 'f' },
    { ...blurEntry, id: 'earlier', createdAt: '2026-12-16T16:05:20.154Z' },
  ];
  listRecovery.mockResolvedValueOnce(visible);
  await act(async () => root.render(<BackupLibrary {...{ project, onHistory, onClose }} />));
  expect(document.querySelectorAll('.backup-browser article')).toHaveLength(visible.length - 1);
  expect(document.querySelector('[data-backup="blur"]')).toBeNull();
  expect(document.querySelector('[data-backup="item"]')).toBeTruthy();
  expect(visible).toHaveLength(13);
  expect(readBackup).not.toHaveBeenCalled();
});

it('本章比较返回原按钮，即使最初是从旧链接打开关窗前同一份稿的另一个恢复点', async () => {
  const restoreRecovery = vi.fn(async () => ({ content: '备份', hash: 'now', path: file }));
  window.workbench.restoreRecovery = restoreRecovery;
  listRecovery.mockResolvedValueOnce([exitEntry, blurEntry]);
  const buffer = {
    path: file,
    projectRoot: 'root',
    version: 1,
    content: '现稿',
    savedContent: '现稿',
    diskHash: 'now',
    state: 'saved' as const,
  };
  const onRestore = vi.fn();
  await act(async () =>
    root.render(
      <RecoveryDialog
        buffer={buffer}
        locked={false}
        preselect={blurEntry}
        onClose={onClose}
        onRestore={onRestore}
      />
    )
  );
  expect(restoreRecovery).toHaveBeenCalledWith(expect.objectContaining({ id: 'blur' }), expect.anything());
  await press('返回列表');
  expect(document.querySelectorAll('.recovery-list article')).toHaveLength(1);
  expect(document.activeElement).toBe(button('与当前稿比较'));
  await press('与当前稿比较');
  expect(restoreRecovery).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'item' }), expect.anything());
  await press('返回列表');
  expect(document.activeElement).toBe(button('与当前稿比较'));
  expect(onRestore).not.toHaveBeenCalled();
});
