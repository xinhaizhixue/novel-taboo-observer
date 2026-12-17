import { describe, expect, it, vi } from 'vitest';
import { DocumentSession, sameDraft } from '../src/lib/document-session';
import type { FileWriteResult } from '../src/shared/types';

const scope = { projectRoot: '/sample', projectId: 'project', localCopyId: 'copy', workId: 'first' };
function disk(content: string, path = 'a.md') {
  return { path, content, hash: content + '-hash', size: content.length, modifiedAt: '' };
}
async function fixture() {
  let complete!: (result: FileWriteResult) => void;
  const api = {
    writeFile: vi.fn(
      () =>
        new Promise<FileWriteResult>((resolve) => {
          complete = resolve;
        })
    ),
    updateBufferState: vi.fn(async () => {}),
    createRecovery: vi.fn(async () => {}),
    readFile: vi.fn(async (path: string) => disk('base', path)),
  };
  const error = vi.fn();
  const session = new DocumentSession(api, () => {}, error);
  await session.open(scope, 'a.md', true);
  return { api, session, error, ack: (value: FileWriteResult) => complete(value) };
}

describe('稿件会话', () => {
  it('回执只推进已落盘的版本，编辑中的新内容继续标脏，撤销回原始版本也不会被误清', async () => {
    for (const latest of ['v2', 'base']) {
      const { session, api, ack } = await fixture();
      session.edit('v1');
      const pending = session.save();
      session.edit(latest);
      session.external(disk('v1'));
      ack(disk('v1'));
      expect(await pending).toBe(false);
      expect(session.current).toMatchObject({
        content: latest,
        state: 'dirty',
        savedContent: 'v1',
        diskHash: 'v1-hash',
      });
      expect(api.updateBufferState).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: latest, dirty: true })
      );
    }
  });

  it('从同一路径切换作品，迟到的读写、外部通知不能替换新稿', async () => {
    const { session, ack } = await fixture();
    session.edit('v1');
    const pending = session.save();
    session.reset();
    await session.open({ ...scope, projectRoot: '/different' }, 'a.md', true);
    session.external({ ...disk('change'), projectRoot: scope.projectRoot });
    ack(disk('v1'));
    await pending;
    expect(session.current).toMatchObject({
      content: 'base',
      diskHash: 'base-hash',
      projectRoot: '/different',
    });
  });

  it('连续收到外部版本和合并后的再次冲突都保留作者内容', async () => {
    const { session, ack, api } = await fixture();
    session.edit('author');
    session.external(disk('outside-1'));
    session.external(disk('outside-2'));
    expect(session.current).toMatchObject({
      state: 'conflict',
      content: 'author',
      savedContent: 'base',
      conflict: { diskContent: 'outside-2' },
    });
    expect(await session.open(scope, 'b.md', true)).toBeUndefined();
    const pending = session.resolve(session.current!, 'merged');
    await vi.waitFor(() => expect(api.writeFile).toHaveBeenCalledTimes(1));
    ack({
      ...disk('outside-3'),
      conflict: { diskContent: 'outside-3', actualHash: 'outside-3-hash', expectedHash: 'outside-2-hash' },
    });
    await pending;
    expect(session.current).toMatchObject({
      state: 'conflict',
      content: 'merged',
      savedContent: 'outside-2',
      conflict: { diskContent: 'outside-3' },
    });
  });

  it('保存和切章串行，切换途中新增内容不丢失', async () => {
    const { session, api, ack } = await fixture();
    session.edit('v1');
    const write = session.save();
    const opening = session.open(scope, 'b.md', true);
    expect(api.readFile).toHaveBeenCalledTimes(1);
    ack(disk('v1'));
    await Promise.all([write, opening]);
    expect(session.current?.path).toBe('b.md');
    let ready!: () => void;
    api.readFile.mockImplementationOnce(
      (path) =>
        new Promise((resolve) => {
          ready = () => resolve(disk('other', path));
        })
    );
    const other = session.open(scope, 'a.md', true);
    await Promise.resolve();
    session.edit('more');
    ready();
    await other;
    expect(session.current).toMatchObject({ path: 'b.md', state: 'dirty', content: 'more' });
  });

  it('保存后又发生外部变更时不允许旧回执关闭冲突', async () => {
    const { session, ack } = await fixture();
    session.edit('author');
    const write = session.save();
    session.external(disk('outside'));
    ack(disk('author'));
    await write;
    expect(session.current).toMatchObject({
      content: 'author',
      state: 'conflict',
      conflict: { actualHash: 'outside-hash' },
    });
  });

  it('磁盘移除文件不能使正在显示的稿件消失', async () => {
    const { session } = await fixture();
    session.external({ path: 'a.md', content: '', hash: 'missing' });
    expect(session.current).toMatchObject({
      content: 'base',
      state: 'conflict',
      conflict: { actualHash: 'missing' },
    });
  });
});

