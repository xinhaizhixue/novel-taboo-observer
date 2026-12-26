import { expect, it } from 'vitest';
import type { AgentRunRequest, ContextItem } from '../src/shared/types';
import { taskPrompt } from '../electron/main/agents/prompts';
import { invocationPreview } from '../electron/main/agents/invocation';
import { planAttempt } from '../electron/main/agents/attempt-plan';
import { selectSkills } from '../electron/main/agents/capabilities';
import { outputInstructions } from '../electron/main/agents/writer-output';
import { previewMaterial } from '../src/shared/context-preview';
import { writingRequest } from '../src/shared/ideas';

const current = 'manuscript/第1章.md';
const setup = (objective: string, text = '当前章内容'): AgentRunRequest => ({
  objective,
  scope: [current],
  mode: 'continue',
  adapterId: 'codex',
  role: 'writer',
  completionCriteria: [],
  contextPack: {
    items: [
      { kind: 'current-buffer', source: current, title: '原稿', content: text, included: true },
      {
        kind: 'canon',
        source: 'canon/设定.md',
        title: '设定',
        content: '引用里的情绪、冲突与回收',
        included: true,
      },
      { kind: 'author-note', content: '撤回的要求', included: false },
    ],
    gaps: [],
    stage: '开篇和前三章',
  } as never,
});
const ids = (input: AgentRunRequest) => selectSkills(input).map((s) => s.id);
it('预览与发出的写手材料都保留人物和章节限制。人物语气不改整本题材和视点', () => {
  const input = setup('把这顿饭写下去');
  const row = {
    kind:'author-profile', title:'本书约定', source:'.novel/manifest.json', included:true,
    content: JSON.stringify({authorProfileSnapshot:{rules:[
      {status:'confirmed',onlyFor:'甲',filePath:current,text:'喜欢拿第一人称科幻小说打比方。'},
      {status:'confirmed',authorTaste:true,text:'把话说短。'},
      {status:'candidate',text:'误用候选'},
    ]}}),
  } as ContextItem;
  input.contextPack!.items.push(row);
  const visible = previewMaterial(row), sent = taskPrompt(input);
  expect(sent).toContain(visible);
  expect(visible).toMatch(/仅第1章 · 只用于人物「甲」.*喜欢拿第一人称科幻小说打比方。/);
  expect(visible).toContain('作者的长期审美，仅本书 · 把话说短。');
  expect(sent).not.toContain('误用候选');
  expect(ids(input)).not.toContain('viewpoint');
  expect(ids(input)).not.toContain('world');
});
it('送入讨论原话不改变本次明确要求的技法，仍让写手读到取舍和未定的原话', () => {
  const note = '旧讨论里有人提过第一人称、科幻和喜剧，还想写多人对话。';
  const req = '写安静的日常';
  const withTalk = setup(writingRequest(req,note));
  expect(ids(withTalk)).toEqual(ids(setup(req)));
  expect(taskPrompt(withTalk)).toContain(note);
  expect(ids(setup(note))).toContain('world');
});
it.each([
  ['让前文伏笔兑现', 'payoff'],
  ['三人对话', 'ensemble'],
  ['保持克制', 'emotion'],
  ['写一场追击', 'action'],
  ['先构思再写', 'routes'],
  ['安静的日常', 'still'],
  ['让他左右为难', 'choice'],
])('场景提示只按当次意图加载，预览和发送一致 %s', (intent, id) => {
  const input = setup(intent);
  expect(ids(input)).toEqual(['writer.continue', id]);
  const prompt = taskPrompt(input) + '\n\n' + outputInstructions(input);
  const preview = invocationPreview(input);
  for (const method of preview.methods) expect(prompt).toContain(method.guidance);
  const { record } = planAttempt({ id: 'text', prompt, startHashes: {}, writable: true, input });
  expect(record.appliedSkills).toEqual(preview.methods.map((s) => s.label));
  expect(record.writerFormat).toBe(preview.writerFormat);
  expect(prompt).not.toMatch(/撤回的要求|git add|\.novel|replacement/);
  expect(prompt.indexOf('当前章内容')).toBeGreaterThan(prompt.indexOf('引用里的'));
});
it('开篇和自然接写分开，不从小说内容、举例、否定要求加载额外场景', () => {
  expect(ids(setup('接下去', '# 第1章\n\n'))).toEqual(['eyes']);
  expect(ids(setup('不写追击。原句“安静”。不要刻意回收。'))).toEqual(['writer.continue']);
  expect(ids(setup('保持克制，安排多人在场，最后给他一个抉择。'))).toEqual(['writer.continue', 'choice']);
  expect(ids({ ...setup('伏笔回收'), mode: 'polish' })).toEqual(['writer.polish']);
});
it('新开篇只多问人物怎么看事情，预览、实际发送和回执一致，关闭技法时原样移除', () => {
  const req = setup('从第一件小事写起。', '# 第一章\n');
  const preview = invocationPreview(req);
  const prompt = taskPrompt(req);
  expect(preview.methods).toHaveLength(1);
  const [eyes] = selectSkills(req);
  expect(eyes.id).toBe('eyes');
  expect(eyes.text).toContain('详略和口气');
  expect(preview.methods[0].guidance).toEqual(eyes.text);
  expect(prompt.replace(eyes.text + '\n\n', '')).toEqual(taskPrompt(withVariant(req, 'noSkills')));
  for (const variant of ['sceneOnly', 'afterward'] as const)
    expect(taskPrompt(withVariant(req, variant))).not.toContain(eyes.text);
  expect(taskPrompt({ ...req, passage: { quote: '一件小事' } as never })).not.toContain(eyes.text);
  expect(prompt).toContain(req.objective);
  expect(prompt).toContain('引用里的情绪、冲突与回收');
  expect(prompt).not.toContain('从这个人过日子');
  expect(prompt).not.toContain('人物当下想要什么');
  const { record } = planAttempt({ id: 'open', prompt, startHashes: {}, writable: true, input: req });
  expect(record.appliedSkills).toEqual([eyes.label]);
  expect(ids({ ...req, objective: '第一人称，三人对话' })).toEqual(['eyes', 'viewpoint', 'ensemble']);
  expect(ids({ ...req, mode: 'rewrite' })).toEqual(['writer.rewrite']);
  expect(ids(withVariant(req, 'routes'))).toEqual(['eyes', 'routes']);
  expect(ids(withVariant(req, 'legacyOutput'))).toEqual(['eyes']);
});
it('空白新章仍可承接刚读过的前章，沿用正文轻重，不同时套入开书建议', () => {
  const req = setup('往下写', '# 新章\n');
  const previous = {
    kind: 'manuscript', source: 'manuscript/前章.md', title: '前章', content: '测试内容。',
    included: true, retrieval: 'previous',
  } as ContextItem;
  req.contextPack!.items.push(previous);
  expect(ids(req)).toEqual(['writer.continue']);
  expect(taskPrompt(req)).toContain('前文看人说事的口气');
  expect(taskPrompt(req)).toContain(invocationPreview(req).methods[0].guidance);
  expect(taskPrompt(setup('接着来。'))).toContain('前文看人说事的口气');
  expect(taskPrompt(withVariant(req, 'noSkills'))).not.toContain('前文看人说事的口气');
  expect(taskPrompt({ ...req, mode: 'polish' })).not.toContain('前文看人说事的口气');
  previous.included = false;
  expect(ids(req)).toEqual(['eyes']);
  expect(taskPrompt(req)).not.toContain('测试内容');
  previous.included = true;
  previous.retrieval = 'named';
  expect(ids(req)).toEqual(['eyes']);
  previous.retrieval = 'previous';
  previous.content = '# 仅章题\n<!-- 作者笔记 -->';
  expect(ids(req)).toEqual(['eyes']);
});
it('作者补充和档案先于原文，原文、候选和确认分开，不发送记录标识', () => {
  const input = setup('接下去');
  const row: ContextItem = {
    id: 'X',
    kind: 'workbench-state',
    source: '.novel/events/',
    title: '作品记录',
    reason: '',
    characters: 1,
    included: true,
    content: JSON.stringify({
      relevantFacts: [
        {
          id: 'internal-key',
          status: 'author-confirmed',
          statement: '确认的事实',
          category: 'character',
          subject: '甲',
          scope: '知情范围有限',
        },
        {
          status: 'agent-inferred',
          statement: '未经证实',
          category: 'knowledge',
          subject: '乙',
          when: '事后',
        },
        { status: 'ai-suggested', statement: '尚未决定', category: 'promise', subject: '丙', thread: 'open' },
      ],
    }),
  };
  input.contextPack!.items.push(row);
  const prompt = taskPrompt(input);
  expect(prompt).toContain(previewMaterial(row));
  for (const word of ['作者确认', '推断', '候选', '事后', '知情范围有限', '尚未决定'])
    expect(prompt).toContain(word);
  expect(prompt).not.toMatch(/internal-key|relevantFacts|events\//);
  row.content = '{';
  expect(() => taskPrompt(input)).toThrow();
});

import { withVariant } from '../electron/main/agents/writer-variant';
import { writingFormat } from '../electron/main/agents/writer-output';
import { hashText } from '../electron/main/utils';

it.each([
  ['continue', '偏在这时', '未尽的事'],
  ['dialogue', '听着上句', '各人惯用'],
  ['polish', '原句和试改', '人的口气'],
] as const)('按写作方式连读，只在启用技法的请求里出现 %s', (mode, condition, voice) => {
  const input = { ...setup('照原来的写法来'), mode };
  const plain = withVariant(input, 'noSkills');
  const preview = invocationPreview(input);
  const prompt = taskPrompt(input);
  expect(preview.methods).toHaveLength(1);
  expect(preview.methods[0].guidance).toContain(condition);
  expect(prompt).toContain(voice);
  expect(prompt).toContain(preview.methods[0].guidance);
  expect(taskPrompt(plain)).not.toContain(condition);
  expect(taskPrompt(plain)).toContain(input.objective);
  expect(taskPrompt(plain)).toContain('当前章内容');
  expect(writingFormat(input)).toEqual(writingFormat(plain));
});
it('只保留本次请求的场景技法，未命中时不借题材或旧稿猜测', () => {
  const req = setup('第一人称，科幻，写安静的日常');
  expect(ids(withVariant(req, 'sceneOnly'))).toEqual(['still']);
  expect(ids(req)).toContain('world');
  expect(ids(req)).toContain('viewpoint');
  expect(ids(withVariant(setup('第一人称，科幻'), 'sceneOnly'))).toEqual([]);
  expect(taskPrompt(withVariant(req, 'sceneOnly'))).toContain('引用里的情绪、冲突与回收');
  expect(writingFormat(withVariant(req, 'sceneOnly'))).toBe(writingFormat(req));
});
it('人物后续试验只改本轮技法，授权材料、交稿格式和原有路径不变', () => {
  const input = setup('第一人称，家庭关系，写安静的日常');
  const before = taskPrompt(input);
  const trial = withVariant(input, 'afterward');
  expect(ids(trial)).toEqual(['afterward']);
  const prompt = taskPrompt(trial);
  expect(prompt).toContain('谁得为这件事改主意');
  expect(prompt).toContain(input.objective);
  expect(prompt).toContain('引用里的情绪、冲突与回收');
  expect(writingFormat(trial)).toEqual(writingFormat(input));
  expect(taskPrompt(input)).toEqual(before);
  expect(before).not.toContain('谁得为这件事改主意');
});
it('对照只改变目标因素。同一份资料仍在，常规调用不能从界面数据继承试验标记', () => {
  const input = setup('写得安静');
  const bare = withVariant(input, 'noSkills');
  const edits = withVariant(input, 'legacyOutput');
  const routes = withVariant(input, 'routes');
  expect(ids(bare)).toEqual([]);
  expect(ids(edits)).toEqual(ids(input));
  expect(ids(routes)).toEqual([...ids(input), 'routes']);
  expect(writingFormat(edits)).toBe('edits');
  expect(writingFormat(structuredClone(edits))).toBe('append');
  expect(writingFormat(bare)).toBe('append');
  expect(taskPrompt(bare)).not.toContain(selectSkills(input)[0].text);
  for (const request of [input, bare, edits, routes]) {
    const prompt = taskPrompt(request) + '\n\n' + outputInstructions(request);
    expect(prompt).toContain('当前章内容');
    expect(prompt).toContain('引用里的');
    const { record } = planAttempt({ input: request, prompt, startHashes: {}, id: 'writer', writable: true });
    expect(record.promptDigest).toBe(hashText(prompt));
    expect(record.appliedSkills).toEqual(selectSkills(request).map((x) => x.label));
  }
});
it('作者点明情绪问题才把相应技法带进按意见改稿，旧评论不触发', () => {
  const note = '这里情绪太平淡，但不要过度煽情。';
  const request = { ...setup(note), mode: 'revise' as const };
  expect(ids(request)).toEqual(['writer.revise', 'emotion']);
  expect(ids({ ...request, commentIds: ['old'] })).toEqual(['writer.revise']);
  expect(ids({ ...request, commentIds: ['old'], revisionNote: note })).toEqual(['writer.revise', 'emotion']);
  expect(ids({ ...request, objective: '别加强感情，照原来改。' })).toEqual(['writer.revise']);
  expect(ids({ ...request, objective: '这章只想解决两处。称呼错了。' })).toEqual(['writer.revise']);
  expect(ids({ ...request, objective: '只改以下两个问题。别加强情绪。' })).toEqual(['writer.revise']);
  expect(ids({ ...request, objective: '只改以下两个问题。这里情绪太平淡。' })).toContain('emotion');
});
