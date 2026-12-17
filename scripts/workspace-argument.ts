import { access, realpath } from 'node:fs/promises';
import path from 'node:path';

/** A missing argument is never an invitation to use one of the author's manuscripts. */
export async function workspaceArgument(argument?: string, allowNew = false) {
  if (!argument?.trim() || argument.startsWith('-')) throw new Error('请明确提供隔离作品目录，未选择任何默认作品。');
  const direct=path.resolve(argument);
  const alias=path.resolve(import.meta.dirname,'..','workspaces',argument);
  if (allowNew) return direct;
  const canUse=async (root:string)=>access(path.join(root,'.novel','manifest.json')).then(()=>true,()=>false);
  if (await canUse(direct)) return realpath(direct);
  if (path.basename(argument)===argument && !['.','..'].includes(argument) && await canUse(alias)) return realpath(alias);
  throw new Error('没有找到已存在的叙舟作品。未初始化目录。');
}
