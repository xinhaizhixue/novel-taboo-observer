import { readFile, lstat } from 'node:fs/promises';
import { checkedPath, hashText } from '../electron/main/utils.js';
import { compareNaturalPath } from '../src/shared/natural-sort.js';
import { validRelativeFile } from '../src/shared/work-scope.js';
import { manuscriptCharacters } from '../src/shared/manuscript.js';
import type { AgentTaskRecord } from '../src/shared/types.js';

type Input = { root: string; run: AgentTaskRecord };

export async function studyChapter(root: string, file: string) {
  if (!validRelativeFile(file) || !file.startsWith('manuscript/'))
    throw new Error('对照只读取隔离作品中的正文。');
  const path = await checkedPath(root, file);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
    throw new Error('无法安全核实对照章节。');
  const bytes = await readFile(path);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return { text, hash: hashText(bytes), characters: manuscriptCharacters(text) };
}

// A previously written chapter is part of the question for a continuity
// study. A model's log must never add unlisted prose to a shareable page.
export async function pairedChapters(plain: Input, studio: Input, target: string, expected: string[] = []) {
  if (
    !Array.isArray(expected) ||
    expected.length > 8 ||
    new Set(expected).size !== expected.length ||
    expected.some(
      (file) =>
        !validRelativeFile(file) || !file.startsWith('manuscript/') || compareNaturalPath(file, target) >= 0
    )
  )
    throw new Error('请列出两本隔离作品中相同的前文章节，不要重复、选择后文或混入资料。');
  const sources = (run: AgentTaskRecord) =>
    new Set([...(run.contextSources ?? []), ...(run.materialSummary ?? []).map((item) => item.source)]);
  if ([...sources(plain.run)].some((name) => name !== target))
    throw new Error('通用组带入了其他材料，请单列这次试写。');
  if (
    [...sources(studio.run)].some(
      (name) => name.startsWith('manuscript/') && name !== target && !expected.includes(name)
    )
  )
    throw new Error('初稿取用了清单外的章节，请先核对并明确列出两组前文。');
  if (!expected.length) return;
  for (const { run } of [plain, studio]) {
    const seed = run.materialSummary?.find((row) => row.source === target);
    if (!seed || !seed.hash || seed.hash !== run.startHashes[target] || seed.truncated)
      throw new Error('缺少两组相同起稿的完整材料记录，不能核实本次取材。');
  }
  const chapters = [];
  let total = 0;
  for (const file of [...expected].sort(compareNaturalPath)) {
    const [before, reference] = await Promise.all([
      studyChapter(plain.root, file),
      studyChapter(studio.root, file),
    ]);
    if (before.hash !== reference.hash || !reference.characters)
      throw new Error('两本测试书的前文不同或没有正文。');
    total += reference.text.length;
    if (total > 80_000) throw new Error('前文过长，请缩小单次独立对照的范围。');
    const matches = (studio.run.materialSummary ?? []).filter((row) => row.source === file);
    const selection = matches[0];
    if (
      matches.length > 1 ||
      (selection &&
        (selection.hash !== reference.hash ||
          !Number.isSafeInteger(selection.characters) ||
          selection.characters <= 0 ||
          (!selection.truncated && selection.characters !== reference.text.length))) ||
      (!selection && sources(studio.run).has(file))
    )
      throw new Error('前文的材料版本或摘录范围无法核实。');
    chapters.push({
      ...reference,
      title: file.slice('manuscript/'.length),
      included: !!selection,
      used: selection?.characters ?? 0,
      truncated: !!selection?.truncated,
    });
  }
  return chapters;
}
