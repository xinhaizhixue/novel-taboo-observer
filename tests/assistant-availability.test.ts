import { afterEach, expect, it, vi } from 'vitest';
import * as utils from '../electron/main/utils';
import { CodexAdapter } from '../electron/main/agents/codex';

afterEach(()=>{vi.restoreAllMocks();});
const killed=()=>Object.assign(new Error('local probe'),{cause:{killed:true}});
const output={stdout:'ok',stderr:''};

it.each(['--version','login'])('检测 %s 在本机繁忙时可延长一次，始终不发起模型请求',async phase=>{
  let first=true;
  const run=vi.spyOn(utils,'exec').mockImplementation(async (cmd,args)=>{
    if(args[0]===phase && first){first=false;throw killed();}
    return output;
  });
  const state=await new CodexAdapter('fake',false).info();
  expect(state).toMatchObject({available:true,authenticated:true});
  const calls=run.mock.calls;
  expect(calls.filter(args=>args[1][0]===phase).map(row=>row[3])).toEqual([phase==='login'?8000:5000,20000]);
  expect(calls.every(row=>row[0]==='fake' && ['--version','login','debug'].includes(row[1][0]))).toBe(true);
});
it('真正的未登录只检查一次，临时失败不误报退出登录',async()=>{
  let timeout=false;
  const run=vi.spyOn(utils,'exec').mockImplementation(async(cmd,args)=>{
    if(args[0]==='login')throw timeout?killed():new Error('login rejected');
    return output;
  });
  const adapter=new CodexAdapter('fake',false);
  expect(await adapter.info()).toMatchObject({available:false,authenticated:false});
  expect(run).toHaveBeenCalledTimes(2);
  timeout=true;
  const state=await adapter.info();
  expect(state.available).toBe(false);expect(state.authenticated).toBeUndefined();
  expect(state.reason).toContain('没有及时完成');
  expect(run).toHaveBeenCalledTimes(5);
});
it('启动太慢时停止重复探测，不把错误归因于未安装',async()=>{
  const run=vi.spyOn(utils,'exec').mockRejectedValue(killed());
  const state=await new CodexAdapter('fake',false).info();
  expect(state.reason).toContain('没有及时完成');
  expect(state.available).toBe(false);
  expect(run).toHaveBeenCalledTimes(2);
});
