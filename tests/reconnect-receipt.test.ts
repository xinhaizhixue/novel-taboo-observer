import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { RunFiles, progressForAuthor } from '../electron/main/agents/run-files.js';

it('仅对已确认的重连留下分类，不存地址、原话、账号或回复内容', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'reconnect-'));
  try {
    const files = await RunFiles.create(base,'project-id','task-id');
    const examples = [
      'idle timeout waiting for SSE',
      'error sending request for url (https://private.test/author)',
      'stream disconnected before completion: stream closed before response.completed',
      'unexpected status 429 Too Many Requests',
      'unexpected status 504 Gateway Timeout',
      'unknown PRIVATE_ACCOUNT and 429 minutes',
    ];
    const events: string[] = [];
    const progress = progressForAuthor('task-id', e => events.push(String(e.payload)), 1080000, 480000);
    for (const detail of examples) {
      const frame = {type:'error',message:'Reconnecting... 1/5 (' + detail + ') PRIVATE_ACCOUNT'};
      files.record(JSON.stringify(frame));
      progress({type:'error',taskId:'task-id',at:'2026-01-01',payload:frame});
    }
    for (const line of [
      JSON.stringify({type:'error',message:'idle timeout waiting for SSE'}),
      JSON.stringify({type:'item.completed',message:'Reconnecting... 1/5 idle timeout waiting for SSE'}),
      'Reconnecting... 1/5 idle timeout waiting for SSE',
    ]) files.record(line);
    await files.close();
    const trace = await readFile(path.join(files.directory,'events.jsonl'),'utf8');
    const entries = trace.trim().split('\n').map(line => JSON.parse(line));
    expect(entries.map(r => r.event)).toEqual([...examples.map(()=>'reconnecting'),'error','item.completed','diagnostic']);
    expect(entries.map(r => r.reason)).toEqual(['idle','send','closed','rate','upstream','unknown',undefined,undefined,undefined]);
    expect(trace + events.join('')).not.toMatch(/private|author|timeout|429/i);
    expect(events[0]).toMatch(/等候数据超时.*重连.*26 分钟/);
    expect(events.at(-1)).toMatch(/^连接中断，助手正在重连/);
  } finally {
    await rm(base, {recursive:true,force:true});
  }
});
