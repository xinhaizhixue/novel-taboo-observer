import { useEffect, useState, type ComponentType } from 'react';

/** Load infrequent pages on demand. Cache only the component, never book
 * props. A resource failure stays local and never reloads the workbench. */
export function deferredPanel<P extends object>(title: string, load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  return function Panel(props: P) {
    const [Page, setPage] = useState(() => ready);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Page || failed) return;
      let here = true;
      pending ??= load()
        .then((module) => (ready = module))
        .finally(() => {
          pending = undefined;
        });
      pending.then(
        (module) => {
          if (here) setPage(() => module);
        },
        () => {
          if (here) setFailed(true);
        }
      );
      return () => {
        here = false;
      };
    }, [Page, failed]);
    if (Page) return <Page {...props} />;
    if (failed)
      return (
        <section className="pending-panel" role="alert">
          <p>未能加载{title}。可以重试或返回写作。</p>
          <button onClick={() => setFailed(false)}>重新加载{title}</button>
        </section>
      );
    return (
      <p className="pending-panel" role="status">
        正在打开{title}…
      </p>
    );
  };
}

export const GitPanel = deferredPanel('版本', async () => (await import('./GitPanel')).GitPanel);
export const HelpPanel = deferredPanel('帮助', async () => (await import('./HelpPanel')).HelpPanel);
export const SettingsPanel = deferredPanel('设置', async () => (await import('./SettingsPanel')).SettingsPanel);
export const StylePanel = deferredPanel('风格', async () => (await import('./StylePanel')).StylePanel);

export const ReplacementForm = deferredPanel(
  '跨章替换',
  async () => (await import('./ReplacementForm')).ReplacementForm
);
