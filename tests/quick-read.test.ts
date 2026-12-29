import { expect, it } from 'vitest';
import { editorQuestion, quickRead } from '../electron/main/agents/quick-read';

const quote = '定位句。';
const content = '# 第一章 标题\n\n前句。\n<!-- 隐藏句。 -->\n定位句。后句。\n重复。重复。';
const prior = '# 第十一章 另一个标题\n\n记录在前。<!-- 不给看。 -->过了一天。又记了两笔。又记了两笔。定位句。末句在外。';
function verifyPrior(evidence: string, kind = 'continuity') {
  const end = prior.indexOf('末句');
  const read = quickRead({
    content, editable: quote, sources: [prior.slice(0, end), '末句在外。'],
    notes: '前文 11\n' + prior.slice(0, end) + '\n资料\n末句在外。',
    chapters: [{ number: 11, original: prior, start: 0, end }],
  });
  expect(read.version).toBe('quick-read-17');
  return read.parse(JSON.stringify({
    reading: '印象', keep: '后句。', why: '缘由',
    issues: [{ kind, quote, evidence, impact: '影响', cause: '原因', direction: '建议' }],
  }));
}
it.each(['第十一章：“记录在前。”另有“过了一天。”', '前文 11：“记录在前。”\n“过了一天。”'])(
  '按给出的篇号核对每处旁证，保留出处 %s', (evidence) => {
    const result = verifyPrior(evidence);
    expect(result.accepted).toBe(1);
    expect(result.request).toContain('旁证 · 前文 11 · 记录在前。');
    expect(result.request).toContain('旁证 · 前文 11 · 过了一天。');
    expect(verifyPrior(evidence, 'uncertain').accepted).toBe(0);
  }
);
it.each([
  '第十二章：“记录在前。”', '第一一十一章：“记录在前。”', '前文 11：“记录在前。”另有“记错了。”',
  '前文 11：“记录在前。”另有“末句在外。”',
  '前文 11：“另一个标题”', '前文 11：“不给看。”', '前文 11：“又记了两笔。”', '前文 11：“定位句。”',
  '前文 11：“记录在前。”另有“记录在前”', '前文 11：“记录在前。”另有“过了一天。”后续猜测',
])('不从其他资料借证，不接受重叠、不可见和不完整的具名引文 %s', (evidence) => {
  expect(verifyPrior(evidence).request).toBe('');
});
it('同一意见可核对已读前文、资料内有明确篇名的原文和当章，不借相邻章节补证',()=>{
  const ref='一段讨论。\n\n前传第一章\n\n出门前关了灯。\n<!--柜台空着。-->\n\n一时没有人来。\n\n前传第二章\n\n茶已经凉了。';
  const cite='前文 11：“记录在前。”\n前传第一章：“出门前关了灯。”另有“一时没有人来。”\n本章：“后句。”';
  const send=(evidence:string,reference=ref,notes=reference,kind='continuity',included=true)=>{
    const check=quickRead({content,editable:quote,sources:included?[prior,reference]:[prior],reference,notes,
      chapters:[{number:11,original:prior,start:0,end:prior.length}]});
    return check.parse(JSON.stringify({reading:'印象',keep:'后句。',why:'缘由',
      issues:[{kind,quote,evidence,impact:'影响',cause:'原因',direction:'方向'}]}));
  };
  const result=send(cite);
  expect(result.accepted).toBe(1);
  expect(result.request).toContain('旁证 · 资料 前传第一章 · 出门前关了灯。');
  expect(result.request).toContain('旁证 · 前文 11 · 记录在前。');
  expect(result.request).toContain('旁证 · 本章 · 后句。');
  expect(send(cite.replaceAll('\n','\r\n'),ref.replaceAll('\n','\r\n')).accepted).toBe(1);
  for(const bad of ['茶已经凉了。','柜台空着。','前传第一章','出门前','出门前关灯。','一段讨论。','记录在前。','定位句。'])
    expect(send(cite.replace('一时没有人来。',bad)).accepted,bad).toBe(0);
  for(const bad of [cite+'前传第二章：“茶已经凉了。”',cite.replace('前传','番外'),cite.replace('前传第一章','前传第二章'),
    cite.replace('前传第一章','第一章'),cite.replace('前文 11','前传第一章'),cite+'后文',cite.replace('11','10')])
    expect(send(bad).accepted,bad).toBe(0);
  for(const other of [ref+'\n前传第一章',ref.replace('一段讨论。','出门前关了灯。'),ref.replace('前传第一章','我说前传第一章'),
    ref.replace('前传第一章','<!--\n前传第一章\n-->'),ref.replace('一时没有人来。','## 下一节\n一时没有人来。')])
    expect(send(cite,other).accepted,other).toBe(0);
  expect(send(cite,ref,ref.slice(0,8)).accepted).toBe(0);
  expect(send(cite,ref,ref,'continuity',false).accepted).toBe(0);
  expect(send(cite,ref,ref,'uncertain').accepted).toBe(0);
});