describe('从本地版本与改动比较中恢复', () => {
  it('先生成当前稿备份，写入绑定预览的底稿并核实回执', async () => {
    const { session, api, ack } = await fixture();
    const baseline = session.current!;
    const restored = session.restore(baseline, '恢复内容', 'history');
    await vi.waitFor(() => expect(api.writeFile).toHaveBeenCalledOnce());
    expect(api.createRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'a.md', content: 'base', reason: 'before-history-restore' })
    );
    expect(api.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'a.md', expectedHash: 'base-hash', content: '恢复内容' })
    );
    ack(disk('恢复内容'));
    await restored;
    expect(session.current).toMatchObject({ state: 'saved', content: '恢复内容' });
  });
  it('预览后与备份中继续编辑，或备份失败时不覆盖', async () => {
    const { session, api } = await fixture();
    const original = session.current!;
    api.createRecovery.mockRejectedValueOnce(new Error('磁盘已满'));
    await expect(session.restore(original, 'a', 'history')).rejects.toThrow('磁盘已满');
    api.createRecovery.mockImplementationOnce(async () => session.edit('作者又写了几句'));
    await expect(session.restore(original, 'b', 'round')).rejects.toThrow('变化');
    await expect(session.restore(original, 'c', 'history')).rejects.toThrow('变化');
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(session.current?.content).toBe('作者又写了几句');
  });
});

it('同一编辑器内连打不换实例或失去撤销历史，磁盘换稿隔离旧实例并保留晚到的合成输入', async () => {
  const { session, api } = await fixture();
  const original = session.current!;
  expect(session.input(original, 'ba')).toBe(true);
  expect(session.input(original, 'base')).toBe(true);
  expect(session.current).toMatchObject({ state: 'saved', editorId: original.editorId });
  session.external(disk('updated'));
  const updated = session.current!;
  expect(updated.editorId).not.toBe(original.editorId);
  expect(session.input(original, 'base字')).toBe(false);
  expect(session.current).toMatchObject({
    content: 'base字',
    savedContent: 'base',
    state: 'conflict',
    diskHash: 'base-hash',
    conflict: { actualHash: 'updated-hash', diskContent: 'updated' },
  });
  expect(api.createRecovery).toHaveBeenCalledWith(
    expect.objectContaining({ content: 'base字', reason: 'late-editor-input' })
  );
  expect(await session.save()).toBe(false);
  expect(api.writeFile).not.toHaveBeenCalled();
});
it('同一作品切章后输入法送来旧章文字，有本地备份且不写到新章', async () => {
  const { session, api, error } = await fixture();
  const first = session.current!;
  await session.open(scope, 'b.md', true);
  expect(session.input(first, 'base收尾')).toBe(false);
  expect(session.current).toMatchObject({ path: 'b.md', content: 'base', state: 'saved' });
  expect(error).toHaveBeenCalled();
  expect(api.createRecovery).toHaveBeenCalledWith(
    expect.objectContaining({ path: 'a.md', content: 'base收尾' })
  );
  expect(api.writeFile).not.toHaveBeenCalled();
});

