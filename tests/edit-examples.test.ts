import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { it, expect } from 'vitest';
import { editExamples, suggestedPreference } from '../src/shared/edit-examples';
import { recentEdits, ruleFromExamples, editorSaves } from '../electron/main/edit-examples';
import { RecoveryStore } from '../electron/main/recovery';
import { AuthorProfileStore } from '../electron/main/profile';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { hashText } from '../electron/main/utils';
import { ProjectService } from '../electron/main/project';
import { authorGuidance } from '../electron/main/author-guidance';
import type { NovelEvent } from '../src/shared/types';

const original = '# 第一章\n\n原来就有的作者段落。\n\n';
const delivered =
  original +
  '“知道了。”她不耐烦地回答。\n\n共同保留的一整句文字。\n\n“你去。”他终于做出了决定。\n\n<!--保密-->';
const saved = original + '“知道了。”\n\n共同保留的一整句文字。\n\n“你去。”\n\n<!--新的批注-->';
const file = 'manuscript/work-1/第一章.md';
const event = (previousHash: string, hash: string, reason = 'editor-save', workId = 'work-1') =>
  ({
    workId,
    type: 'file.changed',
    source: 'author',
    payload: { origin: 'author', path: file, previousHash, hash, reason },
  }) as unknown as NovelEvent;

