import type { EditorialAdvice } from '../../../src/shared/attempts.js';
import type { AgentTaskRecord } from '../../../src/shared/types.js';

export function initialResponseTimeout(exitCode: number, raw: string[]) {
  return exitCode === 124 ? raw.find((line) =>
    /^Agent 启动超过 \d{1,5} 秒仍没有模型输出，正在停止本次任务。$/.test(line)
  ) : undefined;
}

// Do not echo a raw provider response into a manuscript event. It can
// contain part of the prompt, local paths, or details of an account.
export function adapterFailure(exitCode: number, raw: string[]) {
  if (exitCode === 125 && raw.some((line) => line.startsWith('助手返回的内容过大')))
    return '助手返回的内容过大，未写入正文。请缩小范围再试。';
  if (exitCode === 125 && raw.some((line) => line.startsWith('助手的回复文件无效')))
    return '无法验证助手的回复文件，未采用这次输出。请重新发起。';
  if (exitCode === 124 && raw.some((line) => line.includes('秒没有新进展')))
    return '助手长时间没有新进展，已结束本轮。请检查网络后在原任务重试。';
  if (exitCode === 124) {
    const timeout = initialResponseTimeout(exitCode, raw);
    if (timeout) {
      const seconds = Number(timeout.match(/\d+/)![0]);
      const interval = seconds % 60 ? seconds + ' 秒' : seconds / 60 + ' 分钟';
      return '已等待 ' + interval + '，尚未收到有效回复，本次已停止。可以在原任务里核对材料后重试。';
    }
  }
  // Only the diagnostic edges are useful. Avoid applying unbounded error
  // patterns to a chapter-sized response or concatenating every streamed item.
  const output = [...raw.slice(0, 8), ...raw.slice(Math.max(8, raw.length - 24))]
    .map((line) => (line.length > 4096 ? line.slice(0, 2048) + '\n' + line.slice(-2048) : line))
    .join('\n');
  if (/model requires a newer version of Codex/i.test(output))
    return 'Codex CLI 版本过旧。请更新后重新检测，或在设置里选择其他可用模型。';
  if (
    /model_not_found|model.{1,300}(?:not supported|not available|unsupported|does not exist|not found)|does not have access to model/i.test(
      output
    )
  )
    return '当前账号不能使用所选模型。请到设置里选择可用模型，再回到这项任务。';
  if (/rate_limit|quota|usage limit|insufficient credits/i.test(output))
    return '本次调用受额度或频率限制，请检查用量或稍后重试。';
  if (
    /failed to refresh available models:\s*timeout waiting for child process to exit|Codex 启动时刷新可用模型失败/i.test(
      output
    )
  )
    return 'Codex 暂时无法获取可用模型。请在设置里重新检测。';
  if (/Agent 启动超过 \d+ 秒仍没有模型输出/i.test(output) || exitCode === 124)
    return '助手长时间没有回应，已停止本次任务。请检查网络和登录状态后重试。';
  if (/readonly database|attempt to write a readonly database/i.test(output))
    return '助手无法保存运行记录。请检查本机可用空间和助手目录的写入权限。';
  if (/not logged in|authentication|unauthorized|login required/i.test(output))
    return '助手尚未登录或登录已失效。请先登录对应的客户端，再到设置里重新检测。';
  if (/operation not permitted/i.test(output))
    return '系统不允许启动所选助手。请检查应用权限，然后在设置里重新检测。';
  if (
    /EAI_AGAIN|ETIMEDOUT|ECONNRESET|stream disconnected|connection (?:lost|reset)|network (?:error|unreachable)/i.test(
      output
    )
  )
    return '与模型的连接中断。请检查网络，稍后在原任务重试。';
  return '助手意外退出（' + exitCode + '）。请在设置里重新检测，稍后在原任务重试。';
}

type Outcome = Pick<AgentTaskRecord, 'state' | 'error' | 'changedFiles' | 'deliveryHashes'>;

// A failing provider or a stop signal must never hide a possible write.
// Keep the evidence separate from the claim that a Writer delivered it.
export function classifyOutcome(
  record: Outcome,
  writePaths: string[],
  endHashes: Record<string, string>,
  exitCode: number,
  raw: string[],
  advice?: EditorialAdvice
) {
  const delivered = record.deliveryHashes ?? {};
  const stopped = record.state === 'cancelled' || exitCode === 143;
  const unknown = record.changedFiles.filter(
    (file) =>
      !writePaths.includes(file) || !Object.hasOwn(delivered, file) || endHashes[file] !== delivered[file]
  );
  if (unknown.length || ((stopped || exitCode !== 0) && Object.keys(delivered).length)) {
    record.state = 'awaiting-author';
    record.changedFiles = [...new Set([...record.changedFiles, ...Object.keys(delivered)])];
    const cause = stopped ? '停止时发现文件变化。' : exitCode !== 0 ? '助手退出时发现文件变化。' : '';
    record.error =
      cause +
      (unknown.length
        ? '有改动无法确认来源。请检查当前版本，避免重复写入。'
        : '本轮已经写入文件，请先比较两稿。');
    return;
  }
  if (stopped) {
    record.state = 'cancelled';
    record.error = '作者停止了任务，未改动文件。';
  } else if (exitCode !== 0) {
    record.state = 'failed';
    record.error = adapterFailure(exitCode, raw);
  } else if (advice && writePaths.length && !Object.keys(delivered).length && !record.changedFiles.length) {
    record.state = advice;
  } else if (
    writePaths.some(
      (file) => !delivered[file] || endHashes[file] !== delivered[file] || !record.changedFiles.includes(file)
    )
  ) {
    record.state = 'awaiting-author';
    record.changedFiles = [...new Set([...record.changedFiles, ...Object.keys(delivered)])];
    record.error = '交付后文件又被修改，请检查当前稿与本轮差异。';
  } else record.state = 'completed';
}
