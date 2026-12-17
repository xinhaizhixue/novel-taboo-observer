export { manuscriptCharacters as characters } from '../shared/manuscript.js';

export const providers = { codex: 'Codex', claude: 'Claude Code', traex: 'TraeX' };
export const efforts = { low: '较快', medium: '适中', high: '深入', xhigh: '更深入' };
export function duration(seconds: number) {
  if (seconds < 1) return '不到 1 秒';
  const s = Math.round(seconds);
  return (s >= 60 ? Math.floor(s / 60) + ' 分 ' : '') + (s % 60) + ' 秒';
}

export function relativeTime(value?: string) {
  if (!value) return '刚刚';
  const delta = Date.now() - Date.parse(value);
  if (delta < 60_000) return '刚刚';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return new Date(value).toLocaleDateString('zh-CN');
}

export function fileTitle(filePath: string) {
  return filePath.split('/').at(-1)?.replace(/\.(md|markdown|txt)$/i, '') ?? filePath;
}

const fileRemedies: Record<string, string> = {
  EACCES: '没有访问此处的权限。请检查文件权限，或另选可以读写的位置。',
  EPERM: '系统阻止了这次操作。请检查是否已允许叙舟访问这个文件夹。',
  EROFS: '这个位置只可读取。请另选可以保存文件的位置。',
  ENOSPC: '磁盘空间不足。请先复制未保存的文字，腾出空间后重试。',
  EDQUOT: '这里的存储空间已用完。请另选位置或腾出空间。',
  ENOENT: '文件或文件夹已移动或不存在。请检查位置后重试。',
  EEXIST: '这里已有同名文件或文件夹。请改用其他名称。',
  EBUSY: '文件正在被占用。请关闭正在使用它的程序后再试。',
  EISDIR: '这里是文件夹，请指定一个文件名。',
  ENOTDIR: '这个位置不是文件夹。请选择要存放文件的文件夹。',
  ENAMETOOLONG: '文件名或路径过长，请缩短名称或改选位置。',
  EXDEV: '无法在这两个磁盘间直接移动。请在同一个磁盘上选择位置。',
};

export function errorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const text = raw.trim().replace(/^(?:(?:Error:\s*)?Error invoking remote method ['"][^'"]+['"]:\s*|(?:Error|TypeError|RangeError):\s*)+/i, '').trim();
  const code = text.match(/^(E[A-Z]+)(?:\s|:|$)/)?.[1];
  if (code && fileRemedies[code]) return fileRemedies[code];
  if (!text || text === '[object Object]' || /^No handler registered/.test(text))
    return '操作未完成，请保留未保存的文字后重试。';
  return text;
}

export async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export { chapterLabel } from '../shared/work-scope.js';
