import { expect, it } from 'vitest';
import type { AgentTaskRecord, WritingMode, ContextPack, DeliveryCheck } from '../src/shared/types';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import {
  defaultDeliveryCheck,
  recentReadingTime,
  reviewCost,
  deliveryReview,
  previewSettingsChanged,
} from '../src/shared/review-policy';

const review = DEFAULT_SETTINGS.review;
it.each(['polish', 'compress', 'expand', 'dialogue'] as WritingMode[])(
  '单章 %s 默认一次检查，分组与审改仍需精读',
  (mode) => {
    expect(defaultDeliveryCheck(review, { mode }, 1)).toBe('changes');
    expect(defaultDeliveryCheck(review, { mode }, 2)).toBe('full');
    expect(defaultDeliveryCheck(review, { mode, commentIds: ['1'] }, 1)).toBe('full');
    expect(defaultDeliveryCheck({ ...review, afterWriter: false }, { mode }, 1)).toBe('manual');
    expect(defaultDeliveryCheck({ ...review, smallEdits: 'full' }, { mode }, 1)).toBe('full');
    expect(defaultDeliveryCheck({ ...review, smallEdits: 'manual' }, { mode }, 1)).toBe('manual');
  }
);
it('选段、续写、重写、复查和对照的范围不能混淆', () => {
  expect(defaultDeliveryCheck(review, { mode: 'baseline' }, 1)).toBe('manual');
  for (const mode of ['continue', 'rewrite', 'revise'] as const)
    expect(defaultDeliveryCheck(review, { mode }, 1)).toBe('full');
  expect(defaultDeliveryCheck(review, { mode: 'rewrite', passage: {} }, 1)).toBe('changes');
  expect(defaultDeliveryCheck(review, { mode: 'revise', passage: {} }, 1)).toBe('full');
  const trial = {
    mode: 'revise' as const,
    passage: {},
    readingRef: { runId: 'r', index: 0, range: 'selection' as const },
  };
  expect(defaultDeliveryCheck(review, trial, 1)).toBe('changes');
  expect(defaultDeliveryCheck({ ...review, smallEdits: 'manual' }, trial, 1)).toBe('manual');
  expect(defaultDeliveryCheck(review, { ...trial, commentIds: ['existing'] }, 1)).toBe('full');
  expect(defaultDeliveryCheck(review, { ...trial, passage: undefined }, 1)).toBe('full');
  expect(reviewCost('full', 2)).toContain('最多 2 组');
  expect(reviewCost('manual', 1)).toContain('不自动送审');
});
it('耗时只采样同书同类完成调用，手动或只有一次时不推测', () => {
  const reading = (seconds: number) =>
    ({
      role: 'observer',
      adapterId: 'codex',
      observation: 'manual',
      state: 'completed',
      model: 'm',
      startedAt: '2026-01-01',
      calls: [seconds, seconds].map((n) => ({
        startedAt: new Date(0).toISOString(),
        endedAt: new Date(n * 1000).toISOString(),
      })),
    } as AgentTaskRecord);
  expect(recentReadingTime([reading(5)], 'codex', 'full')).toBe('');
  const history = [
    reading(75),
    reading(55),
    reading(60),
    { ...reading(2), state: 'failed' },
    { ...reading(3), adapterId: 'claude' },
    { ...reading(4), model: 'other' },
    { ...reading(20), observation: 'selection' },
  ] as AgentTaskRecord[];
  expect(recentReadingTime(history, 'codex', 'manual')).toBe('');
  expect(recentReadingTime(history, 'codex', 'changes')).toBe('');
  expect(recentReadingTime(history, 'codex', 'full', 'm')).toBe('本书最近 3 次精读中位用时 2 分钟');
});

function pack(check: DeliveryCheck): ContextPack {
  const settings = DEFAULT_SETTINGS;
  return {
    id: 'example',
    task: '修订一段',
    createdAt: 't',
    budget: 100,
    characters: 0,
    items: [],
    gaps: [],
    role: 'writer',
    plan: {
      version: 'v',
      signature: 's',
      methods: [],
      criteria: [],
      model: settings.agents.codexWriterModel || undefined,
      effort: settings.agents.writerReasoning,
      intent: { adapterId: 'codex', completionCriteria: [] },
      after: deliveryReview(settings, check),
    },
  };
}
it('只让会影响这轮调用的模型或审阅设置使材料预览过期', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  expect(previewSettingsChanged(null, settings)).toBe(false);
  expect(previewSettingsChanged({ ...pack('full'), plan: undefined }, settings)).toBe(false);
  expect(previewSettingsChanged(pack('full'), settings)).toBe(false);
  settings.agents.codexReviewModel = 'other-model';
  expect(previewSettingsChanged(pack('manual'), settings)).toBe(false);
  expect(previewSettingsChanged(pack('full'), settings)).toBe(true);
  expect(previewSettingsChanged(pack('changes'), settings)).toBe(true);
  settings.agents.codexWriterModel = 'another-writer';
  expect(previewSettingsChanged(pack('manual'), settings)).toBe(true);
});
it('整章预览识别审稿助手、精读力度和窗口变化，片段检查使用固定力度', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.agents.reviewReasoning = settings.agents.reviewReasoning === 'high' ? 'medium' : 'high';
  expect(previewSettingsChanged(pack('changes'), settings)).toBe(false);
  expect(previewSettingsChanged(pack('full'), settings)).toBe(true);
  settings.agents.reviewReasoning = DEFAULT_SETTINGS.agents.reviewReasoning;
  settings.observer.adapter = 'claude';
  expect(previewSettingsChanged(pack('full'), settings)).toBe(true);
  settings.observer.adapter = DEFAULT_SETTINGS.observer.adapter;
  settings.review.window++;
  expect(previewSettingsChanged(pack('full'), settings)).toBe(true);
});

it('单章试读是可选的一次请求，不能把选段和其他编辑阅读用作估计', () => {
  const policy = deliveryReview(DEFAULT_SETTINGS, 'reader');
  expect(policy).toMatchObject({ check: 'reader', effort: 'medium' });
  expect(reviewCost('reader', 1)).toContain('试读本章 1 次');
  const reader = {
    role: 'observer', state: 'completed', observation: 'selection', readingLens: 'reader', adapterId: 'codex',
    startedAt: '2026-01-01', calls: [{ startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:15Z' }],
  } as AgentTaskRecord;
  expect(recentReadingTime([reader, reader], 'codex', 'reader')).toContain('15 秒');
  expect(recentReadingTime([reader, { ...reader, readingLens: 'editor' }], 'codex', 'reader')).toBe('');
  expect(recentReadingTime([reader, reader], 'codex', 'changes')).toBe('');
});
