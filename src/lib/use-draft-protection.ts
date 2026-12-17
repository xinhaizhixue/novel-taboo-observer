import { useCallback, useEffect } from 'react';
import type { Settings } from '../shared/types';
import { sameDraft, type BufferState, type DocumentSession } from './document-session';

/** The save clock follows typing. The backup clock follows the open, unsaved
 * document, so a slow disk or a series of failed writes cannot starve it. */
export function useDraftProtection(
  documents: DocumentSession,
  buffer: BufferState | null,
  settings: Pick<Settings, 'autosave' | 'recovery'>
) {
  const { enabled, delayMs, saveOnBlur } = settings.autosave;
  const { intervalMs } = settings.recovery;
  const unsaved = !!buffer && buffer.state !== 'saved';
  useEffect(() => {
    if (!enabled || !buffer || buffer.composing || buffer.state !== 'dirty') return;
    const failed = buffer.failedSaves ?? 0;
    const wait = failed ? Math.max(delayMs, 15_000 * 2 ** Math.min(failed - 1, 3)) : delayMs;
    const timer = window.setTimeout(() => {
      if (sameDraft(documents.current, buffer) && documents.current?.state === 'dirty') void documents.save();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [documents, buffer, enabled, delayMs]);

  const editor = buffer?.editorId;
  useEffect(() => {
    if (!unsaved) return;
    const timer = window.setInterval(() => {
      if (documents.current?.editorId === editor) void documents.protect('periodic-dirty-buffer');
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [documents, editor, unsaved, intervalMs]);

  const protectOnBlur = useCallback(() => {
    const current = documents.current;
    if (!current || current.composing || current.state === 'saved') return;
    void documents.protect('window-blur');
    if (saveOnBlur) void documents.save();
  }, [documents, saveOnBlur]);
  useEffect(() => {
    window.addEventListener('blur', protectOnBlur);
    return () => window.removeEventListener('blur', protectOnBlur);
  }, [protectOnBlur]);
  return protectOnBlur;
}
