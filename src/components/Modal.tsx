import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const layers: HTMLElement[] = [];
function updateLayerFocus() {
  const root = document.getElementById('root');
  if (root) root.inert = layers.length > 0;
  layers.forEach((layer, i) => {
    layer.inert = i !== layers.length - 1;
  });
}

const controls = 'button,input:not([type=hidden]),textarea,select,summary,a[href],[tabindex]';
function available(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(controls)).filter(
    (item) =>
      !item.matches(':disabled') &&
      (!item.matches('[tabindex="-1"]') || item === document.activeElement) &&
      !item.closest('[hidden],[inert]') &&
      (item.checkVisibility?.({ visibilityProperty: true }) ?? true)
  );
}

export function Modal({
  title,
  onClose,
  locked = false,
  children,
}: {
  title: string;
  onClose(): void;
  locked?: boolean;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  const actions = useRef({ onClose, locked });
  useLayoutEffect(() => {
    actions.current = { onClose, locked };
  });
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const layer = dialog?.parentElement;
    if (!dialog || !layer) return;
    const previous = opener.current;
    layers.push(layer);
    updateLayerFocus();
    const top = () => layers.at(-1) === layer;

    // History and comparison tools can arrive after the first paint or disappear
    // during a save. Always give the dialog itself a safe keyboard fallback.
    const recover = () => {
      if (!top() || !dialog.isConnected) return;
      const active = document.activeElement;
      if (active !== dialog && dialog.contains(active) && !active?.matches(':disabled')) return;
      const body = dialog.querySelector<HTMLElement>('.modal-body')!;
      const choices = available(body);
      const target = choices.find((item) => item.hasAttribute('autofocus')) ?? choices[0] ?? dialog;
      if (active !== target) target.focus({ preventScroll: true });
    };
    const observer = new MutationObserver(recover);
    observer.observe(dialog, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden'],
    });
    recover();
    // Bubble after a nested listbox or editor has had a chance to consume Escape.
    const navigation = (event: KeyboardEvent) => {
      if (!top() || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (!actions.current.locked) {
          event.preventDefault();
          event.stopPropagation();
          actions.current.onClose();
        }
        return;
      }
      if (event.key !== 'Tab' || event.altKey || event.metaKey || event.ctrlKey) return;
      const items = available(dialog);
      event.preventDefault();
      if (!items.length) {
        dialog.focus();
        return;
      }
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
      items[next].focus();
    };
    document.addEventListener('keydown', navigation);
    return () => {
      observer.disconnect();
      document.removeEventListener('keydown', navigation);
      const wasTop = top();
      const index = layers.indexOf(layer);
      if (index >= 0) layers.splice(index, 1);
      updateLayerFocus();
      // React runs layout cleanup while the closing aria-modal node is still
      // attached. Restoring background focus at that point can leave assistive
      // technology scoped to a removed dialog. Respect any new focus target.
      if (wasTop && previous instanceof HTMLElement)
        queueMicrotask(() => {
          const topLayer = layers.at(-1);
          if (
            dialog.isConnected ||
            !previous.isConnected ||
            previous.closest('[inert]') ||
            (topLayer && !topLayer.contains(previous)) ||
            previous.matches(':disabled')
          )
            return;
          const active = document.activeElement;
          if (!active || active === document.body || dialog.contains(active))
            previous.focus({ preventScroll: true });
        });
    };
  }, []);
  return createPortal(
    <div className="modal-backdrop">
      <div className="modal" tabIndex={-1} ref={dialogRef} role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h3>{title}</h3>
          {!locked && (
            <button type="button" aria-label="关闭对话框" onClick={onClose}>
              <X size={17} />
            </button>
          )}
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body
  );
}
