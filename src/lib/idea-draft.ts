import type { DirectionExcerpt } from '../shared/direction-notes';
import { approaches, pointLimit, type Approach, type FreshDiscussion, type IdeaScope, type ReplyPoint } from '../shared/ideas';
import { manuscriptPath, pageCount, type IdeaPage, type IdeaReference } from '../shared/idea-pages';

export function pendingKey(scope: IdeaScope) {
  if ('study' in scope) return 'unsent-ideas.' + JSON.stringify([scope.study]);
  // Retain the existing key for projects with a known local copy.
  const owner = scope.localCopyId || { root: scope.projectRoot };
  return 'unsent-ideas.' + JSON.stringify([owner, scope.projectId, scope.workId]);
}

export interface QuestionDraft {
  input: string;
  angle: Approach;
  pages: IdeaPage[];
  // Restored references are unavailable to the sender until checked and chosen.
  resume: IdeaReference[];
  fromPages?: FreshDiscussion;
  point?: ReplyPoint;
  direction?: DirectionExcerpt;
  checkRoute: boolean;
  broken?: boolean;
}

const prefix = '\0idea-question-1\n';

export function storeQuestion(draft: QuestionDraft) {
  if (!draft.input && !draft.pages.length && !draft.resume.length && !draft.point) return '';
  if (!draft.input.startsWith(prefix) && !draft.direction && !draft.checkRoute && !draft.fromPages && !draft.point && draft.angle === 'talk' && !draft.pages.length && !draft.resume.length)
    return draft.input;
  // One write keeps the author's words and chapter versions together. Neither
  // the manuscript nor the text of the proposed route belongs in this cache.
  return prefix + JSON.stringify({
    input: draft.input, angle: draft.angle,
    ...(draft.fromPages && {fromPages:draft.fromPages}),
    ...(draft.point && {point:draft.point}),
    pages: (draft.resume.length ? draft.resume : draft.pages).map(({path, hash}) => ({path, hash})),
    route: !!draft.direction || draft.checkRoute,
  });
}

export function openQuestion(raw: string, direction: DirectionExcerpt | undefined, middle: string): QuestionDraft {
  const fresh: QuestionDraft = {
    input: raw || (direction ? middle : ''), angle: direction ? 'middle' : 'talk',
    pages: [], resume: [], direction, checkRoute: !!raw && !!direction,
  };
  if (!raw.startsWith(prefix)) return fresh;
  const broken = { ...fresh, input: '', broken: true, checkRoute: false };
  try {
    const saved = JSON.parse(raw.slice(prefix.length));
    const from=saved?.fromPages;
    const p=saved?.point;
    if(p!==undefined && (!p || typeof p.turn!=='string' || !/^talk-[a-f0-9-]{36}$/.test(p.turn) ||
      typeof p.revision!=='string' || !/^[a-f0-9]{64}$/.test(p.revision) ||
      !Number.isSafeInteger(p.start) || !Number.isSafeInteger(p.end) || p.start<0 ||
      p.end<=p.start || p.end-p.start>pointLimit || Object.keys(p).length!==4)) return broken;
    const specific=from && typeof from==='object' && Object.keys(from).length===2 &&
      typeof from.revision==='string' && /^[a-f0-9]{64}$/.test(from.revision) &&
      typeof from.reply==='string' && /^talk-[a-f0-9-]{36}$/.test(from.reply);
    if (typeof saved?.input !== 'string' ||
        (from !== undefined && from !== true && from !== 'author' && !specific)) return broken;
    const valid = Array.isArray(saved.pages) && saved.pages.length <= pageCount &&
      saved.pages.every((p: IdeaReference) => typeof p?.path === 'string' && manuscriptPath(p.path) &&
        typeof p.hash === 'string' && /^[a-f0-9]{64}$/.test(p.hash));
    return {
      ...fresh, input: saved.input, angle: typeof saved.angle === 'string' && Object.hasOwn(approaches, saved.angle) ? saved.angle : 'talk',
      resume: valid ? saved.pages.map(({path,hash}: IdeaReference) => ({path,hash})) : [],
      ...(saved.fromPages && {fromPages:saved.fromPages}),
      ...(p && {point:p}),
      checkRoute: !!direction || !!saved.route, broken: !valid,
    };
  } catch {
    return broken;
  }
}
