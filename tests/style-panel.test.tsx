// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StylePanel } from '../src/components/StylePanel';
import { RunCard, historyIndex } from '../src/components/RunCard';
import { createBrowserWorkbench } from '../src/browser-workbench';
import type { AgentTaskRecord, AuthorProfile, AuthorStyleRule, ProjectState } from '../src/shared/types';
import { chooseChapter } from '../src/shared/preference-scope';
let host: HTMLDivElement, root: Root, project: ProjectState;
const one = 'manuscript/第一章.md';
function rule() {
  return {
    id: 'suggestion-11',
    status: 'candidate',
    proposedBy: 'proposal',
    chapterKey: one,
    category: 'voice',
    createdAt: '1',
    updatedAt: '1',
    text: '不急着解释。F1与F2的取舍相同。',
    evidence: [
      'manuscript/第一章.md · 原话一 · 接受建议：慢一点',
      'manuscript/第一章.md · 原话二 · 拒绝建议：再等一拍',
    ],
  } satisfies AuthorStyleRule;
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const api = createBrowserWorkbench();
  project = await api.openProject('in-memory');
  vi.stubGlobal('workbench', api);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function draw(item: AuthorStyleRule) {
  const profile = { schemaVersion: 2, id: 'id', rules: [item], name: 'example', updatedAt: '1' };
  vi.spyOn(window.workbench, 'getAuthorProfile').mockResolvedValue(profile);
  const save = vi.spyOn(window.workbench, 'upsertStyleRule').mockImplementation(async (input) => ({
    ...profile,
    rules: [{ ...item, ...input, proposedBy: undefined }],
  }));
  await act(async () => root.render(<StylePanel project={project} onAgent={vi.fn()} onCoach={vi.fn()} />));
  return save;
}
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent === text);
async function press(text: string) {
  const control = button(text);
  expect(control?.disabled, text).toBe(false);
  await act(async () => control!.click());
}
it('旧候选仅可整理。依据能用按钮核对，干净的改写可以一次保存并启用，仍绑定原章', async () => {
  const save = await draw(rule());
  expect(host.textContent).toContain('仅第一章');
  expect(button('确认使用')).toBeUndefined();
  await press('查看依据 · 2');
  expect(host.textContent).toContain('拒绝建议：再等一拍');
  expect(host.textContent).not.toContain('manuscript/');
  await press('整理建议');
  expect(document.querySelector('[role=dialog] textarea[name=evidence]')).toBeNull();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role=dialog] .style-evidence button')!.click()
  );
  expect(document.querySelector('[role=dialog]')!.textContent).toContain('再等一拍');
  expect(document.querySelector('[role=dialog]')!.textContent).not.toContain('manuscript/');
  await press('保存并采用');
  expect(save).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('编号');
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea[name=text]')!;
  await act(async () => {
    textarea.value = '敲门后略停半拍。';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.querySelector('[role=dialog]')!.textContent).not.toContain('临时编号');
  await press('保存并采用');
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toMatchObject({
    id: 'suggestion-11',
    status: 'confirmed',
    chapterKey: one,
    evidence: rule().evidence,
    text: '敲门后略停半拍。',
  });
  expect(host.textContent).toContain('仅在「第一章」');
  expect(host.querySelector('.style-rule header')?.textContent).not.toContain('本书已采用');
  await press('停用');
  expect(save.mock.calls[1][0]).toMatchObject({ status: 'rejected' });
});
it('编辑候选默认仍有独立保存入口。选择整部作品后不沿用旧范围', async () => {
  const save = await draw({ ...rule(), text: '先说话。' });
  await press('编辑');
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="偏好适用范围"]')!.click()
  );
  await press('整部作品');
  await press('保存修改');
  expect(save.mock.calls[0][0]).toMatchObject({ status: 'candidate', chapterKey: '' });
  expect(host.textContent).toContain('尚未启用');
});
it('外来单章候选没有原书标识，作者必须选定新范围才能直接采用', async () => {
  const save = await draw({ ...rule(), text: '留白', chapterKey: chooseChapter, proposedBy: undefined });
  expect(button('确认使用')).toBeUndefined();
  await press('选择范围');
  expect(button('保存并采用')?.disabled).toBe(true);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="偏好适用范围"]')!.click()
  );
  await press('仅第一章');
  await press('保存并采用');
  expect(save.mock.calls[0][0]).toMatchObject({ status: 'confirmed', chapterKey: one });
});
it('外来人物偏好重新指定称呼后才能启用，并且可以看见范围', async () => {
  const save = await draw({ ...rule(), focus: 'person', chapterKey: undefined, text: '只说半句话', proposedBy: undefined });
  expect(button('确认使用')).toBeUndefined();
  expect(host.textContent).toContain('适用人物待选');
  await press('选择范围');
  await press('保存并采用');
  expect(save).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('人物名');
  document.querySelector<HTMLInputElement>('input[name=person]')!.value = '送货人';
  await press('保存并采用');
  expect(save.mock.calls[0][0]).toMatchObject({ focus: 'person', person: '送货人', status: 'confirmed' });
  expect(host.textContent).toContain('人物「送货人」');
});
it('不在改适用对象时顺带放宽章节范围', async () => {
  const save = await draw({ ...rule(), text: '别替他收场' });
  await press('编辑');
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="偏好适用对象"]')!.click());
  await press('我的长期审美');
  await press('保存并采用');
  expect(save).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('整部作品');
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="偏好适用范围"]')!.click());
  await press('整部作品');
  await press('保存并采用');
  expect(save.mock.calls[0][0]).toMatchObject({ focus: 'taste', chapterKey: '', status: 'confirmed' });
});
it('提炼回执打开本书偏好，不会引导作者重新触发同一项只读提炼', async () => {
  const record = {
    id: 'test',
    role: 'memory-curator',
    state: 'completed',
    scope: [],
    changedFiles: [],
    startHashes: {},
    objective: '看一看',
    adapterId: 'codex',
    startedAt: '2026-12-16T00:00:00Z',
    endedAt: '2026-12-16T00:00:02Z',
    completionCriteria: [],
  } as AgentTaskRecord;
  project.agentTasks = [record];
  const noop = vi.fn(),
    onStyle = vi.fn();
  const options = {
    project,
    buffer: null,
    onStyle,
    events: [],
    onContinue: noop,
    onSettings: noop,
    onReview: noop,
    onRefresh: noop,
    onRoutes: noop,
    onStory: noop,
    onRead: noop,
    onOpen: noop,
    onCompare: noop,
  };
  await act(async () =>
    root.render(<RunCard record={record} recent options={options} index={historyIndex(project)} />)
  );
  await press('查看本书偏好');
  expect(onStyle).toHaveBeenCalledOnce();
  expect(button('接着讨论')).toBeUndefined();
  expect(noop).not.toHaveBeenCalled();
});