it('引文里还带一句完整对白。不给省略、挪换或增补引号的文本放行',()=>{
  const first='他站了起来，喊：“到站了！”';
  const old=first+'\n\n他坐了回去。';
  const check=quickRead({content,editable:quote,sources:[old],chapters:[{number:1,original:old,start:0,end:old.length}]});
  const send=(evidence:string)=>check.parse(JSON.stringify({reading:'印象',keep:'后句。',why:'缘由',
    issues:[{kind:'continuity',quote,evidence,impact:'影响',cause:'原因',direction:'方向'}]}));
  const good='前文 1：“'+first+'”另有“他坐了回去。”';
  expect(send(good).request).toContain('前文 1 · '+first);
  for(const bad of [good.replace('：“到','：到'),good.replace('！”','！'),good.replace('：“到','：““到'),
    good.replace('回去','回来'),good+'漏了',good.replace('到站了','到站啦')])
    expect(send(bad).accepted,bad).toBe(0);
});

it('夹着叙述的对白若是完整连续原话，按一处核对，保留话语的引号和出处', () => {
  const line = '“一早，”他摇了摇头，“我就看见了。”';
  const earlier = '# 正篇第三章\n\n' + line;
  const ref = '前传第一章\n\n' + line + '\n\n前传第二章\n\n别处。';
  const current = content + '\n\n' + line;
  const run = (evidence: string, original = earlier, end = original.length, text = content) =>
    quickRead({
      content: text, editable: quote, sources: [original.slice(0, end), ref],
      notes: original.slice(0, end) + '\n' + ref, reference: ref,
      chapters: [{number: 3, original, start: 0, end}],
    }).parse(JSON.stringify({
      reading: '印象', keep: '后句。', why: '理由',
      issues: [{kind: 'continuity', quote, evidence, impact: '影响', cause: '原因', direction: '建议'}],
    }));
  const label = '前文 3：' + line;
  const mix = '本章：“前句。”\n前传第一章：' + line;
  expect(run(mix).request).toContain('旁证 · 本章 · 前句。\n旁证 · 资料 前传第一章 · ' + line);
  expect(run(label + '\r\n本章：“后句。”').request).toContain('旁证 · 前文 3 · ' + line);
  expect(run('本章：' + line, earlier, earlier.length, current).request).toContain('旁证 · 本章 · ' + line);
  expect(run('本章：“前句。”前文 3：“我就看见了。”').accepted).toBe(1);
  expect(run('前文 3：“我就看见了。”本章：“后句。”').accepted).toBe(1);
  expect(run('前文 3：“甲乙。”前文 4：“丙丁。”', '“甲乙。”前文 4：“丙丁。”').accepted).toBe(0);
  for (const invalid of [label.replace('他', '她'), label.replace('，”', '，'), label + '补充',
    label.slice(0, -1), label.replace('3', '2'), mix.replace('第一章', '第二章'), mix + '\n读者：别处。']) {
    expect(run(invalid).accepted, invalid).toBe(0);
  }
  expect(run(label, earlier, earlier.length - 1).accepted).toBe(0);
  expect(run(label, earlier, earlier.length, current).accepted).toBe(0);
  expect(run(label, earlier + '\n' + line).accepted).toBe(0);
  expect(run(label, '<!-- ' + line + ' -->').accepted).toBe(0);
  expect(run(label, earlier.replace('头，', '头，\n\n')).accepted).toBe(0);
});

