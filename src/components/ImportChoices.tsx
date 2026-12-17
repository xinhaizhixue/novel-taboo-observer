import { useRef, useState } from 'react';
import type { ImportPreview, LegacyEncoding } from '../shared/types';
import { chapterQuery } from '../shared/natural-sort';

type Choices = Record<string, LegacyEncoding>;
const names: Record<LegacyEncoding, string> = {
  gb18030: '简体旧稿（GBK）',
  big5: '繁体旧稿（Big5）',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
};
const encodingOrder = Object.keys(names) as LegacyEncoding[];
const pageSize = 32;

export function importPlan(preview: ImportPreview | undefined, chosen: string[], choices: Choices) {
  const selected = new Set(chosen);
  const files = (preview?.files ?? []).map((file) => {
    const reading = file.readings?.find((item) => item.encoding === choices[file.name]) ?? file.readings?.[0];
    return {
      ...file,
      checked: selected.has(file.name),
      reading,
      characters: reading?.characters ?? file.characters,
    };
  });
  const included = files.filter((file) => file.checked);
  const conversions: Choices = Object.fromEntries(
    included.flatMap((file) => (file.reading ? [[file.name, file.reading.encoding]] : []))
  );
  const parts = included.length === 1 ? included[0].reading?.parts ?? preview?.parts ?? [] : [];
  return {
    files,
    conversions,
    parts,
    selected,
    characters: included.reduce((count, file) => count + file.characters, 0),
    needsCheck: !!Object.keys(conversions).length,
  };
}

export function ImportChoices({
  plan,
  choose,
  convert,
  split,
  setSplit,
  checked,
  confirm,
}: {
  plan: ReturnType<typeof importPlan>;
  choose: (names: string[]) => void;
  convert: (items: Choices) => void;
  split: boolean;
  setSplit: (split: boolean) => void;
  checked: boolean;
  confirm: (ready: boolean) => void;
}) {
  const { files, selected, parts, conversions, needsCheck } = plan;
  const [query, filter] = useState('');
  const [page, turn] = useState(0);
  const [legacyOnly, setLegacyOnly] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const jump = (index: number) => {
    turn(index);
    if (list.current) list.current.scrollTop = 0;
  };
  const search = (value: string) => {
    jump(0);
    filter(value);
  };
  const legacy = files.filter((file) => file.reading);
  const scope = legacyOnly ? legacy : files;
  const match = chapterQuery(query);
  const filtered = query.trim() ? scope.filter((file) => match(file.name)) : scope;
  const start = page * pageSize;
  const limit = Math.min(filtered.length, start + pageSize);
  const visible = filtered.slice(start, limit);
  const [revealed, expand] = useState(pageSize);
  // A batch conversion must never undo choices on another page or behind a filter.
  const changeable = visible.filter((file) => file.checked && (file.readings?.length ?? 0) > 1);
  const available = encodingOrder.filter((encoding) =>
    changeable.every((file) => file.readings?.some((item) => item.encoding === encoding))
  );
  const full = filtered.length > 0 && filtered.every((file) => file.checked);
  const selectMatching = () => {
    const chosen = new Set(selected);
    for (const file of filtered)
      if (full) chosen.delete(file.name);
      else chosen.add(file.name);
    choose([...chosen]);
  };
  return (
    <>
      <section className="import-preview" aria-label="导入预览">
        <div className="import-summary" role="status">
          将导入 {split ? parts.length : selected.size} 章 · {plan.characters.toLocaleString()} 字
        </div>
        {files.length > pageSize && (
          <input
            type="search"
            value={query}
            aria-label="筛选导入文件"
            placeholder="卷名、章号或标题"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
            }}
            onChange={(e) => search(e.target.value)}
          />
        )}
        {files.length > 1 && (
          <div className="import-tools">
            {legacy.length > 0 && legacy.length < files.length && (
              <button
                type="button"
                aria-pressed={legacyOnly}
                onClick={() => {
                  search('');
                  setLegacyOnly(!legacyOnly);
                }}
              >
                {legacyOnly ? '查看全部文件' : '只看旧稿 · ' + legacy.length}
              </button>
            )}
            <button type="button" disabled={!filtered.length} onClick={selectMatching}>
              {full ? '取消全选' : '全选'}
              {query.trim() || legacyOnly ? '匹配项' : ''}
              {filtered.length > pageSize ? ' · ' + filtered.length + ' 份' : ''}
            </button>
          </div>
        )}
        {filtered.length > pageSize && (
          <div className="import-paging">
            <button type="button" disabled={!page} onClick={() => jump(page - 1)}>
              上一页
            </button>
            <span role="status">
              {start + 1}–{limit} / {filtered.length}
            </span>
            <button type="button" disabled={limit === filtered.length} onClick={() => jump(page + 1)}>
              下一页
            </button>
          </div>
        )}
        {changeable.length > 1 && available.length > 1 && (
          <div className="import-reading import-batch">
            <p>本页有 {changeable.length} 份已选旧稿可切换读法。来源相同时再一起换。</p>
            {available.map((encoding) => (
              <button
                type="button"
                key={encoding}
                onClick={() => convert(Object.fromEntries(changeable.map((item) => [item.name, encoding])))}
              >
                本页统一用{names[encoding]}
              </button>
            ))}
          </div>
        )}
        <div className="import-list" ref={list}>
          {!filtered.length && <p role="status">未找到匹配的文件。已勾选的文件仍会导入。</p>}
          {visible.map((file) => (
            <div key={file.name} className="import-file">
              <label>
                <input
                  type="checkbox"
                  checked={file.checked}
                  onChange={(e) =>
                    choose(
                      e.target.checked
                        ? [...selected, file.name]
                        : [...selected].filter((name) => name !== file.name)
                    )
                  }
                />
                {file.name}
                <span>{file.characters.toLocaleString()} 字</span>
              </label>
              {file.reading && file.checked && (
                <div className="import-reading">
                  {file.readings?.length === 1 ? (
                    <small>{names[file.reading.encoding]}</small>
                  ) : (
                    encodingOrder
                      .filter((encoding) => file.readings?.some((item) => item.encoding === encoding))
                      .map((encoding) => (
                        <button
                          type="button"
                          key={encoding}
                          aria-label={file.name + ' · ' + names[encoding]}
                          aria-pressed={file.reading?.encoding === encoding}
                          onClick={() => convert({ [file.name]: encoding })}
                        >
                          {names[encoding]}
                        </button>
                      ))
                  )}
                  <p>{file.reading.sample || '未读到文字'}</p>
                </div>
              )}
            </div>
          ))}
          {!!parts.length && (
            <label>
              <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
              按识别出的 {parts.length} 个章题拆分
            </label>
          )}
          {split && parts.slice(0, revealed).map((part) => <p key={part}>{part}</p>)}
          {split && parts.length > revealed && (
            <button type="button" onClick={() => expand(revealed + pageSize)}>
              继续查看章题 · 余 {parts.length - revealed} 章
            </button>
          )}
        </div>
      </section>
      {needsCheck && (
        <div className="import-encoding">
          <p>
            {Object.keys(conversions).length}{' '}
            份旧稿需要转换。请对照上面的文字，出现乱码时切换读法或取消勾选。只转换新副本。
          </p>
          <label className="inline-choice">
            <input type="checkbox" checked={checked} onChange={(e) => confirm(e.target.checked)} />
            所选旧稿的预览文字显示正常
          </label>
        </div>
      )}
    </>
  );
}