it('迟到的初始读取不能覆盖刚保存的作者决定', async () => {
  const item = { ...rule(), text: '原要求' };
  await draw(item);
  let release!: (value: AuthorProfile) => void;
  const pending = new Promise<AuthorProfile>((accept) => {
    release = accept;
  });
  vi.mocked(window.workbench.getAuthorProfile).mockReturnValueOnce(pending);
  const next = { ...project, manifest: { ...project.manifest, updatedAt: 'new' } };
  await act(async () => root.render(<StylePanel project={next} onAgent={vi.fn()} onCoach={vi.fn()} />));
  await press('确认使用');
  expect(button('停用')).toBeDefined();
  await act(async () => {
    release({ schemaVersion: 2, id: 'id', rules: [item], name: 'example', updatedAt: '1' });
    await pending;
  });
  expect(button('停用')).toBeDefined();
  expect(button('确认使用')).toBeUndefined();
});

it('从改稿里点选两条依据。默认本章，不自动保存，跨章须自己选择扩大范围', async () => {
  const first = rule();
  const samples = [0, 1].map((i) => ({
    id: 'r' + i,
    filePath: one,
    chapterKey: 'ch' + i,
    writerHash: 'original',
    currentHash: 'edited',
    from: 0,
    to: 0,
    before: '原句' + i,
    after: '改句' + i,
    action: '对白留白' as const,
  }));
  vi.spyOn(window.workbench, 'getEditExamples').mockResolvedValue(samples);
  const used = vi.spyOn(window.workbench, 'saveEditPreference').mockResolvedValue({
    schemaVersion: 2,
    id: 'x',
    name: '测试',
    updatedAt: 'now',
    rules: [first],
  });
  await draw(first);
  await press('从改稿里选偏好');
  const checks = document.querySelectorAll<HTMLInputElement>('[role=dialog] input[type=checkbox]');
  expect(checks).toHaveLength(3);
  await act(async () => checks[0].click());
  expect(document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea')!.value).toBe('');
  await act(async () => checks[1].click());
  expect(document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea')!.value).toContain('对白');
  expect(button('确认本章采用')?.disabled).toBe(true);
  expect(used).not.toHaveBeenCalled();
  await act(async () => checks[2].click());
  await press('确认本部采用');
  expect(used).toHaveBeenCalledWith(
    expect.objectContaining({ scope: 'work', ids: ['r0', 'r1'] }),
    expect.anything()
  );
  expect(document.querySelector('[role=dialog]')).toBeNull();
});

it('纠正已采用的改稿偏好时，版本、位置和两份原话仍属同一条依据', async () => {
  const evidence = [
    ['manuscript/第一章.md · 另写', '交稿 ' + '4'.repeat(64) + ' · 位置 12', '原来。',
      '现稿 ' + '9'.repeat(64) + ' · 位置 12', '后来。'].join('\n'),
  ];
  const save = await draw({ ...rule(), status: 'confirmed', id: 'style-id', proposedBy: undefined,
    category: 'preference', text: '只在这里用。', evidence });
  await press('编辑');
  expect(document.querySelector('[role=dialog] textarea[name=evidence]')).toBeNull();
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog.textContent).toContain('查看依据 · 1');
  const note = dialog.querySelector<HTMLTextAreaElement>('textarea[name=text]')!;
  await act(async () => {
    note.value = '偶尔用。';
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('保存修改');
  expect(save.mock.calls[0][0]).toMatchObject({ text: '偶尔用。', evidence });
});

it('可以找到末段和删除过的原话，筛选时不丢掉也不藏起已选的依据', async () => {
  const samples = Array.from({ length: 68 }, (_, i) => ({
    id: 'e' + i,
    filePath: one,
    chapterKey: 'work',
    writerHash: 'before',
    currentHash: 'after',
    from: i,
    to: i,
    before: i === 65 ? '删除以前的原话' : '文中第' + i + '处标记',
    after: i === 65 ? '' : '文中第' + i + '处标记',
    action: i === 65 ? ('删除' as const) : ('仍在原处' as const),
  }));
  vi.spyOn(window.workbench, 'getEditExamples').mockResolvedValue(samples);
  await draw(rule());
  await press('从改稿里选偏好');
  const labels = () => [...document.querySelectorAll<HTMLLabelElement>('.edit-examples label')];
  expect(labels().length).toBeLessThan(samples.length);
  const input = document.querySelector<HTMLInputElement>('[role=dialog] input[type=search]')!;
  const search = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await search('第67处');
  expect(labels()).toHaveLength(1);
  await act(async () => labels()[0].querySelector('input')!.click());
  await search('删除以前');
  expect(labels()).toHaveLength(2);
  expect(document.querySelector('.edit-examples input:checked')?.closest('label')?.textContent).toContain(
    '第67处'
  );
  expect(document.querySelector('.edit-examples')?.textContent).toContain('已删除');
  await search('完全不匹配');
  expect(labels()).toHaveLength(1);
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('没有匹配');
  await search('');
  expect(labels().some((label) => label.textContent?.includes('第67处'))).toBe(true);
});
