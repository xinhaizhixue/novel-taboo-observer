import { ProjectService } from '../electron/main/project.js';
import { exec } from '../electron/main/utils.js';
import { eventBelongsToWork, workProfile } from '../src/shared/work-scope.js';
import { workspaceArgument } from './workspace-argument.js';
import { cloneVerified, deliveryEvidence, policyAwareGitCoverage, verifiedUiReceipt, type Receipt } from './feature-audit-policy.js';

const root = await workspaceArgument(process.argv[2]);
const service = new ProjectService('feature-coverage-audit');
const state = await service.inspect(root);
const events = (await service.eventStore.all()).filter(event=>eventBelongsToWork(state.manifest,event));
const build=process.env.FEATURE_BUILD_SHA256;
const receipts=new Map<string,Receipt>();
for(const event of events){
  if(event.type!=='acceptance.recorded')continue;
  const item=event.payload as Receipt;
  if(typeof item?.id==='string')receipts.set(item.id,item);
}
const ui=(id:string)=>verifiedUiReceipt(receipts.get(id)??{},state,build);
const count=(name:string)=>events.filter(event=>event.type===name).length;
const commits=Number((await exec('git',['rev-list','--count','HEAD'],root).catch(()=>({stdout:'0'}))).stdout);
const head=commits?(await exec('git',['rev-parse','HEAD'],root)).stdout.trim():undefined;
const local=state.manifest.gitPolicy==='local-only';
const clone=cloneVerified(receipts.get('cross-machine-clone'),head);
const fixture=receipts.get('cross-genre-real-agent');
const portability=fixture?.portability as Receipt|undefined;
const checks=portability?.cloneAssertions as Receipt|undefined;
const clonedFixture=!!fixture&&fixture.status==='passed'&&fixture.sourceClean===true&&portability?.credentialsAbsent===true&&
  typeof fixture.sourceHead==='string' && fixture.sourceHead===portability.cloneHead &&
  ['works','activeWork','txt','chapterHashes','tasks','comments','facts','goals','agentTasks'].every(key=>checks?.[key]===true);
const git = policyAwareGitCoverage({currentProjectLocalOnly:local,currentCommitCount:commits,
  currentChapterCount:state.manuscriptStats.draftedChapterCount,currentFileChanges:count('file.changed'),
  currentUiDiffVerified:ui('author-ui-writing-flow'),fixtureGitCloneVerified:clonedFixture,currentCloneVerified:clone});
const {writers,readings,loops,accepted}=deliveryEvidence(state);
const completed=state.agentTasks.filter(row=>row.state==='completed'&&!!row.endedAt);
const feedback=state.comments.filter(row=>row.messages.some(m=>m.source==='author'));
const verifiedFacts=state.facts.filter(fact=>!fact.needsCheck&&fact.evidence?.length&&['author-confirmed','text-explicit'].includes(fact.status));
const series=receipts.get('series-and-txt');
const restore=receipts.get('save-recovery-conflict');
const route=state.proposals.filter(row=>row.status!=='pending'&&completed.some(run=>run.id===row.sourceTaskId));
const profile=workProfile(state.manifest);
const adapters=new Set(completed.map(row=>row.adapterId));

type Status='verified-real'|'verified-automated'|'partial'|'pending';
type Check={id:string; requirement:string; status:Status; evidence:string};
const results:Check[]=[];
function check(id:string, requirement:string, evidence:string, measured:boolean, verified=false){
  results.push({id,requirement,evidence,status:verified?'verified-real':measured?'verified-automated':'pending'});
}
function desktop(id:string,requirement:string,mode:string){
  const match=ui(mode);
  results.push({id,requirement,status:match?'verified-real':receipts.has(mode)?'partial':'pending',
    evidence:match?'已核对构建、分部、截图摘要与步骤':receipts.has(mode)?'有旧回执或缺少匹配构建':'无对应的可见操作记录'});
}
check('repo-git','本地版本与检查点','本地版本数 '+commits,git.repoGit,git.repoGit&&git.gitReview);
check('structure-navigation','目录和资料导航','正文 '+state.manuscriptStats.chapterCount+' 章',false,ui('author-ui-writing-flow')&&ui('content-lifecycle-v3'));
check('continue-card','从停笔处恢复','有可定位的章节和工作位置',state.files.some(f=>f.category==='manuscript'&&f.path===state.continueCard.lastFile)&&count('project.position')>1);
check('story-memory','故事事实能追溯到当前原文','可追溯 '+verifiedFacts.length+' 条',verifiedFacts.length>0,verifiedFacts.length>0&&ui('platform-deep-ui'));
const research=completed.filter(r=>r.role==='researcher'&&r.changedFiles.length&&r.changedFiles.every(file=>file.startsWith('research/')&&r.writePaths?.includes(file)));
check('researcher','研究资料只交付到作者选择的位置','授权内交付 '+research.length+' 次',research.length>0);
const flow=ui('author-ui-writing-flow');
check('agent-writer','本部最新写作交付与当前正文相同','可匹配 '+writers.length+' 次',writers.length>0,flow&&writers.length>0);
check('agent-observer','同一交付有当前版本的两遍精读','匹配 '+readings.length+' 次',readings.length>0,flow&&readings.length>0);
check('observer-loop','同一意见、作者反馈、修订、逐条复查和验收','反馈 '+feedback.length+' 条，闭合 '+loops.length+' 次，验收 '+accepted.length+' 次',
  loops.length>0&&loops.some(run=>accepted.includes(run)),flow&&loops.some(run=>accepted.includes(run)));
