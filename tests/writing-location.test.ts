import { it, expect } from 'vitest';
import { writingLocation } from '../electron/main/writing-location.js';
import { discussionLocation, writingResume } from '../src/lib/writing-resume';
import type { BufferState } from '../src/lib/document-session';
import { resumeChapter } from '../src/shared/creative-actions.js';
import type { NovelEvent, ProjectFile, ProjectState } from '../src/shared/types.js';

it('批量交付按本部章节先后还原停笔处，不受回看的旧文件或另一部影响', () => {
  const files = ['一', '五', '十'].map(
    (key, index) =>
      ({
        path: 'manuscript/第一卷/第' + key + '章.md',
        hash: String(index),
        category: 'manuscript',
        bodyCharacters: 100,
      } as ProjectFile)
  );
  const [first, middle, last] = files.map((file) => file.path);
  const hidden = 'manuscript/work-2/other.md';
  const events = [
    {
      type: 'agent.task',
      payload: {
        role: 'writer',
        state: 'completed',
        changedFiles: [last, middle, first, hidden],
        deliveryHashes: { [first]: '0', [middle]: '1', [last]: '2', [hidden]: '3' },
      },
    },
    { type: 'project.position', source: 'system', payload: { filePath: first } },
    { type: 'project.position', source: 'system', payload: { filePath: hidden } },
    {
      type: 'agent.task',
      payload: { role: 'writer', state: 'failed', changedFiles: [first], deliveryHashes: { [first]: '0' } },
    },
  ] as unknown as NovelEvent[];
  const location = writingLocation(events, files);
  expect(location).toEqual({ lastWritten: last, lastViewed: first });
  const book = { files, continueCard: { ...location, lastFile: middle } } as unknown as ProjectState;
  expect(resumeChapter(book)).toBe(last);
  files[2].unreadable = true;
  expect(resumeChapter(book)).toBe(middle);
});

it('停笔点只跟随本书当前副本的未存正文。翻阅、审稿、新书同名稿和规划均不接管', () => {
  const saved = 'manuscript/本章.md',
    other = 'manuscript/另一章.md',
    note = 'planning/提纲.md';
  const book = {
    manifest: { activeWorkId: 'w1', projectId: 'p1' },
    root: '/example',
    localCopyId: 'copy',
    manuscriptStats: { draftedChapterCount: 0 },
    files: [saved, other, note].map((path) => ({
      path,
      category: path === note ? 'planning' : 'manuscript',
      bodyCharacters: 0,
    })),
    continueCard: { lastWritten: saved },
  } as unknown as ProjectState;
  const draft = {
    projectRoot: '/example',
    projectId: 'p1',
    localCopyId: 'copy',
    workId: 'w1',
    path: other,
    state: 'dirty',
  } as BufferState;
  expect(writingResume(book, draft)).toMatchObject({
    fresh: false,
    chapter: other,
    tail: other,
    active: draft,
  });
  for (const overrides of [
    { state: 'saved' },
    { state: 'observer-running' },
    { projectRoot: '/else' },
    { localCopyId: 'other' },
    { workId: 'w2' },
    { projectId: 'p2' },
    { path: note },
  ]) {
    expect(writingResume(book, { ...draft, ...overrides } as BufferState)).toMatchObject({
      fresh: true,
      chapter: saved,
      active: undefined,
    });
  }
});

it('回改第二章之后，写作进度仍在末章。排除后置空章、不可读文件和另一部，回改目标可单独选择', () => {
  const paths = ['第一章', '第二章', '第三章', '第四章', '第五章'].map((t) => 'manuscript/a/' + t + '.md');
  const other = 'manuscript/b/第六章.md';
  const book = {
    manifest: { activeWorkId: 'a', projectId: 'p', works: [{ id: 'a', manuscriptRoot: 'manuscript/a' }] },
    root: '/novel',
    localCopyId: 'c',
    manuscriptStats: { draftedChapterCount: 3 },
    files: [...paths, other].map((path, i) => ({
      path,
      category: 'manuscript',
      unreadable: i === 4,
      bodyCharacters: i === 3 ? 0 : 10,
      hash: 'v' + i,
    })),
    continueCard: { lastWritten: paths[1] },
  } as ProjectState;
  expect(writingResume(book)).toMatchObject({
    chapter: paths[2],
    tail: paths[2],
    edited: paths[1],
    end: paths[2],
  });
  expect(writingResume(book, null, paths[1]).chapter).toBe(paths[1]);
  expect(writingResume(book, null, other).chapter).toBe(paths[2]);
  const dirty = {
    projectRoot: '/novel',
    projectId: 'p',
    workId: 'a',
    localCopyId: 'c',
    path: paths[0],
    state: 'dirty',
  } as BufferState;
  expect(writingResume(book, dirty, paths[2])).toMatchObject({ chapter: paths[0], active: dirty });
  book.continueCard.lastWritten = paths[3];
  expect(writingResume(book)).toMatchObject({ chapter: paths[3], empty: true, tail: paths[2] });
});

it('等搭档时新建了下一章，只把当前打开的同部空章作为可选去处。原稿指定的位置不自动改变',()=>{
  const [from,next,elsewhere]=['a/第一章','a/第二章','b/第二章'].map(name=>'manuscript/'+name+'.md');
  const book={
    manifest:{activeWorkId:'a',projectId:'p',works:[{id:'a',manuscriptRoot:'manuscript/a'}]},
    root:'/book',localCopyId:'c',manuscriptStats:{draftedChapterCount:1},
    files:[from,next,elsewhere].map(path=>({path,category:'manuscript',hash:'saved',bodyCharacters:path===from?80:0})),
    continueCard:{lastWritten:next},
  } as ProjectState;
  const draft={
    projectRoot:'/book',workId:'a',projectId:'p',localCopyId:'c',path:next,state:'saved',
    diskHash:'saved',content:'# 第二章',savedContent:'# 第二章',
  } as BufferState;
  expect(discussionLocation(book,draft,from)).toEqual({kind:'moved',from,next});
  expect(discussionLocation(book,draft,next)).toEqual({kind:'ready',chapter:next});
  expect(discussionLocation(book,draft)).toEqual({kind:'ready',chapter:next});
  const moved={kind:'moved',from};
  for (const delta of [
    {diskHash:'other'},{content:'正文',savedContent:'正文'},{state:'dirty'},{state:'saving'},
    {composing:true},{path:elsewhere},{workId:'b'},{localCopyId:'other'},{projectRoot:'/other'},
    {conflict:{diskContent:'另一个版本',actualHash:'v2'}},
  ]) expect(discussionLocation(book,{...draft,...delta} as BufferState,from)).toEqual(moved);
  expect(discussionLocation(book,null,from)).toEqual(moved);
  expect(discussionLocation(book,draft,elsewhere)).toEqual({kind:'moved',from:elsewhere});
  book.files[1].bodyCharacters=60;
  expect(discussionLocation(book,draft,from)).toEqual(moved);
  book.files=[];
  expect(discussionLocation(book,draft,from)).toEqual(moved);
  expect(discussionLocation(book,null)).toEqual({kind:'empty'});
});