describe('界面重新连接后还原内存稿', () => {
  it('无中间空窗把磁盘稿当成唯一稿，并拦住缺失或变化的外稿', async () => {
    for (const other of [undefined, disk('other')]) {
      const { session, api } = await fixture();
      session.reset();
      api.updateBufferState.mockClear();
      session.resume(scope, { path: 'a.md', hash: 'base-hash', content: '作者末句', disk: other });
      expect(session.current).toMatchObject({
        state: 'conflict',
        content: '作者末句',
        conflict: { actualHash: other?.hash ?? 'missing' },
      });
      expect(api.updateBufferState).toHaveBeenCalledTimes(1);
      expect(api.updateBufferState).toHaveBeenCalledWith(
        expect.objectContaining({ dirty: true, content: '作者末句' })
      );
      expect(await session.save()).toBe(false);
      expect(api.writeFile).not.toHaveBeenCalled();
    }
  });
  it('底稿没变保留未保存状态，已落盘的最后一笔不会被重复提交', async () => {
    const { session } = await fixture();
    session.reset();
    const draft = { path: 'a.md', hash: 'base-hash', content: '作者末句' };
    session.resume(scope, { ...draft, disk: disk('base') });
    expect(session.current?.state).toBe('dirty');
    expect(() => session.resume(scope, { ...draft, disk: disk('base') })).toThrow('变化');
    session.reset();
    session.resume(scope, { ...draft, disk: disk(draft.content) });
    expect(session.current?.state).toBe('saved');
  });
});

it('改名保留活动文稿和撤销会话，原路径的迟到读取不能替换新稿，后续写入只去新路径', async () => {
  const { session, api, ack } = await fixture();
  const before = session.current!;
  expect(session.followMove({ ...scope, workId: 'other' }, 'a.md', 'b.md', 'base-hash')).toBe(false);
  expect(session.current).toBe(before);
  expect(session.followMove(scope, 'a.md', 'b.md', 'base-hash')).toBe(true);
  expect(session.current).toMatchObject({ path: 'b.md', editorId: before.editorId, content: 'base' });
  session.external({ ...disk('later'), path: 'a.md' });
  expect(session.current?.content).toBe('base');
  session.edit('next');
  const saved = session.save();
  expect(api.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ path: 'b.md', expectedHash: 'base-hash' })
  );
  ack(disk('next', 'b.md'));
  expect(await saved).toBe(true);
});
it('改名回执不清除其间到达的作者输入', async () => {
  const { session } = await fixture();
  session.edit('已经落到编辑器但还没保存的字');
  session.followMove(scope, 'a.md', 'b.md', 'base-hash');
  expect(session.current).toMatchObject({
    path: 'b.md',
    content: '已经落到编辑器但还没保存的字',
    state: 'dirty',
  });
});

it('保存后的记录故障只提示一次，不重试已经写入的版本', async () => {
  const { api, session, ack, error } = await fixture();
  session.edit('已经落盘');
  const pending = session.save();
  ack({ ...disk('已经落盘'), warning: '本次记录未写入' });
  expect(await pending).toBe(true);
  expect(session.current).toMatchObject({ state: 'saved', diskHash: '已经落盘-hash' });
  expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: '本次记录未写入' }));
  expect(await session.save()).toBe(true);
  expect(api.writeFile).toHaveBeenCalledTimes(1);
});

it('同名文件的迟到事件必须来自当前作品、副本和分部', async () => {
  const { session } = await fixture();
  const first = session.current!;
  for (const different of [{ projectId: 'another' }, { localCopyId: 'new' }, { workId: 'second' }]) {
    session.external({ ...disk('旧文件'), ...scope, ...different });
    expect(session.current).toBe(first);
    expect(sameDraft({ ...first, ...different }, first)).toBe(false);
  }
  session.external({ ...disk('本稿的修改'), ...scope });
  expect(session.current?.content).toBe('本稿的修改');
  expect(sameDraft(session.current, first)).toBe(false);
});
it('已保存回执不使相同内容的审阅准备失效，切到同名副本即使版本号和全文相同也失效', async () => {
  const { session, ack } = await fixture();
  session.edit('新文字');
  const source = session.current!;
  const operation = session.save();
  ack(disk('新文字'));
  await operation;
  expect(sameDraft(session.current, source)).toBe(true);
  const previous = session.current!;
  await session.open({ ...scope, localCopyId: 'another' }, 'a.md', true);
  expect(session.current?.localCopyId).toBe('another');
  expect(session.current?.content).toBe('base');
  expect(sameDraft({ ...previous, editorId: (previous.editorId ?? 0) + 1 }, previous)).toBe(false);
});