it('只取 Writer 交付范围中真正改写的部分和未动的范例，隐藏注释与作者旧段不算', () => {
  const rows = editExamples(original, delivered, saved);
  expect(rows.map((r) => r.action)).toEqual(['对白留白', '对白留白', '仍在原处']);
  for (const row of rows) {
    expect(delivered.slice(row.from, row.from + row.before.length)).toBe(row.before);
    expect(saved.slice(row.to, row.to + row.after.length)).toBe(row.after);
  }
  expect(JSON.stringify(rows)).not.toMatch(/原来就有|保密|批注/);
  expect(suggestedPreference(rows)).toBe('');
  expect(suggestedPreference([rows[0]])).toBe('');
  expect(suggestedPreference([rows[0], rows[0]])).toBe('');
  expect(suggestedPreference(rows.slice(0, 2))).toContain('对白');
  expect(editExamples('', '撤掉的原句。\n\n其余仍在。', '\n其余仍在。')[0].action).toBe('删除');
});
it('自动保存串到同一份稿。还原、外部介入、换部、断链和无旧版本的回执不作为作者修改', () => {
  const check = (rows: NovelEvent[]) => editorSaves(rows, 'work-1')(file, 'writer', 'final');
  expect(check([event('writer', 'a'), event('a', 'final', 'switch-file')])).toBe(true);
  expect(check([event('writer', 'a'), event('a', 'final', 'history-restore')])).toBe(false);
  expect(check([event('writer', 'a'), event('unknown', 'final')])).toBe(false);
  expect(check([event('writer', 'final', 'editor-save', 'work-2')])).toBe(false);
  expect(check([event('writer', 'final'), event('a', 'unknown')])).toBe(false);
  expect(check([event('writer', 'a'), event('a', 'b', 'conflict-resolution'), event('b', 'final')])).toBe(
    false
  );
  expect(check([event('writer', 'a'), event('a', 'final'), event('final', 'a')])).toBe(false);
});
it('本机交稿与作者保存版本可重复核验，选定才用，不复制例句。支持章节限制、停用、改动、删除', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-learn-'));
  try {
    const project = new ProjectService('editing');
    const recovery = new RecoveryStore(dir, async () => DEFAULT_SETTINGS);
    await project.create({ root: path.join(dir, 'book'), title: '验证', kind: 'series' });
    const profile = new AuthorProfileStore(dir, project);
    const snapshot = (content: string, kind: string) =>
      recovery.create(project.activeManifest.projectId, file, content, kind, false, project.localCopyId);
    await snapshot(original, 'before-writer');
    await snapshot(delivered, 'after-writer');
    await project.eventStore.append(
      'agent.task',
      {
        role: 'writer',
        id: 'writer',
        state: 'completed',
        scope: [file],
        changedFiles: [file],
        startedAt: 'test',
        deliveryHashes: { [file]: hashText(delivered) },
        startHashes: { [file]: hashText(original) },
      },
      'agent'
    );
    await project.writeFile(file, saved);
    const read = () => recentEdits(project, recovery, () => false);
    expect(await read()).toEqual([]);
    await project.eventStore.append(
      'file.changed',
      event(hashText(delivered), hashText(saved)).payload,
      'author'
    );
    const rows = await read();
    expect(rows).toHaveLength(3);
    expect(await recentEdits(project, recovery, () => true)).toEqual([]);
    expect((await profile.get()).rules).toHaveLength(0);
    const input = {
      scope: 'chapter' as const,
      ids: rows.slice(0, 2).map((r) => r.id),
      text: '话到这里就收。',
    };
    const rule = ruleFromExamples(rows, input);
    expect(rule.evidence.join(' ')).toContain(hashText(saved));
    expect(() => ruleFromExamples(rows, { ...input, ids: ['unrelated'] })).toThrow('已变');
    expect(() =>
      ruleFromExamples(
        rows.map((r, i) => (i ? { ...r, chapterKey: 'other' } : r)),
        input
      )
    ).toThrow('跨章');
    const used = (await profile.upsert(rule)).rules[0];
    const guidance = () => authorGuidance(project.activeManifest, { [file]: rows[0].chapterKey });
    expect(guidance().content).toContain('话到这里就收');
    expect(guidance().content).not.toMatch(/知道了|你去|共同保留/);
    expect(authorGuidance(project.activeManifest, { other: 'other' }).active).toBe(false);
    const off = (await profile.upsert({ id: used.id, updatedAt: used.updatedAt, status: 'rejected' }))
      .rules[0];
    expect(guidance().active).toBe(false);
    const edited = (
      await profile.upsert({
        id: off.id, updatedAt: off.updatedAt, status: 'confirmed', text: '稍微收着写',
        evidence: off.evidence.join('\n').split('\n'),
      })
    ).rules[0];
    expect(edited.evidence).toEqual(rule.evidence);
    expect(guidance().content).toContain('稍微收着写');
    await project.writeFile(file, saved + '\n新改动。');
    expect(() => ruleFromExamples([], input)).toThrow();
    expect(await read()).toEqual([]);
    await project.addWork('下一部');
    expect(await read()).toEqual([]);
    expect(authorGuidance(project.activeManifest).active).toBe(false);
    await project.activateWork('work-1');
    await profile.remove(edited.id, edited.updatedAt);
    expect(guidance().active).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('章末保留和较晚的改动都可选择。现稿的保留、删除也要注明版本与位置', () => {
  const lines = Array.from({ length: 53 }, (_, i) => '单独的交付标记第' + i + '条。');
  const start = lines.join('\n\n');
  const now = lines.map((line, i) => (i === 21 ? '' : i % 2 ? line + '补字。' : line)).join('\n\n');
  const found = editExamples('', start, now);
  expect(found.some((r) => r.before === lines[51] && r.after.endsWith('补字。'))).toBe(true);
  const rows = found.map((r, i) => ({
    ...r,
    id: String(i),
    filePath: file,
    chapterKey: 'one',
    writerHash: hashText(start),
    currentHash: hashText(now),
  }));
  const last = rows.find((r) => r.before === lines[52])!;
  expect(last?.action).toBe('仍在原处');
  const removed = rows.find((r) => r.before === lines[21])!;
  expect(removed?.action).toBe('删除');
  const selected = ruleFromExamples(rows, {
    ids: [last.id, removed.id],
    scope: 'chapter',
    text: '测试习惯',
  }).evidence;
  expect(selected).toHaveLength(2);
  for (const [i, row] of [last, removed].entries()) {
    expect(selected[i]).toContain('交稿 ' + row.writerHash + ' · 位置 ' + (row.from + 1));
    expect(selected[i]).toContain('现稿 ' + row.currentHash + ' · 位置 ' + (row.to + 1));
  }
  expect(selected[0]).toContain('作者选为保留示例');
  expect(selected[1]).toContain('此处已删');
  expect(selected.join('\n')).not.toContain(lines[50]);
});

it('极长的分行稿仅为保留示例取样，保留首尾和短对白，删除与改写照常列出', () => {
  const lines = Array.from({ length: 3200 }, (_, i) => (i === 0 ? '“好。”' : '字' + i));
  const start = lines.join('\n');
  lines[78] = '替换';
  const found = editExamples('', start, lines.join('\n'));
  const kept = found.filter((r) => r.action === '仍在原处');
  expect(found).toHaveLength(1025);
  expect(found[0].before).toBe('字78');
  expect(kept[0]).toMatchObject({ before: '“好。”', keptCount: 3199 });
  expect(kept.at(-1)?.after).toBe('字3199');
  expect(kept.filter((r) => r.keptCount)).toHaveLength(1);
  expect(new Set(kept.map((r) => r.to)).size).toBe(1024);
});
