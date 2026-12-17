import { useEffect } from 'react';
import type { WorkbenchApi } from '../shared/types';
import type { ProjectSession } from './project-session';

/** Watcher, focus and long-running jobs feed one per-window session. */
export function useProjectSignals(session: ProjectSession, api: WorkbenchApi, running: boolean) {
  useEffect(() => {
    const focus = () => {
      if (document.visibilityState !== 'hidden') void session.refresh();
    };
    const unsubscribe = api.onProjectChange(session.changed);
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('focus', focus);
      unsubscribe();
      session.invalidate();
    };
  }, [session, api]);
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const poll = async () => {
      await session.refresh();
      if (!cancelled) timer = window.setTimeout(() => void poll(), 15000);
    };
    let timer = window.setTimeout(() => void poll(), 15000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [running, session]);
}