describe('输入法尚未确认时的稿件保护', () => {
  it('未落字时收到外部变化不打断选字。落字后保留最新磁盘内容与作者文字供比较', async () => {
    const { session, api, error } = await fixture();
    const active = session.current!;
    session.composition(active, true);
    expect(api.updateBufferState).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true }));
    session.external(disk('第一次外改'));
    session.external(disk('第二次外改'));
    expect(session.current).toMatchObject({ content: 'base', editorId: active.editorId, composing: true });
    session.input(active, 'base船');
    expect(await session.save()).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(await session.open(scope, 'b.md', true)).toBeUndefined();
    expect(error.mock.calls.at(-1)?.[0].message).toContain('选字');
    session.composition(active, false);
    expect(session.current).toMatchObject({
      content: 'base船',
      state: 'conflict',
      conflict: { diskContent: '第二次外改' },
    });
    expect(api.createRecovery).toHaveBeenCalledWith(expect.objectContaining({ content: 'base船' }));
    expect(api.writeFile).not.toHaveBeenCalled();
  });
  it('取消选字只刷新最后一次磁盘内容，外部回退后没有虚假冲突', async () => {
    const { session, api } = await fixture();
    const current = session.current!;
    session.composition(current, true);
    session.external(disk('临时版本'));
    session.external(disk('base'));
    session.composition(current, false);
    expect(session.current).toMatchObject({ content: 'base', state: 'saved', editorId: current.editorId });
    expect(api.updateBufferState).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: false }));
    session.composition(current, true);
    session.external(disk('外部新稿'));
    session.composition(current, false);
    expect(session.current).toMatchObject({ content: '外部新稿', state: 'saved' });
    session.composition(current, true);
    expect(session.current?.composing).toBeFalsy();
  });
  it('在保存回执前开始输入，回执不能清掉仍在组字的状态。确认后只保存落字结果', async () => {
    const { session, api, ack } = await fixture();
    session.edit('准备');
    const initial = session.current!;
    const saving = session.save();
    session.composition(initial, true);
    session.input(initial, '准备chuan');
    ack(disk('准备'));
    expect(await saving).toBe(false);
    expect(await session.save()).toBe(false);
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    session.input(initial, '准备船');
    session.composition(initial, false);
    const next = session.save();
    ack(disk('准备船'));
    expect(await next).toBe(true);
    expect(api.writeFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: '准备船', expectedHash: '准备-hash' })
    );
  });
});

it('历史读取慢时切章、再打开同一章或继续动笔，旧回调不再请求定位或改稿', async () => {
  for (const change of ['switch', 'reopen', 'type', 'stay']) {
    const { session } = await fixture();
    let resolve!: () => void;
    const pending = new Promise<void>((r) => {
      resolve = r;
    });
    const reading = session.checkHistory({ ...disk('base'), modifiedAt: '2020-01-01' }, scope, async () => {
      await pending;
      return [{ contentHash: 'x', createdAt: '2020-01-02', reason: 'periodic' }] as never;
    });
    if (change === 'switch') await session.open(scope, 'b.md', true);
    if (change === 'reopen') await session.open(scope, 'a.md', true);
    if (change === 'type') session.edit('保留此时输入的文字');
    resolve();
    expect(await reading).toBe(change === 'stay' ? 'offer' : 'superseded');
  }
});
it('历史暂不可读时仍可以在正确稿件继续定位，明确显示历史错误', async () => {
  const { session, error } = await fixture();
  const text = { ...disk('base'), modifiedAt: '2020-01-01' };
  expect(
    await session.checkHistory(text, scope, async () => {
      throw new Error();
    })
  ).toBe('current');
  expect(error.mock.calls[0][0].message).toContain('历史备份');
  expect(await session.checkHistory(text, { ...scope, localCopyId: 'other' }, vi.fn())).toBe('superseded');
});