it('单句也应核实出处', () => {
  expect(verifyPrior('第 11 篇：“记录在前。”').request).toContain('旁证 · 前文 11 · 记录在前。');
});
it.each(['\n', '\r\n'])('具名旁证可以跨自然段，逐字保留换行和出处 %j', (eol) => {
  const before = ['三更。', '', '桥上静下来。', '', '第一声响了。'].join(eol);
  const after = ['天亮了。', '', '又过了一天。'].join(eol);
  const text = [before, after, quote, '收住。'].join(eol);
  const earlier = '另一天。' + eol + eol + '另一件事。';
  const send = (evidence: string, end?: number, kind = 'continuity') =>
    quickRead({
      content: text, editable: quote, sources: [earlier],
      chapters: end ? [{ number: 3, original: earlier, start: 0, end }] : [],
    }).parse(JSON.stringify({
      reading: '感受', keep: '收住。', why: '缘由',
      issues: [{ kind, quote, evidence, impact: '影响', cause: '原因', direction: '方向' }],
    }));
  const both = '本章：“' + before + '”另有“' + after + '”';
  const prior = '前文 3：“' + earlier + '”';
  const read = send(both);
  expect(read.accepted).toBe(1);
  expect(read.request).toContain('旁证 · 本章 · ' + before);
  expect(read.request).toContain('旁证 · 本章 · ' + after);
  expect(send(prior + eol + both, earlier.length).request).toContain('旁证 · 前文 3 · ' + earlier);
  expect(send(prior + both, earlier.length - 1).request).toBe('');
  expect(send(prior + both).request).toBe('');
  expect(send(both, earlier.length, 'uncertain').request).toBe('');
  for (const fake of [
    both.replace('桥上静下来。', ''), both.replace('又过了一天。', '又过了两天。'),
    both.replace(after, '三更。'), both.replace(after, after + eol + quote),
    both + '补述', both + '本章：“收住。”', '本章：“' + before + '”另有“' + after,
    '本章：“' + before + '”另有“' + after + '”另有“收住。”',
  ]) expect(send(fake, earlier.length).request, fake).toBe('');
});
it('整段引用不能跨过批注，也不能跨过两个不相接的前文摘录', () => {
  const lines = '已读。\n\n没读。\n\n又读到。';
  const text = '可见。\n<!-- 保留。 -->\n下一行。';
  const read = quickRead({
    content: text + '\n' + quote, editable: quote, sources: [text, lines],
    chapters: [
      { number: 2, original: lines, start: 0, end: 3 },
      { number: 2, original: lines, start: lines.indexOf('又'), end: lines.length },
    ],
  });
  for (const evidence of ['前文 2：“' + lines + '”', '本章：“' + text + '”', '本章：“可见。\n下一行。”']) {
    expect(read.parse(JSON.stringify({
      reading: '印象', keep: '可见。', why: '缘由',
      issues: [{ kind: 'continuity', quote, evidence, impact: '影响', cause: '原因', direction: '方向' }],
    })).request).toBe('');
  }
});
it('时间先后须对读两篇前文与眼前两处时，逐组按来源完整核对，保留待确认的分歧',()=>{
  const other='后来期限变了。';
  const check=quickRead({
    content,editable:quote,sources:[prior,other],notes:'核对两处变化',
    chapters:[{number:11,original:prior,start:0,end:prior.indexOf('末句')},
      {number:13,original:other,start:0,end:other.length}],
  });
  const evidence='前文 11：“记录在前。”另有“过了一天。”前文 13：“后来期限变了。”\n本章：“前句。”另有“后句。”';
  const send=(evidence:string,kind='continuity')=>check.parse(JSON.stringify({
    reading:'印象',keep:'后句。',why:'缘由',
    issues:[{kind,quote,evidence,impact:'影响',cause:'原因',direction:'建议'}],
  }));
  const result=send(evidence);
  expect(result.accepted).toBe(1);
  expect(result.request.match(/旁证 · /g)).toHaveLength(5);
  expect(result.request).toContain('旁证 · 本章 · 前句。');
  expect(result.request).toContain('旁证 · 前文 13 · 后来期限变了。');
  const uncertain=send(evidence,'uncertain');
  expect(uncertain.accepted).toBe(0);
  expect(uncertain.explanation).toContain('有待确认');
  for(const mixed of [
    evidence+'另一句',evidence.replace('后来期限变了。','后来期限没变。'),evidence.replace('13','14'),
    evidence.replace('过了一天。','末句在外。'),evidence.replace('前句。',quote),
    evidence.replace('后句。','重复。'),evidence.replace('后句。','隐藏句。'),
    evidence.replace('后句。','前句'),evidence.replace('13','11'),evidence.replace('前文 13','前文 11'),
    evidence.replace('前文 13','漏一句前文 13'),evidence.replace('前文 13：“后来期限变了。”','第十一章：“过了一天。”'),
  ])expect(send(mixed).accepted,mixed).toBe(0);
});
it('不能用完整材料里的同名文字补足一段缺失的具名旁证',()=>{
  const named='前文 11：“记录在前。”本章：“正文没有。”';
  const result=quickRead({content,editable:quote,sources:[named],notes:named,
    chapters:[{number:11,original:prior,start:0,end:prior.length}]}).parse(JSON.stringify({
      reading:'印象',keep:'后句。',why:'缘由',
      issues:[{kind:'continuity',quote,evidence:named,impact:'影响',cause:'原因',direction:'建议'}],
    }));
  expect(result.accepted).toBe(0);
});

