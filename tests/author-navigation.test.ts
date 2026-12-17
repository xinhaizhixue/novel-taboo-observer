import {expect,it} from 'vitest';
import {nextChapterName} from '../src/shared/natural-sort';

it.each([
  [['第一章.md'],'第二章'],[['第九章.md'],'第十章'],[['第十九章.txt'],'第二十章'],
  [['第九十九章.md'],'第一百章'],[['第一百章.md'],'第一百零一章'],
  [['上/第009回-风.txt','下/第012回.md'],'第013回'],[['第一部/第1章.md','第三章.txt'],'第四章']
])('保持作者章号风格和最大编号 %j',(paths,name)=>expect(nextChapterName(paths as string[])).toEqual(name));