it('目录核对补上遗漏的外改，原始版本未变、文件不可读或目录已过期时不猜测内容', async () => {
  const { api, session } = await fixture();
  const original = session.current!;
  session.beforeCatalogue(scope)!([disk('base')]);
  session.beforeCatalogue(scope)!([{ ...disk('other'), unreadable: true }]);
  expect(api.readFile).toHaveBeenCalledTimes(1);
  expect(session.beforeCatalogue({ ...scope, localCopyId: 'other' })).toBeUndefined();
  const old = session.beforeCatalogue(scope)!;
  session.external(disk('latest'));
  old([]);
  expect(session.current).toMatchObject({ state: 'saved', content: 'latest' });
  const stale = session.beforeCatalogue(scope)!;
  await session.open(scope, 'b.md', true);
  stale([]);
  expect(session.current?.path).toBe('b.md');
  expect(session.current?.editorId).not.toBe(original.editorId);
  expect(session.current?.conflict).toBeUndefined();
});
it('漏通知后重新聚焦，作者已写的部分与新的磁盘稿都留下，刷新不能覆盖冲突', async () => {
  const { api, session } = await fixture();
  const check = session.beforeCatalogue(scope)!;
  session.edit('mine');
  api.readFile.mockResolvedValueOnce(disk('theirs'));
  check([disk('theirs')]);
  await vi.waitFor(() => expect(session.current?.conflict?.diskContent).toBe('theirs'));
  expect(session.current?.content).toBe('mine');
  expect(api.createRecovery).toHaveBeenCalled();
  session.beforeCatalogue(scope)!([]);
  expect(session.current).toMatchObject({
    state: 'conflict',
    content: 'mine',
    conflict: { actualHash: 'missing' },
  });
  expect(api.writeFile).not.toHaveBeenCalled();
});
it('中文选字时目录核对可纠正过时的删除信号，不重挂编辑器', async () => {
  const { api, session } = await fixture();
  const doc = session.current!;
  session.composition(doc, true);
  session.external({ path: 'a.md', hash: 'missing', content: '' });
  session.beforeCatalogue(scope)!([disk('base')]);
  await vi.waitFor(() => expect(api.readFile).toHaveBeenCalledTimes(2));
  session.composition(doc, false);
  expect(session.current).toMatchObject({ state: 'saved', content: 'base', editorId: doc.editorId });
  expect(session.current?.conflict).toBeUndefined();
});

describe('关闭前核对最后的输入', () => {
  it('退出时等待当前保存回执，并把排在它后面的输入原样交给主进程，不触发第二次写盘', async () => {
    const { session, api, ack } = await fixture();
    session.edit('稿一');
    const saving = session.save();
    session.edit('稿一，后面一句');
    const received = Promise.withResolvers<void>();
    api.updateBufferState.mockResolvedValueOnce(undefined).mockImplementationOnce(() => received.promise);
    const done = vi.fn();
    const close = session.prepareClose().then(done);
    ack(disk('稿一'));
    await saving;
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    received.resolve();
    await close;
    expect(done).toHaveBeenCalledWith('ready');
    expect(api.updateBufferState).toHaveBeenLastCalledWith({
      ...scope,
      path: 'a.md',
      content: '稿一，后面一句',
      hash: '稿一-hash',
      dirty: true,
    });
    expect(api.writeFile).toHaveBeenCalledTimes(1);
  });
  it('未选完字、交接时再输入或主进程未接收时保留窗口。成功后才能退出', async () => {
    const { session, api } = await fixture();
    session.composition(session.current!, true);
    session.edit('待选');
    await expect(session.prepareClose()).resolves.toBe('composing');
    session.composition(session.current!, false);
    const pending = Promise.withResolvers<void>();
    api.updateBufferState.mockImplementationOnce(() => pending.promise);
    const close = session.prepareClose();
    await vi.waitFor(() => expect(api.updateBufferState).toHaveBeenCalledTimes(5));
    session.edit('选好的最后一句');
    pending.resolve();
    expect(await close).toBe('changed');
    api.updateBufferState.mockRejectedValueOnce(new Error('断开'));
    await expect(session.prepareClose()).rejects.toThrow('断开');
    await expect(session.prepareClose()).resolves.toBe('ready');
    expect(api.updateBufferState).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: '选好的最后一句', dirty: true })
    );
    expect(api.writeFile).not.toHaveBeenCalled();
  });
  it('换章后已保存的正文不再整份留在主进程。遇到冲突退出仍提交作者一侧的内容', async () => {
    const { session, api } = await fixture();
    expect(api.updateBufferState.mock.calls[0]?.[0]).not.toHaveProperty('content');
    await expect(session.prepareClose()).resolves.toBe('ready');
    session.edit('留住我');
    session.external(disk('外部稿'));
    await expect(session.prepareClose()).resolves.toBe('ready');
    expect(api.updateBufferState).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: '留住我', dirty: true })
    );
    expect(api.writeFile).not.toHaveBeenCalled();
  });
});