const check = (evidence: string, changes = {}, editable = quote, sources: string[] = []) => {
  const issue = {
    kind: 'continuity',
    quote,
    evidence,
    impact: '影响',
    cause: '成因',
    direction: '方向',
    ...changes,
  };
  return quickRead({ content, editable, sources, notes: sources.join('\n') }).parse(
    JSON.stringify({ reading: '感受', keep: '前句。', why: '理由', issues: [issue] })
  );
};

it.each(['前句。', '后句。'])('选段之外的本章可见原句可作旁证 %s', (evidence) => {
  const result = check(evidence);
  expect(result.accepted).toBe(1);
  expect(result.request).toContain('旁证 · ' + evidence);
});
it.each(['', quote, '定位', '句。后句。', '重复。', '隐藏句。', '标题', '不存在。'])(
  '旁证不唯一、重叠、非正文或不存在时仅提示作者 %s',
  (evidence) => {
    const result = check(evidence);
    expect(result.accepted).toBe(0);
    expect(result.request).toBe('');
    expect(result.explanation).toContain('留给作者');
  }
);
it('原稿含有相同定位句时仍不可自证，可用确实只在附带资料里的旁证', () => {
  expect(check(quote, {}, quote, [quote]).accepted).toBe(0);
  expect(check('附带句。', {}, quote, ['附带句。']).accepted).toBe(1);
  expect(check('附带句。', {}, quote, ['<!--附带句。-->']).accepted).toBe(0);
});
it.each(['前句。\n后句。', '后句。\r\n\r\n前句。'])('两条分散的本章旁证要分别定位和展示 %s', (evidence) => {
  const result = check(evidence);
  expect(result.accepted).toBe(1);
  for (const part of ['前句。', '后句。']) {
    expect(result.request).toContain('旁证 · ' + part);
    expect(result.explanation).toContain('旁证 · ' + part);
  }
  expect(check(evidence, { kind: 'uncertain' }).accepted).toBe(0);
});
it.each([
  '前句。\n隐藏句。', '前句。\n标题', '前句。\n没有这句话。', '前句。\n重复。',
  '前句。\n定位', '定位句。\n后句。', '前句。\n句。后句。', '前句。\n前句。',
  '前句。\n前句', '前句。\n后句。\n杜撰。', '前句。\n仅在资料里。',
])('分行不能掩盖任何一条有问题的章内旁证 %s', (evidence) => {
  const result = check(evidence, {}, quote, ['仅在资料里。']);
  expect(result.explanation).toContain('缺少可核对的旁证');
  expect(result.request).toBe('');
});
it('连续跨行原话仍按整段核对，包括附带资料；不同资料不能拼起来', () => {
  const multi = '资料上句。\n资料下句。';
  expect(check(multi, {}, quote, [multi]).request).toContain('旁证 · ' + multi);
  expect(check(multi, {}, quote, multi.split('\n')).request).toBe('');
  expect(check('后句。\n重复。').request).toContain('旁证 · 后句。\n重复。');
});
it('截断的选段不能让隐藏内容或题目变成可修改正文', () => {
  for (const invisible of ['隐藏句。', '标题', '脱离原稿。']) {
    expect(check('', { kind: 'reading', quote: invisible }, invisible).accepted).toBe(0);
  }
});
it('证据成立也不把不确定的意见变成自动修订，普通阅读意见无需佐证', () => {
  expect(check('前句。', { kind: 'uncertain' }).accepted).toBe(0);
  expect(check('', { kind: 'reading' }).accepted).toBe(1);
});

