import { useLayoutEffect, useMemo, useRef } from 'react';
import type { ProjectState, WorkbenchApi } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import type { DocumentSession } from './document-session';
import type { ProjectSession } from './project-session';
import { UnsentText } from './unsent-text';

export function useUnsent(
  api: WorkbenchApi,
  project: ProjectState | null,
  bookKey: string,
  documents: DocumentSession,
  session: ProjectSession
) {
  const store = useMemo(
    () => new UnsentText(api, project && String(api.platform) !== 'browser' ? viewScope(project) : undefined),
    [api, bookKey]
  );
  const live = useRef(store);
  useLayoutEffect(() => {
    live.current = store;
    if (project) store.retain(project.files, project.chapterKeys);
  }, [store, project?.files, project?.chapterKeys]);
  useLayoutEffect(() => {
    void store.retention?.start();
    return () => store.retention?.dispose();
  }, [store]);
  useLayoutEffect(() => {
    let composing: EventTarget | null = null;
    const start = (event: CompositionEvent) => {
      composing = event.target;
    };
    const finish = () => {
      composing = null;
    };
    document.addEventListener('compositionstart', start, true);
    document.addEventListener('compositionend', finish, true);
    const unbind = api.onPrepareClose(async (choice) => {
      const current = live.current,
        epoch = session.epoch;
      if (session.switching) return 'changed';
      if (composing instanceof HTMLElement && composing.isConnected) return 'composing';
      const draft = await documents.prepareClose();
      if (draft !== 'ready') return draft;
      if (session.switching || current !== live.current || epoch !== session.epoch) return 'changed';
      const result = await current.retention?.prepareClose(choice);
      if (session.switching || current !== live.current || epoch !== session.epoch) return 'changed';
      return result ?? 'ready';
    });
    return () => {
      document.removeEventListener('compositionstart', start, true);
      document.removeEventListener('compositionend', finish, true);
      unbind();
    };
  }, [api, documents, session]);
  return store;
}
