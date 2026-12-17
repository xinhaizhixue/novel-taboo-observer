import type { StoryFact } from './types.js';
export interface Awareness {
  knownBy?: string;
  unknownTo?: string;
}

function names(value?: string) {
  if (value === undefined || value === '') return [];
  if (typeof value !== 'string' || value.length > 240 || /[\r\n\0]/u.test(value))
    throw new Error('请用顿号分隔人物，一栏不超过 240 字。');
  const entries = [
    ...new Set(
      value
        .split(/[,，、]/u)
        .map((t) => t.trim().normalize('NFC'))
        .filter(Boolean)
    ),
  ];
  if (entries.length > 12 || entries.some((t) => t.length > 40))
    throw new Error('每栏最多十二个人名，每个名字至多四十字。');
  return entries;
}
export function awareness(input: Awareness) {
  const known = names(input.knownBy),
    unknown = names(input.unknownTo);
  if (known.some((name) => unknown.includes(name)))
    throw new Error('同一时点不能既知情又不知情。时间不同请分开记录。');
  return { knownBy: known.join('、') || undefined, unknownTo: unknown.join('、') || undefined };
}
export function perspective(input: Awareness) {
  return [
    input.knownBy && '此时知情 · ' + input.knownBy,
    input.unknownTo && '此时不知情 · ' + input.unknownTo,
    (input.knownBy || input.unknownTo) && '其他人物是否知情未说明',
  ]
    .filter(Boolean)
    .join('　');
}
export function contextualMemory(row: Awareness & Pick<StoryFact, 'category'>) {
  return row.category === 'emotion' || row.category === 'style-sample' || !!row.knownBy || !!row.unknownTo;
}