it('界面中断后磁盘又被改过，仍能以第一次编辑的文字比较。没有底稿时必须手动选择', async () => {
  const { session, api } = await fixture();
  session.edit('作者版');
  expect(api.updateBufferState).toHaveBeenLastCalledWith(expect.objectContaining({ baseContent: 'base' }));
  session.edit('作者版第二句');
  expect(api.updateBufferState.mock.calls.at(-1)?.[0]).not.toHaveProperty('baseContent');
  session.reset();
  const draft = { path: 'a.md', content: '作者版', hash: 'base-hash', disk: disk('新版') };
  session.resume(scope, { ...draft, baseContent: 'base' });
  expect(session.current).toMatchObject({
    state: 'conflict',
    savedContent: 'base',
    diskHash: 'base-hash',
    conflict: { diskContent: '新版', actualHash: '新版-hash' },
  });
  session.reset();
  session.resume(scope, draft);
  expect(session.current?.unverifiedBase).toBe(true);
  expect(session.current?.savedContent).not.toBe('新版');
  expect(api.writeFile).not.toHaveBeenCalled();
});
it('手动合并与原编辑稿分开保护。选字期间文件再变，保留手改对应的旧版本，关闭前交接两份内容', async () => {
  const { session, api } = await fixture();
  session.edit('作者的一行');
  session.external(disk('外稿'));
  const first = session.current!;
  session.mergeInput(first, '还在选字', true);
  session.external(disk('更新的外稿'));
  expect(session.current?.conflict?.diskContent).toBe('外稿');
  expect(await session.prepareClose()).toBe('composing');
  session.mergeInput(first, '合并的一行');
  expect(session.current?.conflict?.diskContent).toBe('更新的外稿');
  expect(session.current?.content).toBe('作者的一行');
  expect(await session.prepareClose()).toBe('ready');
  expect(api.updateBufferState).toHaveBeenLastCalledWith(
    expect.objectContaining({
      content: '作者的一行',
      mergeDraft: { content: '合并的一行', comparedHash: '外稿-hash' },
    })
  );
  const current = session.current!;
  session.mergeInput(first, '迟到的输入');
  expect(session.current).toBe(current);
  await session.protect('window-blur');
  expect(api.createRecovery).toHaveBeenCalledWith(
    expect.objectContaining({ reason: 'merge-interrupted', content: '合并的一行' })
  );
  await session.resolve(session.current!);
  expect(session.current?.mergeDraft).toBeUndefined();
  expect(api.writeFile).not.toHaveBeenCalled();
});
it('重载发现磁盘不可读，不可冒充已删除来覆盖，备份失败不关闭，成功后可退出此章', async () => {
  const { session, api } = await fixture();
  session.reset();
  session.resume(scope, { path: 'a.md', content: '编辑稿', hash: 'base-hash', unreadable: true });
  expect(session.current?.conflict?.actualHash).toBe('unreadable');
  await session.resolve(session.current!, '不能覆盖它');
  expect(api.writeFile).not.toHaveBeenCalled();
  expect(session.current?.state).toBe('conflict');
  api.createRecovery.mockRejectedValueOnce(Error('本机备份失败'));
  expect(await session.resolve(session.current!)).toContain('本机备份失败');
  expect(session.current?.content).toBe('编辑稿');
  await session.resolve(session.current!);
  expect(session.current).toBeNull();
  expect(api.writeFile).not.toHaveBeenCalled();
});
it('在可离开的检查刚结束后输入，不能把旧检查结果带去下一章', async () => {
  const { session, api } = await fixture();
  const switching = session.open(scope, 'b.md', false);
  session.edit('离开前最后的字');
  expect(await switching).toBeUndefined();
  expect(session.current).toMatchObject({ path: 'a.md', content: '离开前最后的字', state: 'dirty' });
  expect(api.writeFile).not.toHaveBeenCalled();
});

