import { ChevronDown } from 'lucide-react';
import { useFileNames, useNavigationNames } from '../lib/file-names';
import { useMemo, useState } from 'react';
import type { ProjectFile } from '../shared/types';
import type { TalkReading } from '../shared/selected-talk';
import { chapterQuery } from '../shared/natural-sort';
import { storyOrder } from '../shared/story-range';

export function ChapterScopeButton({
  selected,
  reference = false,
  open,
  onToggle,
  unavailable,
}: {
  selected: string[];
  reference?: boolean;
  open: boolean;
  onToggle: () => void;
  unavailable: ReadonlyMap<string, unknown>;
}) {
  const { navigation, chapterLabel } = useFileNames();
  const names = selected.map((path) =>
    unavailable.has(path) ? chapterLabel(path) + '（失效）' : navigation.chapterLabel(path)
  );
  const verb = reference ? '只读参考' : '只改';
  const empty = reference ? '指定参考章节' : '选择要改的章节';
  const unit = selected.every((path) => path.startsWith('manuscript/')) ? '章' : '份';
  const invalid = selected.filter((path) => unavailable.has(path)).length;
  const summary =
    names.length >= 3
      ? '已选 ' + names.length + ' ' + unit + (invalid ? '，含 ' + invalid + ' ' + unit + '失效' : '')
      : names.join('、');
  const label = names.length ? verb + ' · ' + summary : empty;
  return (
    <button
      type="button"
      aria-expanded={open}
      title={names.length ? verb + ' · ' + names.join('、') : undefined}
      onClick={onToggle}
    >
      <span>{label}</span>
      <ChevronDown size={13} />
    </button>
  );
}

