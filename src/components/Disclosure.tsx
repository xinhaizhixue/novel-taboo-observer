import { useId, useState, type ReactNode, type Ref } from 'react';
import { ChevronRight } from 'lucide-react';

/** A regular button in the tab order. A live update can change the label
 * without closing the section or moving keyboard focus. */
export function Disclosure({
  label,
  children,
  className = '',
  defaultOpen = false,
  keepMounted = false,
  triggerRef,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
  /** Anchor links need the destination in the DOM even while collapsed. */
  keepMounted?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={'disclosure ' + className}>
      <button
        type="button"
        className="disclosure-trigger"
        ref={triggerRef}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight aria-hidden="true" size={14} />
        <span>{label}</span>
      </button>
      <div id={id} data-reveal-panel={keepMounted || undefined} hidden={!open}>
        {(keepMounted || open) && children}
      </div>
    </div>
  );
}
