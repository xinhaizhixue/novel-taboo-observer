import { useEffect, useState, useRef, useId, type ReactNode, type KeyboardEvent } from 'react';
import { PanelRightClose } from 'lucide-react';

const panels = ['comments', 'agents', 'context'] as const;
export type RightTab = (typeof panels)[number];
interface Props {
  visible: boolean;
  active: RightTab;
  count: number;
  pages: Record<RightTab, ReactNode>;
  onChange(page: RightTab): void;
  onClose(): void;
}

// Only mount a pane after its first visit. Keep unsent work when the
// author moves between the manuscript, comments and the reference picker.
function SidePane({ visible, children, id }: { visible: boolean; children: ReactNode; id: string }) {
  const [visited, mark] = useState(visible);
  useEffect(() => {
    if (visible) mark(true);
  }, [visible]);
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={id + '-tab'}
      hidden={!visible}
      className="assistant-pane"
    >
      {(visible || visited) && children}
    </div>
  );
}
export function AssistantPanel({ visible, active, count, pages, onChange, onClose }: Props) {
  const group = useId();
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (
      visible &&
      !document.querySelector('[aria-modal=true]') &&
      !document.activeElement?.closest('.right-panel [data-evidence]')
    )
      current.current?.focus({ preventScroll: true });
  }, [active, visible]);
  const switchTab = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
      return;
    const index = panels.indexOf(active);
    const next =
      event.key === 'ArrowLeft'
        ? panels[(index + panels.length - 1) % panels.length]
        : event.key === 'ArrowRight'
        ? panels[(index + 1) % panels.length]
        : event.key === 'Home'
        ? panels[0]
        : event.key === 'End'
        ? panels.at(-1)
        : undefined;
    if (!next && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (next) onChange(next);
    else onClose();
  };
  return (
    <aside aria-label="写作辅助" className="right-panel" hidden={!visible}>
      <div className="panel-heading">
        <div className="right-tabs" role="tablist" aria-label="写作辅助">
          {panels.map((page) => {
            const id = group + '-' + page,
              selected = page === active;
            return (
              <button
                key={page}
                ref={selected ? current : null}
                id={id + '-tab'}
                type="button"
                className={selected ? 'active' : ''}
                role="tab"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                aria-controls={id}
                onKeyDown={switchTab}
                onClick={() => onChange(page)}
              >
                {page === 'comments' ? (
                  <>
                    评论 <span>{count}</span>
                  </>
                ) : page === 'agents' ? (
                  '助手'
                ) : (
                  '参考材料'
                )}
              </button>
            );
          })}
        </div>
        <button type="button" aria-label="收起助手" className="close-panel" onClick={onClose}>
          <PanelRightClose size={16} />
        </button>
      </div>
      {panels.map((page) => (
        <SidePane key={page} id={group + '-' + page} visible={visible && page === active}>
          {pages[page]}
        </SidePane>
      ))}
    </aside>
  );
}