export function ChapterPicker({
  chapters,
  selected,
  blocked = [],
  onChoose,
  reference = false,
  together,
  revising,
}: {
  chapters: ProjectFile[];
  selected: string[];
  blocked?: string[];
  onChoose: (next: string[]) => void;
  reference?: boolean;
  together?: TalkReading[];
  revising?: string;
}) {
  const { chapterLabel } = useNavigationNames();
  const [query, search] = useState('');
  const [limit, expand] = useState(32);
  const [showChosen, inspect] = useState(false);
  const excluded = new Set(blocked);
  const checked = new Set(selected);
  const target = reference ? revising : undefined;
  const adjacent = useMemo(() => {
    if (!target) return [];
    // Locate the chapter before filtering. An empty or unavailable neighbour
    // must not silently offer a more distant chapter in its place.
    const order = storyOrder(chapters);
    const at = order.positions.get(target);
    if (at === undefined) return [];
    return ([-2, -1, 1] as const).flatMap((offset) => {
      const file = order.chapters[at + offset];
      const label = offset === 1 ? '下一章' : offset === -1 ? '上一章' : '往前两章';
      return file ? [{ file, label }] : [];
    });
  }, [chapters, target]);
  const eligible = chapters.filter(
    (file) =>
      file.category === 'manuscript' &&
      file.path !== target &&
      !file.unreadable &&
      !excluded.has(file.path) &&
      (!reference || file.bodyCharacters !== 0)
  );
  const chosen = eligible.filter((file) => checked.has(file.path));
  if (showChosen) {
    const order = new Map(selected.map((path, i) => [path, i]));
    chosen.sort((a, b) => order.get(a.path)! - order.get(b.path)!);
  }
  const reviewing = showChosen && !!chosen.length;
  const matches = chapterQuery(query);
  const visible = (file: ProjectFile) => matches(file.path) || matches(chapterLabel(file.path));
  const present = reviewing ? chosen : chosen.filter(visible);
  const neighbours = query || reviewing ? [] : adjacent.map(({ file, label }) => ({
    file, label,
    issue: excluded.has(file.path) ? '本次不可选' : file.unreadable ? '无法读取'
      : file.bodyCharacters === 0 ? '还没有正文' : '',
  }));
  const nearby = new Set(neighbours.map(({ file }) => file.path));
  const missing = neighbours.filter(({ file, issue }) => !issue && !checked.has(file.path));
  const rest = reviewing ? [] : eligible.filter(
    (file) => !checked.has(file.path) && !nearby.has(file.path) && visible(file)
  );
  const entries = [...present.filter((file) => !nearby.has(file.path)), ...rest.slice(0, limit)];
  const compare = reference && !reviewing && !query && together?.length
    ? new Map(chapters.map(file => [file.path, file]))
    : undefined;
  const hidden = chosen.length - present.length;
  const label = reference ? '只读参考' : '允许修改';
  const choice = (file: ProjectFile, position?: string) => (
    <label key={file.path} title={file.path}>
      <input
        type="checkbox"
        checked={checked.has(file.path)}
        onChange={(e) => {
          if (!e.target.checked && chosen.length === 1) inspect(false);
          onChoose(e.target.checked ? [...selected, file.path] : selected.filter((p) => p !== file.path));
        }}
      />
      {position && position + ' · '}{chapterLabel(file.path)}
    </label>
  );
  return (
    <div className="chapter-picker">
      <p>{reference ? '仅作对照，不修改这些章节。' : '只勾要改的章节，参考章另选。'}</p>
      {compare && together?.map(({round, pages, excerptsOnly}) => {
        const rows = pages.map(({path, hash}) => {
          const file = compare.get(path);
          const issue = !file || file.category !== 'manuscript' ? '找不到'
            : path === target || excluded.has(path) ? '本次不可选'
            : file.unreadable || !file.bodyCharacters ? '没有可读正文'
            : !hash || !file.hash ? '版本待核对'
            : file.hash !== hash ? '已改' : '';
          return {path, issue};
        });
        const missing = [...new Set(rows.filter(r => !r.issue && !checked.has(r.path)).map(r => r.path))];
        const title = '第' + round + '轮';
        return (
          <details className="talk-reading" key={round}>
            <summary>{title}{excerptsOnly?'选段所在的':'读过的'} {pages.length} 章</summary>
            {excerptsOnly && <p>当时只读了选段。勾选后可参考整章，也包括选段之后的内容。</p>}
            <p>只补选与那次同版的章节。已改的可在下方另选新稿。发送前请看本轮材料。</p>
            {rows.map(({path, issue}) => issue
              ? <p key={path}>{chapterLabel(path)} · {issue}{checked.has(path) && ' · 已另选'}</p>
              : <label key={path} title={path}>
                  <input type="checkbox" checked={checked.has(path)}
                    aria-label={title + '参考 ' + chapterLabel(path)}
                    onChange={e => onChoose(e.target.checked ? [...selected, path] : selected.filter(p => p !== path))} />
                  {chapterLabel(path)}
                </label>)}
            {!excerptsOnly && !!missing.length && <button type="button" className="text-action"
              onClick={() => onChoose([...selected, ...missing])}>补选{title}同版的 {missing.length} 章</button>}
          </details>
        );
      })}
      {chosen.length > 0 && (query || chosen.length > 1 || reviewing) && (
        <div className="chapter-filter-state">
          <span role="status">
            {reviewing
              ? '按勾选顺序'
              : '已选 ' + chosen.length + ' 章' + (hidden ? ' · 筛选外 ' + hidden + ' 章' : '')}
          </span>
          <button type="button" className="text-action" onClick={() => inspect(!reviewing)}>
            {reviewing ? '返回筛选' : '查看已选'}
          </button>
        </div>
      )}
      {!reviewing && (chapters.length > 8 || !!query) && (
        <input
          type="search"
          aria-label={'在' + label + '中查找'}
          value={query}
          placeholder="按卷名、章号或标题查找"
          onChange={(e) => {
            search(e.target.value);
            expand(32);
          }}
        />
      )}
      {target && neighbours.length > 0 && (
        <div className="talk-reading" role="group" aria-label="改稿时对照前后章">
          <p>对照{chapterLabel(target)}前后的正文</p>
          {neighbours.map(({ file, label: position, issue }) => issue
            ? <p key={file.path}>{position} · {chapterLabel(file.path)} · {issue}</p>
            : choice(file, position))}
          {missing.length > 1 && (
            <button type="button" className="text-action"
              onClick={() => onChoose([...selected, ...missing.map(({ file }) => file.path)])}>
              补选上面 {missing.length} 章
            </button>
          )}
          <small>勾选整章只供写手参考，发送前请在“本轮材料”核对实际选入的文字。</small>
        </div>
      )}
      {entries.map((file) => choice(file))}
      {!entries.length && !neighbours.length && <p>没有其他匹配的章节。</p>}
      {rest.length > limit && (
        <button type="button" className="text-action" onClick={() => expand(limit + 40)}>
          更多章节 · 还有 {rest.length - limit} 章
        </button>
      )}
      {!!chosen.length && !hidden && (
        <button
          type="button"
          className="text-action"
          onClick={() => {
            const listed = new Set(chosen.map((file) => file.path));
            inspect(false);
            onChoose(selected.filter((path) => !listed.has(path)));
          }}
        >
          清空{label} · {chosen.length} 章
        </button>
      )}
    </div>
  );
}