it('完整新章才可指出错失的期待，须有本章依次出现且互不重叠的两处原文', () => {
  const body = '出门前先找人。人还没来。已经走了。重复。重复。';
  const whole = { content: '# 第一章 标题\n\n' + body, editable: body, sources: [prior], wholeChapter: true };
  const read = quickRead(whole);
  expect(read.version).toBe('quick-read-18');
  expect(read.schema.properties.issues.items.properties.kind.enum).toContain('missed');
  expect(read.prompt).toContain('最想看的那一下');
  const issue = (evidence: string, quote = '已经走了。') => ({
    kind: 'missed', evidence, quote, impact: '影响', cause: '原因', direction: '建议',
  });
  const receipt = (...issues: ReturnType<typeof issue>[]) =>
    JSON.stringify({ reading: '感受', keep: '人还没来。', why: '理由', issues });
  const accepted = read.parse(receipt(issue('出门前先找人。')));
  expect(accepted.accepted).toBe(1);
  expect(accepted.request).toContain('读者原先在等什么 · 出门前先找人。');
  expect(accepted.request).toContain('读到这里错过了 · 已经走了。');
  expect(read.parse(receipt()).request).toBe('');
  for (const invalid of [
    issue(''), issue('标题'), issue('记录在前。'), issue('已经走了。'), issue('人还没来。已经'),
    issue('已经走了。', '出门前先找人。'), issue('出门前先找人。', '重复。'),
    issue('人还没来。', '原稿里没有这句。'), issue('重复。', '走了。'),
  ]) {
    const response = read.parse(receipt(invalid));
    expect(response.request).toBe('');
    expect(response.explanation).toContain('留给作者');
  }
  const two = read.parse(receipt(issue('出门前先找人。'), issue('记录在前。')));
  expect(two.accepted).toBe(1);
  expect(two.request).not.toContain('记录在前。');
  for (const page of [{ ...whole, wholeChapter: false }, { ...whole, editable: '已经走了。' }]) {
    const plain = quickRead(page);
    expect(plain.schema.properties.issues.items.properties.kind.enum).not.toContain('missed');
    expect(plain.prompt).not.toContain('最想看的那一下');
    expect(plain.prompt).not.toContain('分开判断');
    expect(() => plain.parse(receipt(issue('出门前先找人。')))).toThrow();
  }
});

it('同一处有两种疑问，只把有旁证的矛盾交给写手，悬而未决的部分留给作者', () => {
  const keep = '车到巷口。';
  const evidence = '张叔把三件大衣交给她。';
  const quote = '随即收下张叔那两件大衣，她说还欠一件。';
  const body = keep + evidence + quote;
  const reader = quickRead({ content: body, editable: body, wholeChapter: true, sources: [] });
  expect(reader.prompt).toContain('分开判断');
  expect(reader.prompt).toContain('人物记错、说谎');
  const common = { evidence, quote, impact: '看不清她在数什么。' };
  const review = reader.parse(JSON.stringify({
    reading: '想知道她为什么在等。', keep, why: '有动静了。',
    issues: [
      { ...common, kind: 'uncertain', cause: '谁欠谁', direction: '问清旧约' },
      { ...common, kind: 'continuity', cause: '同一批前后不一', direction: '核对实收件数' },
    ],
  }));
  expect([review.accepted, review.total]).toEqual([1, 2]);
  expect(review.explanation).toContain('问清旧约');
  expect(review.request).toContain('核对实收件数');
  expect(review.request).toContain('旁证 · ' + evidence);
  expect(review.request).not.toContain('问清旧约');
});

it('开篇试读不预告创作安排，编辑核对人物动机，二者都可以没有修改建议', () => {
  const page = { content, editable: quote, sources: [] };
  const cold = quickRead(page);
  const edit = quickRead({ ...page, notes: '委托中的变化' });
  expect(cold.prompt).not.toContain('委托中的变化');
  expect(cold.prompt).not.toContain(editorQuestion);
  expect(edit.prompt).toContain('委托中的变化');
  expect(edit.prompt).toContain(editorQuestion);
  expect(edit.prompt).toContain('只听到了结果');
  expect(edit.prompt).toContain('跳过');
  expect(edit.prompt).toContain('具体好处');
  expect(cold.prompt).not.toContain('只听到了结果');
  expect(cold.prompt).toContain('具体阅读损失');
  for (const session of [cold, edit]) {
    expect(session.prompt).toContain('issues 留空');
    const receipt = session.parse(JSON.stringify({ reading: '感受', keep: quote, why: '理由', issues: [] }));
    expect(receipt.request).toBe('');
    expect(receipt.total).toBe(0);
  }
});
