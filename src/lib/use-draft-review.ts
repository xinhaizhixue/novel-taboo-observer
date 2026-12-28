import { batchControl } from './review-resume';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { EditorView } from '@codemirror/view';
import type {
  AgentAdapterInfo,
  AnalysisSnapshot,
  ObserverComment,
  RecheckPin,
  ProjectState,
  Settings,
  WorkbenchApi,
} from '../shared/types';
import { pinRecheck } from '../shared/recheck';
import type { originalComparison } from '../shared/review-selection';
import { changedCharacters } from '../shared/manuscript';
import { editedRange, proofHints, type ProofHint } from '../shared/proofreading';
import { matchesSpot, prepareInquiry, priorInquiry, type Inquiry } from './passage-inquiry';
import { QUESTION_LIMIT } from '../shared/reading-question';
import { selectedPassage } from './selection-passage';
import { viewScope } from '../shared/work-scope';
import { documentScope, sameDraft, type DocumentSession, type BufferState } from './document-session';
import { ModelRequest } from './model-request';
import { characters, errorMessage, sha256 } from './format';

type Options = {
  api: WorkbenchApi;
  documents: DocumentSession;
  project: ProjectState | null;
  bookKey: string;
  settings: Settings;
  agents: AgentAdapterInfo[];
  buffer: BufferState | null;
  editorRef: RefObject<EditorView | null>;
  writerOwnsCurrentBuffer: boolean;
  refresh(): Promise<void>;
  setNotice(value: { kind: 'info' | 'error'; text: string }): void;
  showComments(): void;
};
type ReviewSession = Awaited<ReturnType<WorkbenchApi['observerSession']>>;