it('检查切书后遇到输入法或新字，取消切换，保留本轮编辑', async () => {
  for (const input of ['新字', '组词']) {
    const { session, error } = await fixture();
    const initial = session.canLeave(false);
    if (input === '新字') session.edit('新字');
    else session.composition(session.current!, true);
    expect(await initial).toBe(true);
    expect(session.readyToLeave(true)).toBe(false);
    expect(error).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.stringContaining('新的输入') })
    );
    expect(session.current).toMatchObject(input === '新字' ? { content: '新字' } : { composing: true });
  }
});
it('切书开始后，原书还在等待读取的另一个章节不再进入编辑器或同步最近位置', async () => {
  const { session, api } = await fixture();
  let done!: (file: ReturnType<typeof disk>) => void;
  api.readFile.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      })
  );
  const pending = session.open(scope, 'b.md', true);
  await Promise.resolve();
  expect(api.readFile).toHaveBeenCalledTimes(2);
  expect(await session.canLeave(true)).toBe(true);
  expect(session.readyToLeave(true)).toBe(true);
  done(disk('不该出现', 'b.md'));
  expect(await pending).toBeUndefined();
  expect(session.current?.path).toBe('a.md');
  expect(api.updateBufferState).toHaveBeenCalledTimes(1);
});

it('拼音暂时替换选区时，进程镜像仍是最近一次确认过的整份稿件，包含未保存的输入', async () => {
  const { session, api } = await fixture();
  session.edit('仍有一行未保存');
  const active = session.current!;
  session.composition(active, true);
  session.input(active, '仍有一行weibaocun');
  expect(session.current?.content).toBe('仍有一行weibaocun');
  expect(api.updateBufferState).toHaveBeenLastCalledWith(
    expect.objectContaining({ dirty: true, content: '仍有一行未保存' })
  );
  expect(await session.prepareClose()).toBe('composing');
  session.input(active, '仍有一行没落盘');
  session.composition(active, false);
  expect(api.updateBufferState).toHaveBeenLastCalledWith(
    expect.objectContaining({ dirty: true, content: '仍有一行没落盘' })
  );
  session.composition(active, true);
  session.input(active, 'x');
  expect(api.updateBufferState).toHaveBeenLastCalledWith(
    expect.objectContaining({ dirty: true, content: '仍有一行没落盘' })
  );
  session.input(active, '仍有一行没落盘');
  session.composition(active, false);
  expect(api.writeFile).not.toHaveBeenCalled();
});
it('手动合并选字不会把拼音混进备份。中途重复事件和撤销仍按旧底稿恢复', async () => {
  const { session, api } = await fixture();
  session.edit('手稿');
  session.external(disk('外部改过'));
  const active = session.current!;
  session.mergeInput(active, '正在合并');
  session.mergeInput(active, '正在合并ch', true);
  session.mergeInput(active, '正在合并chuan', true);
  expect(api.updateBufferState).toHaveBeenLastCalledWith(
    expect.objectContaining({
      content: '手稿',
      mergeDraft: { content: '正在合并', comparedHash: '外部改过-hash' },
    })
  );
  session.mergeInput(active, '正在合并船');
  expect(api.updateBufferState).toHaveBeenLastCalledWith(
    expect.objectContaining({
      content: '手稿',
      mergeDraft: { content: '正在合并船', comparedHash: '外部改过-hash' },
    })
  );
});
