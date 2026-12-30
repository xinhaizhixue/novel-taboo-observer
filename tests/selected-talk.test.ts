import { describe, expect, it } from 'vitest';
import { currentWritingIntent, writingRequest, type IdeaBook, type IdeaTurn } from '../src/shared/ideas';
import { excerptChoice, pickedReadings, selectedTalk, startChoice, talkChoices } from '../src/shared/selected-talk';

const turn=(id:string, author:string, reply:string):IdeaTurn=>
  ({id,at:'',angle:'talk',author,answer:{reply,clues:[{kind:'path',text:'别带摘记'}]}});
const example=():IdeaBook=>({
  revision:'1',
  turns:[turn('a','我想看她试一次。','试的是借他的手。'),turn('b','我喜欢他把那只手缩了回去。','请她再开一次口。'),
    turn('c','我又不想叫她求他了。','换她自己去吧。')],
  pins:[],
});
describe('挑当时的一来一回交给写手',()=>{
  const withReason=()=>{
    const book=example();
    book.pins=[{id:'like',turn:'a',source:'reply',quote:'借他的手',kind:'love',scope:'once',person:'',
      reason:'喜欢他临到眼前犹豫了。',paused:false}];
    return book;
  };
  it('讨论里现摘等同于逐轮选择，保留原有选择，不替换先前的节选',()=>{
    const b=example(), point={turn:'a',revision:b.revision,start:3,end:7};
    const chosen={...startChoice(b),exchanges:['c'],extracts:[{turn:'c',quote:'自己去'}]};
    const initial=structuredClone(chosen);
    const r=excerptChoice(b,point,chosen);
    const hand={...chosen,exchanges:['a','c'],extracts:[...chosen.extracts,{turn:'a',quote:'借他的手'}]};
    expect(selectedTalk(b,r)).toEqual(selectedTalk(b,hand));
    expect(selectedTalk(b,r).text).toContain('紧接着我说　我喜欢他把那只手缩了回去。');
    expect(chosen).toEqual(initial);
    expect(()=>excerptChoice(b,{...point,start:4},r)).toThrow('已经选过');
    expect(()=>excerptChoice(b,point,{...chosen,revision:'old'})).toThrow('变');
    expect(()=>excerptChoice(b,{...point,revision:'old'})).toThrow('变');
    expect(excerptChoice(b,point)).toMatchObject({extracts:[{turn:'a',quote:'借他的手'}]});
  });
  it('摘取不能捎回这次略过的标记，隐藏了一处的字面重合不能冒充同一位置',()=>{
    const b=withReason(), point={turn:'a',revision:b.revision,start:3,end:5};
    b.turns[0].answer!.reply+='借他一点。';
    expect(()=>excerptChoice(b,point)).toThrow('避开');
    b.pins[0].scope='book';
    const s=startChoice(b);
    expect(()=>excerptChoice(b,point,{...s,pins:[]})).toThrow('避开');
    b.turns[1].answer!.reply='借他的手。借他一顶帽子。';
    const later={...point,turn:'b',start:0,end:2};
    expect(()=>excerptChoice(b,later,{...s,reasonsOnly:['like']})).toThrow('避开');
    expect(excerptChoice(b,{...later,start:5,end:7},{...s,reasonsOnly:['like']})).toMatchObject({reasonsOnly:['like']});
    b.pins[0].paused=true;
    expect(()=>excerptChoice(b,point)).toThrow('避开');
    b.turns[0].hidden=true;
    expect(()=>excerptChoice(b,point)).toThrow('变');
  });
  it('从旧讨论往回试写，可只略过旧回答之后的发言，另选的下一轮和标记不受影响',()=>{
    const book=withReason();
    const base={...startChoice(book),exchanges:['a']};
    const noNext={...base,skipFollowup:['a']};
    expect(selectedTalk(book,base).text).toContain('紧接着我说　我喜欢他把那只手缩了回去。');
    const packet=selectedTalk(book,noNext);
    expect(packet.text).not.toContain('那只手缩了回去');
    expect(packet.oneTime).toEqual(['like']);
    expect(selectedTalk(book,{...noNext,exchanges:['a','b']}).text).toContain('我当时说　我喜欢他把那只手缩了回去。');
    expect(selectedTalk(book,{...noNext,exchanges:['a','b']}).text).toContain('紧接着我说　我又不想叫她求他了。');
    expect(selectedTalk(book,{...base,exchanges:['a','b']}).text).not.toContain('紧接着我说　我喜欢他把那只手缩了回去。');
  });
  it('喜欢的理由可单独交给写手，范围和单次使用不变，原文及默认交法不动',()=>{
    const b=withReason(), original=structuredClone(b);
    const s=startChoice(b);
    const usual=selectedTalk(b,s);
    expect(usual.text).toContain('〔喜欢，未定 · 这一次写作〕借他的手\n作者的分寸或理由　喜欢他临到眼前犹豫了。');
    const choice={...s,reasonsOnly:['like']};
    const p=selectedTalk(b,choice);
    expect(p.text).toContain('〔喜欢，未定 · 这一次写作〕只带理由　喜欢他临到眼前犹豫了。');
    expect(p.text).not.toContain('借他的手');
    expect(p.oneTime).toEqual(['like']);
    expect(selectedTalk(b,{...choice,pins:[]})).toMatchObject({text:'',oneTime:[]});
    expect(selectedTalk(b,s)).toEqual(usual);
    expect(b).toEqual(original);
    const pin=b.pins[0];
    pin.scope='person';pin.person='乙';
    expect(selectedTalk(b,choice).text).toContain('只对乙〕只带理由');
    expect(selectedTalk(b,choice).oneTime).toEqual([]);
    expect(()=>selectedTalk(b,choice,154)).toThrow('太多');
  });
  it('不让整轮、节选或紧接着说的话把原句带回。改动标记后要重新选择',()=>{
    const b=withReason();
    b.pins[0].scope='book';
    b.turns[1].author+='借他的手。';
    b.turns[2].answer!.reply='也别借他的手了。';
    const s={...startChoice(b),exchanges:['a','c'],reasonsOnly:['like']};
    const p=selectedTalk(b,s);
    expect(p.text).not.toContain('借他的手');
    expect(p.text).toContain('试的是〔未带这句〕。');
    expect(p.text).toContain('紧接着我说　我喜欢他把那只手缩了回去。〔未带这句〕。');
    expect(p.text).toContain('也别〔未带这句〕了。');
    expect(()=>selectedTalk(b,{...s,extracts:[{turn:'c',quote:'借他的手'}]})).toThrow('节选');
    expect(()=>selectedTalk({...b,revision:'2'},s)).toThrow('重新挑选');
    expect(()=>selectedTalk(b,{...s,reasonsOnly:['unknown']})).toThrow('重新挑选');
    b.pins[0].paused=true;
    expect(()=>selectedTalk(b,s)).toThrow('重新挑选');
  });
  it('不能借此删掉已定、明确不走、还没想通或暂留的原话，也不转交空白理由',()=>{
    const b=withReason(), s={...startChoice(b),reasonsOnly:['like']};
    for (const k of ['keep','avoid','later','unsure'] as const) {
      b.pins[0].kind=k;
      expect(()=>selectedTalk(b,s)).toThrow('重新挑选');
    }
    b.pins[0].kind='love';b.pins[0].reason='　 ';
    expect(()=>selectedTalk(b,s)).toThrow('重新挑选');
  });
  it('理由或另一条仍含这句时请作者取舍，不改写边界或理由',()=>{
    const b=withReason(), s={...startChoice(b),reasonsOnly:['like']};
    b.pins.push({...b.pins[0],id:'known',kind:'keep',scope:'book',quote:'试的是借他的手。',reason:''});
    expect(()=>selectedTalk(b,{...s,pins:['like','known']})).toThrow('仍有原句');
    expect(selectedTalk(b,s).text).not.toContain('借他的手');
    b.pins[0].reason='喜欢借他的手。';
    expect(()=>selectedTalk(b,s)).toThrow('仍有原句');
  });
  it('只带标记时可另点出处。章目仅供本地再挑，不能把来信、原稿或页码混进写作内容',()=>{
    const b=withReason(), path='manuscript/第二章.md', hash='a'.repeat(64);
    b.turns[0].pages=[{path,hash,characters:301}];
    b.turns[0].receipt={id:'r',state:'completed',startedAt:'x',promptVersion:'reader-letter-1'};
    const base=startChoice(b), opt={...base,sourcePins:['like']};
    const before=structuredClone(b);
    expect(pickedReadings(b,base)).toEqual([]);
    expect(pickedReadings(b,opt)).toEqual([{round:1,pages:[{path,hash}]}]);
    expect(selectedTalk(b,opt)).toEqual(selectedTalk(b,base));
    expect(selectedTalk(b,opt).text).not.toMatch(/试的是|第二章|manuscript/);
    expect(b).toEqual(before);
    for (const choice of [{pins:[]},{sourcePins:['unknown']},{revision:'changed'},{reasonsOnly:['like']}])
      expect(pickedReadings(b,{...opt,...choice})).toEqual([]);
    b.turns[0].hidden=true;
    expect(pickedReadings(b,opt)).toEqual([]);
    b.turns[0].hidden=false;
    b.pins[0].paused=true;
    expect(pickedReadings(b,opt)).toEqual([]);
  });
  it('两处原句来自同一章只列一次，不携带选区。不同版本不合并，来源异常不补猜',()=>{
    const b=withReason(), path='manuscript/第二章.md', hash='a'.repeat(64);
    b.turns[0].excerpts=[{path,hash,start:0,end:10},{path,hash,start:23,end:46}];
    b.pins.push({...b.pins[0],id:'other',quote:'试的是'});
    const s={...startChoice(b),sourcePins:['like','other']};
    expect(pickedReadings(b,s)).toEqual([{round:1,pages:[{path,hash}],excerptsOnly:true}]);
    b.turns[0].excerpts[0].hash='b'.repeat(64);
    expect(pickedReadings(b,s)).toEqual([]);
    delete b.turns[0].excerpts;
    b.turns[0].pages=[{path:'canon/资料.md',hash,characters:88}];
    expect(pickedReadings(b,s)).toEqual([]);
    b.turns[0].pages=[{path,hash,characters:88}];
    expect(pickedReadings(b,{...s,exchanges:['a']})).toEqual([{round:1,pages:[{path,hash}]}]);
    b.turns[0].problem='没有收到回答';
    expect(pickedReadings(b,s)).toEqual([]);
  });
  it('同轮标记与问答合在一行，按原顺序列。失败、尚未结束或对不上原话的标记不补来历',()=>{
    const b=withReason(), path='manuscript/旧稿.md',hash='b'.repeat(64);
    b.turns.forEach(t=>{t.pages=[{path,hash,characters:72}];});
    const choice={...startChoice(b),exchanges:['c','a'],sourcePins:['like']};
    expect(pickedReadings(b,choice).map(v=>v.round)).toEqual([1,3]);
    const pinOnly={...choice,exchanges:[]};
    for(const state of ['failed','running'] as const){
      b.turns[0].receipt={id:'r',startedAt:'t',state};
      expect(pickedReadings(b,choice).map(v=>v.round)).toEqual([3]);
    }
    delete b.turns[0].receipt;
    b.pins[0].quote='从来没有过这句话';
    expect(pickedReadings(b,pinOnly)).toEqual([]);
    expect(pickedReadings(b,choice)).toHaveLength(2);
    b.turns[0].pages!.push({path,hash,characters:72});
    b.turns[2].pages![0].hash='缺旧稿版本';
    expect(pickedReadings(b,choice)).toEqual([]);
  });
  it('参考来源只认挑中的轮。节选仍可核对该轮原稿，不从自动带上的话、标记或旧版本推测',()=>{
    const b=example(), path='manuscript/一.md';
    b.turns.forEach((t,i)=>{t.pages=[{path,hash:String(i).repeat(64),characters:30}];});
    b.pins=[{id:'p',turn:'b',source:'reply',quote:'开一次口',reason:'',kind:'love',
      scope:'book',person:'',paused:false}];
    const s={...startChoice(b),exchanges:['c','a','a'],extracts:[{turn:'a',quote:'他的手'}]};
    const packet=selectedTalk(b,s);
    const before=structuredClone(b);
    expect(pickedReadings(b,startChoice(b))).toEqual([]);
    expect(pickedReadings(b,s)).toEqual([0,2].map(i=>({round:i+1,pages:[{path,hash:String(i).repeat(64)}]})));
    expect(pickedReadings(b,{...s,revision:'0'})).toEqual([]);
    expect(selectedTalk(b,s)).toEqual(packet);
    expect(b).toEqual(before);
    b.turns[0].hidden=true;
    expect(pickedReadings(b,s)).toEqual([]);
  });
  it('只摘中间一段，仍分得清两句作者原话。前后没有顺手截进来，也没有改动旧讨论',()=>{
    const b=example();
    const quote='他在门外等。\n车一直没来。';
    b.turns[0].answer!.reply='头一句。'.repeat(3000)+quote+'末一句。';
    const s={...startChoice(b),exchanges:['a','c'],extracts:[{turn:'a',quote}]};
    const before=structuredClone(b);
    const packet=selectedTalk(b,s);
    expect(packet.text).toContain('我当时说　我想看她试一次。\n搭档回答节选（其余略）　'+quote+'\n紧接着我说　我喜欢');
    expect(packet.text).not.toMatch(/头一句|末一句/);
    expect(packet.text).toContain('搭档回答　换她自己去吧。');
    expect(packet.omitted).toBe(1);
    expect(selectedTalk(b,s,packet.text.length)).toEqual(packet);
    expect(()=>selectedTalk(b,s,packet.text.length-1)).toThrow('放不下');
    expect(b).toEqual(before);
  });
  it('摘录不得拼接、越过已遮住的话、来自别轮或空选。有问题绝不退回整轮',()=>{
    const b=example(), s={...startChoice(b),exchanges:['a']};
    const extract={turn:'a',quote:'借他的手'};
    for(const extracts of [[extract,extract],[{turn:'b',quote:'请她'}],[{...extract,quote:'   '}],
      [{...extract,quote:'试他的手'}],[{...extract,quote:'请她'}]])
      expect(()=>selectedTalk(b,{...s,extracts})).toThrow(/节选/);
    const pick={...s,extracts:[extract]};
    expect(()=>selectedTalk({...b,revision:'2'},pick)).toThrow('重新挑选');
    b.pins=[{id:'p',turn:'a',source:'reply',quote:'借他',reason:'',kind:'love',scope:'book',person:'',paused:false}];
    expect(()=>selectedTalk(b,pick)).toThrow(/第1轮/);
    for (const quote of ['试的是〔未带这句〕的手','试的是的手','〔未带这句〕','未带这句'])
      expect(()=>selectedTalk(b,{...s,extracts:[{...extract,quote}]})).toThrow(/第1轮/);
    expect(selectedTalk(b,{...s,extracts:[{...extract,quote:'的手。'}]}).text).not.toMatch(/借他|试的是/);
  });
  it('作者先选后来否定的一轮，再选开头，原话按顺序带去。中间不是默认同意',()=>{
    const b=example();
    const packet=selectedTalk(b,{...startChoice(b),exchanges:['c','a']});
    expect(packet.omitted).toBe(1);
    expect(packet.text).toMatch(/试的是借他的手。[\s\S]*紧接着我说　我喜欢.*[\s\S]*第3轮[\s\S]*又不想/);
    expect(packet.text).not.toContain('请她再开一次口');
    expect(packet.text).not.toContain('别带摘记');
    expect(currentWritingIntent(writingRequest('往下写',packet.text))).toBe('往下写');
    expect(selectedTalk(b,{...startChoice(b),exchanges:['a','b','b']}).text.split('把那只手')).toHaveLength(2);
  });
  it('没带的标记在原话里也遮住，带上的单次只出现一回；不动本书开关',()=>{
    const b=example();
    const pin={id:'p',turn:'a',source:'reply' as const,quote:'借他的手',reason:'仅此一次',kind:'love' as const,
      scope:'once' as const,person:'',paused:false};
    b.pins=[pin,{...pin,id:'x',turn:'b',source:'author',quote:'缩了回去',reason:'以后再想',scope:'book'},
      {...pin,id:'z',turn:'c',quote:'换她自己',paused:true}];
    const before=structuredClone(b);
    const s={...startChoice(b),pins:['p'],exchanges:['a','c']};
    const p=selectedTalk(b,s);
    expect(p.oneTime).toEqual(['p']);
    expect(p.text.split('借他的手')).toHaveLength(2);
    expect(p.text).not.toMatch(/缩了回去|以后再想|换她自己/);
    expect(selectedTalk(b,{...s,pins:[]}).text).not.toContain('借他的手');
    expect(b).toEqual(before);
  });
  it.each(['reader-letter-1','story-practice-1','story-probe-1','story-path-check-1','story-probe-pages-1','story-path-check-pages-1','story-excerpts-1','hidden','interrupted'])(
    '相邻的 %s 不得重新发出，不能跨过这一轮连接到下一句',kind=>{
      const b=example(), t=b.turns[1];
      if (kind==='hidden') t.hidden=true;
      else if (kind==='interrupted') t.problem='中断';
      else t.receipt={promptVersion:kind} as IdeaTurn['receipt'];
      const s=startChoice(b);
      expect(talkChoices(b,s)?.exchanges.map(r=>r.index)).toEqual([1,3]);
      expect(selectedTalk(b,{...s,exchanges:['a']}).text).not.toMatch(/紧接着|缩了|又不想/);
      expect(()=>selectedTalk(b,{...s,exchanges:['b']})).toThrow('重新挑选');
    });
  it('讨论更新、正文太长、无效引用必须重选。只挑原话不引入选读正文',()=>{
    const b=example(),s={...startChoice(b),exchanges:['a']};
    b.turns[0].pages=[{path:'manuscript/不重发.md',hash:'hash',characters:500}];
    expect(selectedTalk(b,s).text).toContain('当时另看过材料');
    expect(selectedTalk(b,s).text).not.toContain('不重发.md');
    b.turns[0].answer!.reply='一个长故事。'.repeat(2000);
    expect(()=>selectedTalk(b,s)).toThrow('放不下');
    expect(()=>selectedTalk(b,{...s,pins:['z']})).toThrow('重新挑选');
    expect(()=>selectedTalk({...b,revision:'2'},s)).toThrow('重新挑选');
  });
});