check('author-style','本部作者档案编辑、重新载入','本部有关联档案 '+Boolean(profile),false,!!profile&&ui('author-style-ui'));
check('context-pack','发送材料有来源及版本','有实际写作材料用量与版本摘要',writers.some(row=>row.inputHash&&row.materialSummary?.some(item=>item.hash)));
desktop('deep-author-controls','作者可调材料、比较冲突、检查设定和搜索','platform-deep-ui');
check('git-review','逐项预览与版本策略','已记录变动 '+count('file.changed')+' 次',false,git.gitReview);
check('file-move','移动后可定位文件','移动记录 '+count('file.moved')+' 条',events.some(row=>row.type==='file.moved'&&state.files.some(item=>item.path===(row.payload as Receipt)?.to)));
check('navigator-routes','建议有来源且已取舍','有来源的取舍 '+route.length+' 次',route.length>0);
const stopped=state.agentTasks.filter(run=>run.state==='cancelled'&&run.endedAt);
check('agent-stop-recovery','停止后可检查状态并重试','已停止 '+stopped.length+' 次',stopped.some(run=>completed.some(next=>next.parentRunId===run.id&&next.creativeTaskId===run.creativeTaskId)));
check('second-adapter','多适配器实跑','有终态的适配器 '+adapters.size+' 个',adapters.size>=2);
check('save-recovery-conflict','恢复与冲突保护','需保护正式内容和未存稿',restore?.status==='passed'&&restore.conflictProtected===true&&restore.recoveryMatchesUnsaved===true&&restore.formalFileRestored===true);
check('series-and-txt','多部与 TXT 重开','需重开和分部校验',series?.status==='passed'&&['workCount','activeWork','txtContent','independentGitRoot'].every(key=>(series.assertions as Receipt)?.[key]===true));
check('cross-genre-real-agent','跨题材独立样本','自动化记录不替代安装版写作评估',clonedFixture);
check('cross-machine','独立副本重开，核对章节哈希与工作记录','需独立副本、来源版本及还原断言',git.crossMachine);
for(const [id,title,mode] of [
  ['desktop-macos-ui','桌面窗口和主要页面','desktop-macos-ui'],
  ['author-ui-writing-flow','可见界面编辑、存稿、审阅与操作','author-ui-writing-flow'],
  ['dev-web','网页演示与桌面边界','dev-web-interaction'],
  ['project-lifecycle-v2','新建、切换和回收站','usability-lifecycle-v2'],
  ['content-lifecycle-v3','资料、目录与分部删除和恢复','content-lifecycle-v3'],
  ['human-git-diff-v2','版本差异可读','usability-lifecycle-v2'],
  ['information-architecture-v2','以正文为中心的导航和面板','usability-lifecycle-v2'],
  ['user-guidance-v2','引导与帮助','usability-lifecycle-v2'],
  ['visual-contrast-v2','视觉和对比度','usability-lifecycle-v2']
])desktop(id,title,mode);
const summary=Object.fromEntries((['verified-real','verified-automated','partial','pending'] as const)
  .map(status=>[status,results.filter(row=>row.status===status).length]));
const report={generatedAt:new Date().toISOString(),manuscript:state.manuscriptStats,
  currentProjectPolicy:{git:local?'local-only':'author-checkpoints'},dataWarnings:state.dataWarnings.length,
  note:'自动校验只反映工作记录。真实界面还需对应版本的操作证据。文学质量由作者判断。',
  summary,checks:results};
process.stdout.write(JSON.stringify(report,null,2)+'\n');
if(process.env.FEATURE_ALLOW_INCOMPLETE!=='1'&&(summary.pending||summary.partial||state.dataWarnings.length||!flow)){
  process.stderr.write('证据仍有缺口，详见各项。FEATURE_ALLOW_INCOMPLETE=1 可用于查看阶段报告。\n');
  process.exitCode=2;
}