export function useDraftReview({
  api,
  documents,
  project,
  bookKey,
  settings,
  agents,
  buffer,
  editorRef,
  writerOwnsCurrentBuffer,
  refresh,
  setNotice,
  showComments,
}: Options) {
  const [observer, setObserver] = useState<ReviewSession>({
    active: false,
    count: 0,
    budget: settings.observer.sessionSoftBudget,
  });
  const [localCheck, setLocalCheck] = useState<{ draft: BufferState; hints: ProofHint[] }>();
  const [inquiry, openInquiry] = useState<Inquiry>();
  const [askError, setAskError] = useState('');
  const [displaySpot, setDisplaySpot] = useState<{
    id: string;
    editorId: BufferState['editorId'];
    version: number;
    hash: string;
  }>();
  const [pending, setPending] = useState<string | null>(null);
  const [question, setQuestion] = useState<{ id: string; run?: string }>();
  const [observerError, setObserverError] = useState<string | null>(null);
  const observerRequest = useRef<ModelRequest | null>(null);
  const lastAnalyzed = useRef('');
  const lastTyped = useRef<BufferState | null>(null);
  const lastAnalysisAt = useRef(0);
  const lastTerminal = useRef<string | null>(null);
  const currentBook = useRef(bookKey);
  const observerAdapter = settings.observer.adapter;
  const running = useMemo(
    () =>
      project?.agentTasks.find(
        (item) => item.role === 'observer' && ['queued', 'running'].includes(item.state)
      ),
    [project?.agentTasks]
  );
  const observerTaskId = running?.id ?? pending;
  const activeBatch = project?.reviewProgress?.status === 'running' ? project.reviewProgress : undefined;
  const observerRunning = !!observerTaskId || !!activeBatch;
  const readingReport = useMemo(
    () => (running ? project?.reviews?.find((row) => row.taskId === running.id) : undefined),
    [running, project?.reviews]
  );
  const explaining = running
    ? running.observation === 'explain'
      ? running.commentIds?.[0]
      : undefined
    : pending
    ? question?.id
    : undefined;
  const explanationFailure =
    !observerRunning && question && observerError
      ? { id: question.id, error: errorMessage(observerError) }
      : undefined;

  const resetReview = useCallback(() => {
    observerRequest.current = null;
    setPending(null);
    setQuestion(undefined);
    openInquiry(undefined);
    setDisplaySpot(undefined);
    lastTerminal.current = null;
    setObserverError(null);
    setLocalCheck(undefined);
    lastTyped.current = null;
    lastAnalysisAt.current = 0;
    lastAnalyzed.current = '';
  }, []);
  useLayoutEffect(() => {
    currentBook.current = bookKey;
    resetReview();
  }, [bookKey, resetReview]);

  useLayoutEffect(() => {
    lastTyped.current = null;
    openInquiry(undefined);
    setDisplaySpot(undefined);
    lastAnalyzed.current = buffer?.content ?? '';
    lastAnalysisAt.current = Date.now();
    setLocalCheck(undefined);
    setObserverError(null);
  }, [bookKey, buffer?.editorId, buffer?.path]);

  const reviewEvent = useCallback((id: string, state: string, error?: string) => {
    if (!state) return;
    setQuestion((active) => (active?.run && active.run !== id ? undefined : active));
    if (state === 'running' || state === 'queued') {
      setPending(id);
      setObserverError(null);
      return;
    }
    lastTerminal.current = id;
    setPending((active) => (active === id ? null : active));
    setObserverError(state === 'failed' ? error || '未能完成本次审阅。' : null);
  }, []);
  useEffect(() => {
    if (!pending) return;
    const task = project?.agentTasks.find((row) => row.id === pending && row.role === 'observer');
    if (task && !['queued', 'running'].includes(task.state)) reviewEvent(task.id, task.state, task.error);
  }, [pending, project?.agentTasks, reviewEvent]);

  // A follow-up belongs to a pinned comment. Loading a different buffer to
  // ask about it would lose the reviewer's place, choices and reading position.
  const explain = async (note: ObserverComment) => {
    if (!project || currentBook.current !== bookKey || observerRequest.current || observerRunning)
      throw new Error('请等当前审阅结束，再解释这条意见。');
    if (!agents.some((agent) => agent.id === observerAdapter && agent.available))
      throw new Error('当前审阅助手不可用，请在设置里检查连接。');
    const { filePath, snapshotHash } = note.anchor;
    const scope = viewScope(project);
    const request = new ModelRequest(api);
    observerRequest.current = request;
    setQuestion({ id: note.id });
    setPending(request.id);
    setObserverError(null);
    try {
      const disk = await api.readFile(filePath, scope);
      if (observerRequest.current !== request || currentBook.current !== bookKey) return;
      const current = documents.current;
      if (
        disk.hash !== snapshotHash ||
        (current?.path === filePath &&
          (current.composing ||
            current.conflict ||
            current.content !== disk.content ||
            current.diskHash !== disk.hash))
      )
        throw new Error('稿件有改动，请保存并核对当前意见后再解释。');
      const snapshot: AnalysisSnapshot = {
        id: crypto.randomUUID(),
        filePath,
        content: disk.content,
        hash: disk.hash,
        editorVersion: current?.path === filePath ? current.version : 0,
        createdAt: new Date().toISOString(),
      };
      const task = await request.run((requestId) =>
        api.runObserver({
          requestId,
          ...scope,
          adapterId: observerAdapter,
          snapshot,
          mode: 'explain',
          commentId: note.id,
          explanationPin: pinRecheck(note),
        })
      );
      if (request.cancelled || observerRequest.current !== request) return;
      setQuestion({ id: note.id, run: task.id });
      setPending(
        ['running', 'queued'].includes(task.state) && lastTerminal.current !== task.id ? task.id : null
      );
      if (task.state === 'failed') setObserverError(task.error || '这次未能解释意见。');
      if (task.reused) {
        setNotice({ kind: 'info', text: '已在原意见下展开上次解释，本次未调用模型。' });
        await refresh();
      }
    } catch (error) {
      if (observerRequest.current === request) {
        setPending(null);
        if (!request.cancelled) throw error;
      }
    } finally {
      if (observerRequest.current === request) observerRequest.current = null;
    }
  };

  const askSelection = async (id?: string) => {
    const draft = documents.current;
    if (!draft || currentBook.current !== bookKey || draft.composing || draft.conflict) {
      setNotice({ kind: 'info', text: '请先结束选字或处理当前稿的冲突。' });
      return;
    }
    try {
      const selected = id
        ? undefined
        : await selectedPassage(documents, editorRef, 'read', (text) => setNotice({ kind: 'info', text }));
      const inquiry = id
        ? await priorInquiry(
            draft,
            project?.agentTasks.find((t) => t.id === id)
          )
        : selected
        ? prepareInquiry(draft, selected)
        : undefined;
      if (inquiry && sameDraft(documents.current, draft) && currentBook.current === bookKey) {
        setAskError('');
        openInquiry(inquiry);
      }
    } catch (error) {
      if (currentBook.current === bookKey) setNotice({ kind: 'info', text: errorMessage(error) });
    }
  };

  const analyze = useCallback(
    async (
      mode: 'automatic' | 'manual' | 'selection' | 'review' = 'manual',
      recheckPins?: RecheckPin[],
      ask?: { target: Inquiry; text: string; selectedOnly?: true },
      lens?: 'reader' | 'editor',
      comparison?: NonNullable<ReturnType<typeof originalComparison>>
    ) => {
      const buffer = documents.current;
      if (!buffer || currentBook.current !== bookKey || observerRequest.current) return;
      if (buffer.composing) {
        if (mode !== 'automatic') setNotice({ kind: 'info', text: '请先完成选字再检查正文。' });
        return;
      }
      if (!buffer.path.startsWith('manuscript/')) {
        if (mode !== 'automatic')
          setNotice({ kind: 'info', text: '精读只检查正文。要推演剧情或核对设定，可以打开写作助手。' });
        return;
      }
      if (observerRunning) {
        if (mode !== 'automatic') setNotice({ kind: 'info', text: '正在审阅。请等本次结束后再检查。' });
        return;
      }
      const adapter = agents.find((item) => item.id === observerAdapter && item.available)?.id;
      if (!adapter) {
        setNotice({
          kind: 'error',
          text: `选定的 ${
            agents.find((item) => item.id === observerAdapter)?.name || observerAdapter
          } 当前不可用，请在评论面板检查连接或选择其他助手。`,
        });
        return;
      }
      if (
        ask &&
        (mode !== 'selection' ||
          !sameDraft(buffer, ask.target.draft) ||
          !!buffer.conflict ||
          !ask.text.trim() ||
          ask.text.length > QUESTION_LIMIT)
      ) {
        setAskError('正文或问题已变化，请核对当前稿并重新选段。');
        return;
      }
      const request = new ModelRequest(api);
      observerRequest.current = request;
      setQuestion(undefined);
      setPending(request.id);
      setObserverError(null);
      if (ask) setAskError('');
      let submitted = false;
      if (mode !== 'automatic') showComments();
      try {
        const selection = lens
          ? { start: 0, end: buffer.content.length, hash: await sha256(buffer.content) }
          : ask
          ? ask.target.passage
          : mode === 'selection'
          ? await selectedPassage(documents, editorRef, 'read', (text) => setNotice({ kind: 'info', text }))
          : undefined;
        if (mode === 'selection' && !selection) {
          setPending(null);
          return;
        }
        const recent = mode === 'automatic' ? editedRange(lastAnalyzed.current, buffer.content) : undefined;
        if (mode === 'automatic') {
          lastAnalyzed.current = buffer.content;
          lastAnalysisAt.current = Date.now();
          if (!recent) {
            setPending(null);
            return;
          }
        }
        const hash = selection?.hash ?? (await sha256(buffer.content));
        if (!sameDraft(documents.current, buffer)) throw new Error('正文已经更新，请按当前版本再检查。');
        const snapshot: AnalysisSnapshot = {
          id: crypto.randomUUID(),
          filePath: buffer.path,
          content: buffer.content,
          hash,
          editorVersion: buffer.version,
          selection: selection ? { start: selection.start, end: selection.end } : recent,
          createdAt: new Date().toISOString(),
        };
        request.check();
        // A manual reading is tied to a version. Flush an enabled autosave
        // before sending it. The main process alone assembles review material.
        if (
          (mode === 'manual' || mode === 'review') &&
          settings.autosave.enabled &&
          !(await documents.save('before-review'))
        )
          throw new Error('这版正文未保存，暂未发起精读。请先核对当前稿。');
        if (!sameDraft(documents.current, buffer)) throw new Error('正文已经更新，请按当前版本再检查。');
        if (documents.current?.composing) throw new Error('请先完成选字再检查正文。');
        request.check();
        // Reviewing must not replace hand-edited Writer materials or notes.
        if (observerRequest.current !== request) return;
        const task = await request.run((requestId) =>
          api.runObserver({
            requestId,
            ...documentScope(buffer),
            adapterId: adapter,
            snapshot,
            recheckPins,
            ...comparison,
            question: ask?.text.trim(),
            selectedOnly: ask?.selectedOnly,
            lens,
            mode,
          })
        );
        if (request.cancelled || observerRequest.current !== request) return;
        submitted = true;
        if (mode === 'selection' && sameDraft(documents.current, buffer)) {
          setDisplaySpot({ id: task.id, editorId: buffer.editorId, version: buffer.version, hash });
          if (ask) openInquiry(undefined);
        } else if (mode === 'automatic') setDisplaySpot(undefined);
        if (task.reused && mode !== 'automatic')
          setNotice({ kind: 'info', text: '这份稿件和材料没有变化，已沿用上次检查，本次未调用模型。' });
        setPending(task.state === 'running' && lastTerminal.current !== task.id ? task.id : null);
        const next = await api.observerSession('status', documentScope(buffer));
        if (currentBook.current !== bookKey || observerRequest.current !== request) return;
        setObserver(next);
        if (documents.current?.editorId === buffer.editorId && documents.current?.path === buffer.path) {
          lastAnalyzed.current = buffer.content;
          lastAnalysisAt.current = Date.now();
        }
      } catch (error) {
        if (observerRequest.current === request) {
          if (request.cancelled) return;
          const text = errorMessage(error);
          if (!submitted) {
            setPending(null);
            if (ask) setAskError(text);
          }
          // A session counter failure cannot undo a submitted review. Keep its stop control.
          setNotice({ kind: 'error', text: submitted ? '已发起检查，未刷新审阅用量。' + text : text });
        }
      } finally {
        if (observerRequest.current === request) observerRequest.current = null;
      }
    },
    [
      agents,
      api,
      documents,
      editorRef,
      observerAdapter,
      observerRunning,
      settings.autosave.enabled,
      bookKey,
      setNotice,
      showComments,
    ]
  );

  const cancelObserver = useCallback(
    async (control: 'stop' | 'boundary' = 'stop') => {
      if ((!observerTaskId && !activeBatch) || bookKey !== currentBook.current) return;
      try {
        if (activeBatch && project) {
          const result = await api.reviewBatch({
            ...viewScope(project),
            ...batchControl(activeBatch, control === 'boundary'),
          });
          if (bookKey === currentBook.current)
            setNotice({
              kind: 'info',
              text:
                result.status === 'running'
                  ? result.pauseAtBoundary
                    ? '将读完本组再暂停。'
                    : '已取消预约，将继续读后面的组。'
                  : result.status === 'paused'
                  ? '分组审阅已停止，读完的组已保留。'
                  : '本轮分组审阅已结束。',
            });
          return;
        }
        if (control === 'boundary' || !observerTaskId) return;
        const request = observerRequest.current;
        if (request?.id === observerTaskId) await request.cancel();
        else await api.cancelAgent(observerTaskId);
        setPending(null);
        setNotice({ kind: 'info', text: explaining ? '已停止解释，原意见仍保留。' : '本轮审阅已停止。' });
      } catch (error) {
        setNotice({ kind: 'error', text: errorMessage(error) });
      } finally {
        await refresh();
      }
    },
    [api, observerTaskId, refresh, setNotice, explaining, activeBatch, project, bookKey]
  );

  useEffect(() => {
    if (
      !observer.active ||
      !!inquiry ||
      buffer?.composing ||
      observerRunning ||
      writerOwnsCurrentBuffer ||
      !buffer?.path.startsWith('manuscript/') ||
      settings.observer.mode === 'manual'
    )
      return;
    if (settings.observer.inline === 'local') {
      const timer = window.setTimeout(() => {
        if (!sameDraft(documents.current, buffer)) return;
        setLocalCheck({ draft: buffer, hints: proofHints(buffer.content) });
      }, Math.min(settings.observer.idleMs, 2500));
      return () => window.clearTimeout(timer);
    }
    if (!sameDraft(lastTyped.current, buffer) || buffer.conflict) {
      lastAnalyzed.current = buffer.content;
      return;
    }
    if (observer.count >= observer.budget) return;
    const currentCharacters = characters(buffer.content);
    if (currentCharacters < 30) return;
    const changed = changedCharacters(lastAnalyzed.current, buffer.content);
    const completedParagraph = changed >= 30 && /\n\s*\n\s*$/.test(buffer.content);
    if (changed < settings.observer.changedCharacters && !completedParagraph) return;
    const wait = Math.max(
      settings.observer.idleMs,
      settings.observer.minimumIntervalMs - (Date.now() - lastAnalysisAt.current)
    );
    const timer = window.setTimeout(() => {
      if (sameDraft(documents.current, buffer)) void analyze('automatic');
    }, wait);
    return () => window.clearTimeout(timer);
  }, [
    analyze,
    inquiry,
    documents,
    buffer?.path,
    buffer?.editorId,
    buffer?.composing,
    buffer?.version,
    buffer?.conflict,
    buffer?.content,
    observer.active,
    observer.count,
    observer.budget,
    settings.observer.inline,
    observerRunning,
    writerOwnsCurrentBuffer,
    settings.observer.changedCharacters,
    settings.observer.idleMs,
    settings.observer.minimumIntervalMs,
    settings.observer.mode,
  ]);

  const toggleObserver = async () => {
    lastTyped.current = null;
    lastAnalyzed.current = documents.current?.content || '';
    try {
      const next = await api.observerSession(observer.active ? 'stop' : 'start', viewScope(project));
      if (bookKey === currentBook.current) setObserver(next);
    } catch (error) {
      if (bookKey === currentBook.current) setNotice({ kind: 'error', text: errorMessage(error) });
    }
  };
  const updateContent = (content: string) => {
    if (!buffer || !documents.input(buffer, content)) return;
    lastTyped.current = documents.current;
  };
  const localHints =
    observer.active &&
    settings.observer.mode !== 'manual' &&
    settings.observer.inline === 'local' &&
    localCheck &&
    sameDraft(buffer, localCheck.draft)
      ? localCheck.hints
      : [];
  const selectedSpot = useMemo(() => {
    if (
      !buffer ||
      !displaySpot ||
      buffer.conflict ||
      buffer.editorId !== displaySpot.editorId ||
      buffer.version !== displaySpot.version
    )
      return;
    return project?.agentTasks.find((t) => t.id === displaySpot.id && matchesSpot(t, buffer, displaySpot.hash));
  }, [
    buffer?.path,
    buffer?.workId,
    buffer?.editorId,
    buffer?.version,
    buffer?.conflict,
    displaySpot,
    project?.agentTasks,
  ]);
  return {
    selectedSpot,
    inquiry,
    askError,
    askSelection,
    cancelInquiry: () => openInquiry(undefined),
    sendInquiry: async (text: string, selectedOnly?: true) => {
      if (inquiry) await analyze('selection', undefined, { target: inquiry, text, selectedOnly });
    },
    observer,
    setObserver,
    observerAdapter,
    observerRunning,
    observerTaskId,
    readingTask: running,
    readingReport,
    activeBatch,
    explaining,
    explanationFailure,
    explain,
    observerError,
    localHints,
    reviewEvent,
    resetReview,
    analyze,
    cancelObserver: () => cancelObserver(),
    toggleBoundary: () => cancelObserver('boundary'),
    toggleObserver,
    updateContent,
  };
}
