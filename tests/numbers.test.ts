import {expect, it} from 'vitest';
import {targetFromWan,targetInWan} from '../src/lib/numbers';

it('短篇和长篇按实际字数保存，空白不设默认值，不截断小数',()=>{
  for(const value of [0,1,2300,17529,1000155,10000000]) expect(targetFromWan(targetInWan(value))).toBe(value);
  expect(targetFromWan(' ')).toBe(0);
  expect(targetFromWan('.35')).toBe(3500);
  for(const bad of ['0','-1','NaN','1e6','1.12345','1000.0001'])expect(()=>targetFromWan(bad)).toThrow();
});
