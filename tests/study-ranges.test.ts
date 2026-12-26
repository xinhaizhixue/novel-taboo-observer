import { expect, it } from 'vitest';
import { batchPlan, serialRun } from '../src/shared/study-batches';
import { parseBriefs, type StudyNotebook, type StudyAttempt, type StudyItem } from '../src/shared/writing-study';

function series(common = 0): StudyNotebook {
  const prefix = common ? '【连载】共同前史 ' + common : '【连载】分线';
  const briefs = parseBriefs(prefix + Array.from({ length: 50 }, (_, i) =>
    '\n【试写】q' + (i+1) + ' 标题\n【要求】续写').join(''));
  return { id:'id', title:'样本', created:'time', items: briefs.map(brief =>
    ({ brief, hash: brief.number, attempts: [] })) };
}
function done(item: StudyItem, method: 'B'|'D'|'E'|'noLookup') {
  const hash = method + item.hash;
  const attempt: StudyAttempt = {
    id: hash, state: 'completed', method, briefHash:item.hash, model:'mock', effort:'high',
    stage:'完成', started:'time', finalHash:hash,
    steps:[{ stage:'初稿', hash, text: method+'文字', copy:hash, reviewedHash:hash,
      task: { id:hash, role:'writer',state:'completed', startedAt:'time' } }],
  };
  item.attempts.push(attempt);
  return attempt;
}
it('连载不同路线各自接写，遇到中断不跳过，也不能换模型偷用前文', () => {
  const book = series();
  for (const item of book.items.slice(0,26)) done(item,'E');
  const next = () => serialRun(book,'E','mock','high');
  expect(next().choices[3]).toEqual({ chapter:30, number:'q30', maximum:20 });
  expect(serialRun(book,'B','mock','high').choices[0].chapter).toBe(1);
  expect(serialRun(book,'B','mock','high').choices.at(-1)).toEqual({ chapter:30, number:'q30', maximum:149 });
  expect(serialRun(book,'E','other','high').blocked).toBe('q1');
  expect(serialRun(book,'E','mock','medium').blocked).toBe('q1');
  done(book.items[26],'E').state = 'interrupted';
  expect(next()).toEqual({ choices:[], blocked:'q27' });
  done(book.items[26],'E');
  expect(next().choices[0].number).toBe('q28');
  book.items[2].hash = 'changed';
  expect(next().blocked).toBe('q3');
});
it('共同前史没有齐备时不能跨过，另存复查不可整批发起', () => {
  const book = series(2);
  done(book.items[0],'noLookup');
  expect(serialRun(book,'B','mock','high').blocked).toBe('q2');
  done(book.items[1],'noLookup');
  expect(serialRun(book,'E','mock','high').draftNeeded).toBe('q3');
  const draft = done(book.items[2],'D');
  draft.effort = 'medium';
  expect(serialRun(book,'E','mock','high').draftNeeded).toBe('q3');
  draft.effort = 'high';
  expect(serialRun(book,'E','mock','high').choices[0]).toEqual({ chapter:3, number:'q3', maximum:3 });
  expect(serialRun(book,'revisit','mock','high').choices).toEqual([]);
});
it('只对读两边写到的节点，缺失的复核和失败记录不能自动跳过', () => {
  const book = series();
  const plan = () => batchPlan(book,'milestones','mock','high');
  expect(() => plan()).toThrow('第一个');
  for (const item of book.items.slice(0,40)) done(item, 'B');
  for (const item of book.items.slice(0,31)) done(item, 'E');
  expect(plan().rows.map(r => r.brief.number)).toEqual(['q1','q5','q10','q20','q30']);
  expect(plan().maximum).toBe(10);
  book.items[29].attempts[1].state = 'failed';
  expect(() => plan()).toThrow('q30');
  book.items[4].attempts[0].steps[0].reviewedHash = undefined;
  expect(() => plan()).toThrow('q5');
  book.items[0].brief.series = undefined;
  expect(() => plan()).toThrow('连载');
});
