import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.js';
import type { Settings } from '../../src/shared/types.js';
import { SerialQueue, readJson, writeJson } from './utils.js';

const integer=(min:number,max:number)=>z.number().int().min(min).max(max);
const reasoning=z.enum(['low','medium','high','xhigh']);
const model=z.string().trim().max(200).regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._:/+-]*)?$/);
const fields={
  appearance:{font:z.enum(['serif','kai','system']),size:integer(14,32),width:integer(440,1080),leading:z.number().min(1.4).max(2.8),theme:z.enum(['paper','white','night'])},
  evaluation:{enabled:z.boolean()},
  autosave:{enabled:z.boolean(),delayMs:integer(1000,120000),saveOnBlur:z.boolean()},
  recovery:{intervalMs:integer(1000,1800000),retentionDays:integer(1,3650),perRepositoryBytes:integer(1,Number.MAX_SAFE_INTEGER),globalBytes:integer(1,Number.MAX_SAFE_INTEGER)},
  observer:{inline:z.enum(['local','model']),adapter:z.enum(['codex','claude','traex']),mode:z.enum(['low','standard','high','manual']),
    idleMs:integer(5000,300000),changedCharacters:integer(20,2000),minimumIntervalMs:integer(10000,900000),sessionSoftBudget:integer(1,500)},
  agents:{codexWriterModel:model,codexReviewModel:model,writerReasoning:reasoning,reviewReasoning:reasoning},
  review:{afterWriter:z.boolean(),autoSequence:z.boolean(),smallEdits:z.enum(['changes','full','manual']),sequenceEvery:integer(1,50),window:integer(2,5)},
  navigator:{guidance:z.enum(['teaching','companion','free']),planning:z.enum(['outline','rolling','exploratory','managed'])}
} satisfies {[K in keyof Settings]:Record<keyof Settings[K],z.ZodTypeAny>};

function record(input:unknown):Record<string,unknown>{
  return input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:{};
}

/** Ignore invalid fields independently when reading old files. Reject invalid edits before publishing. */
function checked(base:Settings,input:unknown,editing=false):Settings{
  const result=structuredClone(base);
  for(const key of Object.keys(fields) as (keyof Settings)[]){
    const value=record(input)[key];
    if(value===undefined)continue;
    if(editing&&record(value)!==value)throw new Error('设置格式不正确，未保存。');
    for(const [name,schema] of Object.entries(fields[key])){
      const field=record(value)[name];
      if(field===undefined)continue;
      const parsed=schema.safeParse(field);
      if(parsed.success) (result[key] as Record<string,unknown>)[name]=parsed.data;
      else if(editing)throw new Error('设置内容无效，请检查数值范围或模型名称。');
    }
  }
  return result;
}

export class SettingsStore {
  private readonly target:string;
  private readonly writes=new SerialQueue();
  constructor(appData:string){this.target=path.join(appData,'settings.json');}

  async get():Promise<Settings>{
    return checked(DEFAULT_SETTINGS,await readJson<unknown>(this.target,{}));
  }

  update(patch:Partial<Settings>){
    return this.writes.run(async()=>{
      const stored=record(await readJson<unknown>(this.target,{}));
      const next=checked(checked(DEFAULT_SETTINGS,stored),patch,true);
      const data={...stored};
      for(const key of Object.keys(fields) as (keyof Settings)[])data[key]={...record(stored[key]),...next[key]};
      await writeJson(this.target,data);
      return next;
    });
  }
}
