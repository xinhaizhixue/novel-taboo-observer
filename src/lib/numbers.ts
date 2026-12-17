import {checkedTarget} from '../shared/writing-plan.js';

export function targetFromWan(raw:string) {
  const text = raw.trim();
  if (!text) return 0;
  if (!/^(?:\d+(?:\.\d{0,4})?|\.\d{1,4})$/.test(text) || Number(text)===0)
    throw new Error('预计篇幅需大于零，最多保留四位小数。不设目标可以留空。');
  return checkedTarget(Math.round(Number(text)*10000));
}

export function targetInWan(characters:number) {
  return characters ? String(characters/10000) : '';
}
