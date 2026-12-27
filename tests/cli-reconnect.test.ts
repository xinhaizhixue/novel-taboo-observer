import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { monitorCli } from '../electron/main/agents/cli-output.js';
import { reconnectNotice } from '../electron/main/agents/adapter.js';
import { adapterFailure } from '../electron/main/agents/outcome.js';

afterEach(()=>vi.useRealTimers());
function stream() {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(),{
    stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()
  });
  const run=monitorCli(child as unknown as ChildProcessWithoutNullStreams,{
    taskId:'one',root:'.',prompt:'',readOnly:true,outputPath:'',emit:()=>{},
    startupTimeoutMs:18_000,activityTimeoutMs:4000,reconnectGraceMs:8_000,
  },frame=>({
    type:'raw',progress:frame.type==='answer',reconnecting:reconnectNotice(frame),
    failed:frame.type==='turn.failed',message:frame.type==='answer'?'交稿':undefined,
  }));
  const send=(type:string,message='Reconnecting... 2/5')=>child.stdout.write(JSON.stringify({type,message})+'\n');
  const close=()=>{child.emit('close',0,null);return run.completed;};
  return {send,close,child};
}
it('重连后仍能在原请求上收下回复',async()=>{
  const {send,close,child}=stream();
  vi.advanceTimersByTime(15_000);
  send('error');
  vi.advanceTimersByTime(9_000);
  send('answer');
  vi.advanceTimersByTime(3_000);
  expect(child.kill).not.toHaveBeenCalled();
  await expect(close()).resolves.toMatchObject({exitCode:0,finalMessage:'交稿'});
});
it('反复重连也只等到同一个截止点，之后到的回复与正常退出无效',async()=>{
  const {send,close,child}=stream();
  for(let n=0;n<5;n++) {vi.advanceTimersByTime(5000);send('error');}
  expect(child.kill).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(child.kill).toHaveBeenCalledOnce();
  send('answer');
  const done=await close();
  expect(done).toMatchObject({exitCode:124,finalMessage:''});
  expect(adapterFailure(done.exitCode,done.raw)).toContain('26 秒');
});
it('诊断、正文、普通错误和已结束的请求不获延长',async()=>{
  for (const failed of [false,true]) {
    const {send,close,child}=stream();
    child.stderr.write('Reconnecting... 2/5');
    send('message');
    send('error','ordinary');
    if(failed){send('error');send('turn.failed');}
    vi.advanceTimersByTime(18_000);
    expect(child.kill).toHaveBeenCalledOnce();
    await expect(close()).resolves.toMatchObject({exitCode:124});
  }
});
it('回复后的重连不能延长停滞时限',async()=>{
  const {send,close,child}=stream();
  send('answer');
  vi.advanceTimersByTime(3000);
  send('error');
  vi.advanceTimersByTime(1000);
  expect(child.kill).toHaveBeenCalledOnce();
  await expect(close()).resolves.toMatchObject({exitCode:124});
});
