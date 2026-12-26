import { describe, expect, it } from 'vitest';
import { combineStoryRoutes } from '../electron/main/navigation.js';
import type { StoryRoute } from '../src/shared/types.js';

const routes: StoryRoute[] = [
  {
    id: 'a',
    title: '追查来信',
    pitch: '主动追查',
    effect: '提高行动感',
    causalChain: ['拆信', '追踪'],
    tradeoffs: ['暴露身份'],
    risks: ['线索过快'],
    followUpImpact: '进入码头线',
    requiredSetup: ['旧邮戳'],
    firstChapterGoal: '抵达码头',
  },
  {
    id: 'b',
    title: '设局试探',
    pitch: '反向设局',
    effect: '提高悬疑感',
    causalChain: ['拆信', '放出假消息'],
    tradeoffs: ['节奏放缓'],
    risks: ['主角显得被动'],
    followUpImpact: '引出内鬼线',
    requiredSetup: ['知情同伴'],
    firstChapterGoal: '让同伴听到一个错误的地名',
  },
];

describe('navigation route decisions', () => {
  it('combines only after an explicit author note and keeps every tradeoff visible', () => {
    const combined = combineStoryRoutes(routes, '以追查为主，用假消息确认跟踪者。', 'combined');
    expect(combined.title).toContain('追查来信 + 设局试探');
    expect(combined.pitch).toBe('以追查为主，用假消息确认跟踪者。');
    expect(combined.causalChain).toEqual(['拆信', '追踪', '放出假消息']);
    expect(combined.tradeoffs).toEqual(['暴露身份', '节奏放缓']);
    expect(combined.requiredSetup).toEqual(['旧邮戳', '知情同伴']);
  });

  it('rejects an implicit or underspecified combination', () => {
    expect(() => combineStoryRoutes(routes.slice(0, 1), '组合', 'combined')).toThrow('至少选择两条');
    expect(() => combineStoryRoutes(routes, '  ', 'combined')).toThrow('需要说明');
  });
});

import { readDirections, parseObject } from '../electron/main/agents/structured-result.js';
import { directionMemo, nextScene, directionExcerpt } from '../src/shared/direction-notes.js';
import { authorInstruction } from '../src/shared/task-progress.js';
import type { CreativeTask, NavigationProposal, AgentRunRequest } from '../src/shared/types.js';

const request = { role: 'architect', objective: '保留信纸折痕。不要揭晓谁改了邮戳。' } as AgentRunRequest;
const response = (choices: StoryRoute[]) =>
  JSON.stringify({
    title: '选一场',
    diagnosis: '要不要拆信',
    recommendedGoal: '选第三条',
    highImpactQuestions: [],
    authorConstraints: ['不要揭晓谁改了邮戳。', '揭晓谁改了邮戳。'],
    routes: choices,
  });
it('推演不把仅改名或标点的重复答案当作多个选择，单独给出的代价不同则保留', () => {
  const clone = { ...routes[0], title: '改个标题', pitch: '主动 追查。' };
  const read = (choices: StoryRoute[]) => readDirections(request, response(choices), 'task', '准备');
  expect(() => read([routes[0], clone])).toThrow('不同的选择');
  const deduped = read([routes[0], clone, routes[1]]);
  expect(deduped.authorConstraints).toEqual(['不要揭晓谁改了邮戳。']);
  expect(deduped.routes.map((x) => x.title)).toEqual(['追查来信', '设局试探']);
  expect(deduped.recommendedGoal).not.toContain('第三条');
  expect(read([routes[0], { ...clone, tradeoffs: ['会伤害同伴'] }]).routes).toHaveLength(2);
  expect(() => read([{ ...clone, causalChain: [{}] as never }, routes[1]])).toThrow('因果');
  expect(() => readDirections({ ...request, role: 'navigator' }, response(routes), 'test', '准备')).toThrow(
    '一个明确的下一步'
  );
});
it('解析异常不把原文或解析器细节写入任务错误，兼容模型外层代码块', () => {
  for (const literal of ['[]', 'null', 'error {"正文秘密":"细节",}', '"奇怪的回应"']) {
    expect(() => parseObject(literal)).toThrow(/^助手没有返回完整的结果/);
  }
  expect(parseObject('说明\n{"title":"建议"}')).toEqual({ title: '建议' });
});
it('作者组合时不默认强行写第一条开场，转大纲或续写也保留否定限制和取舍', () => {
  const picked = combineStoryRoutes(routes, '只保留误导，不去码头。', 'new');
  expect(picked.firstChapterGoal).toBeUndefined();
  const plan = {
    status: 'confirmed',
    routes: [...routes, picked],
    selectedRouteIds: ['a', 'b'],
    selectedRouteId: 'new',
    authorConstraints: ['不要揭晓谁改了邮戳。'],
    resultTaskId: 't',
  } as NavigationProposal;
  const book = { proposals: [plan] };
  const old = {
    id: 't',
    title: routes[0].firstChapterGoal,
    description: picked.pitch,
    authorDecision: plan.authorConstraints![0],
  } as CreativeTask;
  expect(directionExcerpt(plan,'a')).toBeUndefined();
  expect(directionExcerpt({...plan,status:'rejected'},'new')).toBeUndefined();
  for (const text of [directionMemo(book, picked), nextScene(book, picked), authorInstruction(old, book), directionExcerpt(plan,'new')!.text]) {
    expect(text).toContain('只保留误导，不去码头。');
    expect(text).toContain('不要揭晓谁改了邮戳。');
    expect(text).not.toMatch(/抵达码头|追踪|知情同伴/);
  }
  expect(nextScene(book, picked)).toContain('已经发生');
  const chapter = { ...plan, selectedRouteIds: ['a'], selectedRouteId: 'a' };
  expect(
    authorInstruction({ ...old, title: '追查', description: routes[0].pitch }, { proposals: [chapter] })
  ).toContain('可选推进 · 拆信 → 追踪');
});
