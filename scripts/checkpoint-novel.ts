import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';
import { workspaceArgument } from './workspace-argument.js';

const root = await workspaceArgument(process.argv[2]);
const message = process.argv[3]?.trim();
const selection = [...new Set(process.argv.slice(4))];
const project = new ProjectService('novel-checkpoint');
const state = await project.inspect(root);
if (state.manifest.gitPolicy === 'local-only') throw new Error('当前作品设置为仅本地、不提交。');
if (!message || !selection.length) throw new Error('请指定版本说明及要保留的文件，或在叙舟的版本页选择。');
const previews: Record<string,string> = {};
for (const name of selection) {
  if (!state.git.files.some(item=>item.path===name)) throw new Error('所选文件没有可记录的变化。');
  const version = await project.gitService.versions(name);
  if (version.binary || !version.token) throw new Error('无法读取选定版本。');
  previews[name] = version.token;
}
const confirmation=hashText(JSON.stringify([root,message,previews]));
if (process.env.XUZHOU_CONFIRM_CHECKPOINT !== confirmation) {
  process.stdout.write(JSON.stringify({message,selection,confirmation,committed:false})+'\n');
  process.stderr.write('仅预览。请先核对差异，收到作者明确授权后可用 XUZHOU_CONFIRM_CHECKPOINT 指定本次预览编号。\n');
} else {
  const result=await project.gitService.commit(message,selection,true,previews);
  process.stdout.write(JSON.stringify({selection,committed:true,...result})+'\n');
}
