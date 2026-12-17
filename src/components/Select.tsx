import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
} from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { chapterQuery } from '../shared/natural-sort';

type Entry = { value: string; label: string; disabled?: boolean };
type Option = { value: string; label: ReactNode; disabled?: boolean };
type Props = {
  name?: string;
  value?: string | number;
  children?: ReactNode;
  entries?: Entry[];
  collection?: '章节' | '文件';
  onChange?: (event: { target: { value: string } }) => void;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
  id?: string;
  title?: string;
};
const windowSize = 24;
const composing = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;
const textLabel = (label: ReactNode) =>
  Children.toArray(label)
    .filter((node) => typeof node === 'string' || typeof node === 'number')
    .join('');

function singleOptions(children: ReactNode) {
  return Children.toArray(children)
    .filter(isValidElement)
    .map((child) => {
      const p = child.props as { value?: string | number; children: ReactNode; disabled?: boolean };
      return { value: String(p.value ?? p.children), label: p.children, disabled: p.disabled };
    });
}

// Keep the query in focus while moving between pages. This avoids changing
// the actual scope on arrow keys or selecting a chapter during IME conversion.
function ChapterList({
  entries,
  collection,
  value,
  label,
  id,
  choose,
}: {
  entries: Entry[];
  collection: '章节' | '文件';
  value: string;
  label?: string;
  id: string;
  choose: (item: Option) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [cursor, point] = useState(value);
  const matchesLabel = chapterQuery(query);
  const matches = query.trim() ? entries.filter((item) => matchesLabel(item.label)) : entries;
  const index = matches.findIndex((item) => item.value === cursor && !item.disabled);
  const active = index < 0 ? matches.findIndex((item) => !item.disabled) : index;
  const start = Math.max(0, Math.floor(active / windowSize) * windowSize);
  const local = matches.slice(start, start + windowSize);
  const focused = active >= 0 ? id + '-' + active : undefined;
  useLayoutEffect(() => {
    field.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (focused) document.getElementById(focused)?.scrollIntoView?.({ block: 'nearest' });
  }, [focused, query]);
  function go(next: number, direction: number) {
    let target = Math.max(0, Math.min(matches.length - 1, next));
    while (matches[target]?.disabled) target += direction;
    if (matches[target]) point(matches[target].value);
    field.current?.focus();
  }
  function key(event: KeyboardEvent<HTMLInputElement>) {
    if (composing(event) || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (active >= 0) choose(matches[active]);
      return;
    }
    const step: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
      PageDown: windowSize,
      PageUp: -windowSize,
    };
    if (Object.hasOwn(step, event.key)) {
      event.preventDefault();
      go(active + step[event.key], Math.sign(step[event.key]));
    } else if (!query && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      go(event.key === 'Home' ? 0 : matches.length - 1, event.key === 'Home' ? 1 : -1);
    }
  }
  return (
    <div className="chapter-choice">
      <input
        type="text"
        autoComplete="off"
        ref={field}
        value={query}
        aria-label={(label ?? '选章') + '中查找'}
        placeholder={collection === '章节' ? '卷名、章号或标题' : '按卷名、章号或资料名查找'}
        role="combobox"
        aria-activedescendant={focused}
        aria-controls={id}
        aria-expanded="true"
        aria-autocomplete="list"
        onKeyDown={key}
        onChange={(event) => {
          setQuery(event.target.value);
          point('');
        }}
      />
      <div className="chapter-window">
        <button
          type="button"
          disabled={start === 0}
          tabIndex={-1}
          aria-label={'上一组' + collection}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => go(start - windowSize, 1)}
        >
          <ChevronLeft size={14} />
        </button>
        <span role="status">
          {matches.length
            ? start + 1 + '–' + (start + local.length) + ' / ' + matches.length
            : '没有匹配' + collection}
        </span>
        <button
          type="button"
          disabled={start + local.length >= matches.length}
          tabIndex={-1}
          aria-label={'下一组' + collection}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => go(start + windowSize, 1)}
        >
          <ChevronRight size={14} />
        </button>
      </div>
      <div role="listbox" id={id} aria-label={label} className="choice-options" hidden={!local.length}>
        {local.map((item, i) => (
          <button
            type="button"
            key={item.value}
            role="option"
            id={id + '-' + (start + i)}
            aria-setsize={matches.length}
            aria-posinset={start + i + 1}
            data-active={start + i === active}
            aria-selected={item.value === value}
            tabIndex={-1}
            disabled={item.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(item)}
          >
            <span>{item.label}</span>
            {item.value === value && <Check size={15} />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** In-flow options keep narrow inspector controls visible instead of covering them. */
export function Select({
  name,
  value,
  children,
  entries,
  collection = '章节',
  onChange,
  className = '',
  disabled,
  'aria-label': label,
  id,
  title,
}: Props) {
  const listId = useId() + '-options';
  const labelId = listId + '-label';
  const valueId = listId + '-value';
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpen] = useState(false);
  const open = opened && !disabled;
  const options = entries ?? singleOptions(children);
  const selected = options.find((item) => item.value === String(value));
  const searchable = !!entries && entries.length > windowSize;

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    if (!searchable) {
      const current = root.current?.querySelector<HTMLElement>(
        '[role="option"][aria-selected="true"]:not(:disabled)'
      );
      (current ?? root.current?.querySelector<HTMLElement>('[role="option"]:not(:disabled)'))?.focus();
    }
    return () => document.removeEventListener('pointerdown', close);
  }, [open, searchable]);
  function finish() {
    setOpen(false);
    trigger.current?.focus();
  }
  function choose(item: Option) {
    if (item.disabled) return;
    finish();
    onChange?.({ target: { value: item.value } });
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (composing(event)) return;
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish();
      return;
    }
    if (searchable || !open || event.target === trigger.current) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]:not(:disabled)')
    );
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
        ? items.length - 1
        : (i + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next]?.focus();
  }
  return (
    <div
      ref={root}
      className={'choice-select ' + className}
      onKeyDown={navigate}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {name && <input type="hidden" name={name} value={value ?? ''} />}
      {label && (
        <span id={labelId} hidden>
          {label}
        </span>
      )}
      <button
        ref={trigger}
        id={id}
        type="button"
        className="choice-trigger"
        title={title || (selected ? textLabel(selected.label) : undefined)}
        aria-label={label}
        aria-labelledby={label ? labelId + ' ' + valueId : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (!composing(event) && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span id={valueId}>{selected?.label ?? '请选择'}</span>
        <ChevronDown size={15} />
      </button>
      {open &&
        (searchable ? (
          <ChapterList
            collection={collection}
            entries={entries}
            value={String(value)}
            id={listId}
            label={label}
            choose={choose}
          />
        ) : (
          <div id={listId} role="listbox" aria-label={label} className="choice-options">
            {options.map((item) => (
              <button
                type="button"
                key={item.value}
                role="option"
                aria-selected={item.value === String(value)}
                tabIndex={-1}
                disabled={item.disabled}
                onClick={() => choose(item)}
              >
                <span>{item.label}</span>
                {item.value === String(value) && <Check size={15} />}
              </button>
            ))}
          </div>
        ))}
    </div>
  );
}
