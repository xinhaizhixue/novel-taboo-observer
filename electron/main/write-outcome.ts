/** A publish reached the final path and could not safely be undone.
 * The remaining bytes might belong to an external editor. */
export class RetainedChanges extends Error {
  constructor(readonly paths: string[]) {
    super('有文件在写入后又发生了变化，无法安全还原。已保留现场，请核对 ' + paths.join('、') + '。');
    this.name = 'RetainedChanges';
  }
}
