import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
const run=promisify(execFile);
const root=process.cwd(),scratch=path.join(root,'.scratch/claude-reference-20261109'),helpDir=path.join(scratch,'cli-help'),out=path.join(root,'docs/claude-native-reference');
await fs.mkdir(helpDir,{recursive:true});await fs.mkdir(out,{recursive:true});
const exe=path.join(process.env.APPDATA,'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe');
const sha=s=>createHash('sha256').update(s).digest('hex');
function sections(text){
 const parts={options:[],commands:[]};let section,item;
 for(const line of text.split(/\r?\n/)){
  if(/^[A-Za-z].*:$/.test(line)){section=line==='Options:'?'options':line==='Commands:'?'commands':undefined;item=undefined;continue;}
  if(!section)continue;
  const row=/^  (\S.*?)\s{2,}(\S.*)$/.exec(line);
  if(row){item={syntax:row[1].trim(),description:row[2].trim()};parts[section].push(item);}
  else if(/^  \S/.test(line)){item={syntax:line.trim(),description:''};parts[section].push(item);}
  else if(item&&line.trim())item.description+=' '+line.trim();
 }
 return parts;
}
let inventory;
if(process.argv.includes('--capture')){
 const prior=process.argv.includes('--supplement')?JSON.parse(await fs.readFile(path.join(scratch,'cli-help-inventory.json'),'utf8')):null;
 const queue=prior?[['daemon'],['remote-control'],['self-hosted-runner']]:[[]],seen=new Set(prior?.commands.map(x=>x.argv.join(' '))??[]),commands=prior?.commands??[],failures=prior?.failures??[];
 while(queue.length){
  const batch=queue.splice(0,3);
  await Promise.all(batch.map(async argv=>{
   const key=argv.join(' ');if(seen.has(key))return;seen.add(key);
   try{
    const r=await run(exe,[...argv,'--help'],{cwd:root,windowsHide:true,timeout:12000,maxBuffer:500000,encoding:'utf8'});
    if(!/^Usage: claude/m.test(r.stdout))throw Error('No CLI usage header');
    const parsed=sections(r.stdout),file=(argv.length?argv.join('__'):'root')+'.txt';await fs.writeFile(path.join(helpDir,file),r.stdout);
    commands.push({id:'claude'+(key?' '+key:''),argv,usage:r.stdout.match(/^Usage: (.*)$/m)?.[1],source:'cli-help/'+file,sha256:sha(r.stdout),...parsed});
    for(const cmd of parsed.commands){const canonical=cmd.syntax.split(/\s/)[0].split('|')[0];if(/^[a-z][a-z0-9-]*$/.test(canonical)&&canonical!=='help'&&argv.length<5)queue.push([...argv,canonical]);}
   }catch(e){failures.push({argv,error:e.code??e.name});}
  }));
 }
 inventory={captured_at:new Date().toISOString(),cli_version:JSON.parse(await fs.readFile(path.join(path.dirname(exe),'../package.json'),'utf8')).version,commands:commands.sort((a,b)=>a.id.localeCompare(b.id)),failures};
 await fs.writeFile(path.join(scratch,'cli-help-inventory.json'),JSON.stringify(inventory,null,2)+'\n');console.log(JSON.stringify({commands:commands.length,failures}));
}else inventory=JSON.parse(await fs.readFile(path.join(scratch,'cli-help-inventory.json'),'utf8'));
if(process.argv.includes('--capture-only'))process.exit(0);
const B=String.fromCharCode(96),pagesDir=path.join(scratch,'pages');
const pageNames=['cli-reference','commands','interactive-mode','keybindings','plugins/cli-reference','self-hosted-environments-reference','remote-control','headless','checkpointing','sessions'];
const pages={};for(const name of pageNames)pages[name]=await fs.readFile(path.join(pagesDir,name.replaceAll('/','__')+'.md'),'utf8');
const official=name=>'https://code.claude.com/docs/en/'+name;
const clean=s=>s.replaceAll('\\|','|').replaceAll(B,'').trim();
function cells(line){let code=false,escape=false,current='',result=[];for(const c of line.trim().slice(1,-1)){if(escape){current+='\\'+c;escape=false;continue;}if(c==='\\'&&!code){escape=true;continue;}if(c===B)code=!code;if(c==='|'&&!code){result.push(current.trim());current='';}else current+=c;}result.push(current.trim());return result;}
function tables(text){let heading='',table='',rows=[];const lines=text.split(/\r?\n/).map(l=>l.replace(/^(?:>\s*)+/,''));for(const [index,line] of lines.entries()){if(/^#{1,6} /.test(line))heading=line.replace(/^#+ /,'');if(!line.startsWith('|'))continue;const c=cells(line);if(c.every(x=>/^:?-+:?$/.test(x)))continue;const next=lines[index+1];if(next?.startsWith('|')&&cells(next).every(x=>/^:?-+:?$/.test(x))){table=c[0];continue;}rows.push({heading,table,cells:c,line:index+1});}return rows;}
const rootOptions=new Map(),rootHelp=inventory.commands.find(c=>c.id==='claude');
const optionKey=syntax=>syntax.match(/--[A-Za-z][A-Za-z0-9-]*/)?.[0];
const addOption=(map,syntax,source,description='',extra={})=>{const key=optionKey(syntax);if(!key)return;const existing=map.get(key)??{id:key,syntax:clean(syntax),aliases:[],sources:[],description,...extra};const bare=clean(syntax).replace(/<[^>]*>|\[[^\]]*\]/g,'');for(const m of bare.matchAll(/(?:^|[\s,])(--[A-Za-z][A-Za-z0-9-]*|-[A-Za-z])(?=[\s,]|$)/g)){const a=m[1];if(a!==key&&!existing.aliases.includes(a))existing.aliases.push(a);}const choices=description.match(/\bchoices:\s*([^)]*)/i);if(choices)existing.choices=[...choices[1].matchAll(/"([^"]+)"/g)].map(x=>x[1]);const def=description.match(/\(default:\s*([^)]*)\)/);if(def)existing.default_value=def[1];if(/only works with --print|print mode only/i.test(description))existing.print_only=true;if(/Removed in v([\d.]+)/i.test(description))existing.removed_in=description.match(/Removed in v([\d.]+)/i)[1];if(/Deprecated/i.test(description))existing.deprecated=true;if(!existing.sources.includes(source))existing.sources.push(source);map.set(key,existing);};
for(const o of rootHelp.options)addOption(rootOptions,o.syntax,'本机根 --help',o.description);
for(const row of tables(pages['cli-reference']))if(clean(row.cells[0]).startsWith('--'))addOption(rootOptions,clean(row.cells[0]),official('cli-reference')+'#cli-flags',row.cells[1]);
for(const [flag,sdk] of [['--resume-session-at','resumeSessionAt'],['--resume-drops-turn','resumeDropsTurn']])addOption(rootOptions,flag+' <uuid>',official('agent-sdk/typescript')+'#options','',{sdk});
if(rootOptions.has('--remote')){rootOptions.get('--cloud').aliases.push('--remote');rootOptions.get('--cloud').deprecated_aliases=['--remote'];rootOptions.delete('--remote');}
const flagNotes={
 'add-dir':'增加文件访问目录','agent':'选择本轮 Agent','agents':'定义自定义 Agent 集合','allow-dangerously-skip-permissions':'允许后续选择 bypass，不立即启用','allowedTools':'配置工具允许规则','append-system-prompt':'追加系统指令','autocompact':'设置自动压缩窗口','ax-screen-reader':'启用读屏输出','bg':'后台启动会话','bare':'最小加载模式','betas':'选择 API beta 功能','brief':'启用简短通信方式','chrome':'启用 Chrome 集成','cloud':'创建或连接云会话','continue':'恢复当前目录最近会话','dangerously-skip-permissions':'直接启用权限绕过','debug':'调试类别过滤','debug-file':'指定调试日志','desktop':'转到桌面应用','disable-slash-commands':'禁用技能和会话命令','disallowedTools':'配置工具禁止规则','effort':'选择思考强度','environment':'选择自托管云环境','exclude-dynamic-system-prompt-sections':'动态环境移入用户上下文','fallback-model':'配置模型回退顺序','file':'下载启动资源','fork-session':'恢复时生成独立会话 ID','forward-subagent-text':'输出子 Agent 文本及思考','from-pr':'按 PR 恢复会话','help':'查看帮助','ide':'自动连接唯一 IDE','include-hook-events':'输出 Hook 生命周期','include-partial-messages':'输出流式增量','input-format':'设置输入编码格式','json-schema':'约束结构化输出','max-budget-usd':'限制请求预算','mcp-config':'指定 MCP 配置','model':'选择模型或别名','name':'设置会话显示名','no-chrome':'禁用 Chrome 集成','no-session-persistence':'不持久化本次会话','output-format':'设置结果输出格式','permission-mode':'设置权限模式','permission-prompts':'指定权限审批接收方','plugin-dir':'加载本地插件','plugin-url':'加载 URL 插件包','print':'无交互运行并输出','prompt-suggestions':'控制建议输入事件','remote-control':'启动远程控制','remote-control-session-name-prefix':'远控会话名称前缀','replay-user-messages':'回显已接收的流式用户消息','restricted':'限制原生工具及配置加载','resume':'按指定 ID 或名称恢复','safe-mode':'故障排查时禁用自定义扩展','session-id':'指定目标会话 UUID','setting-sources':'选择配置来源','settings':'叠加配置文件或 JSON','strict-mcp-config':'仅使用明确提供的 MCP','system-prompt':'替换系统指令','system-prompt-snapshot':'控制系统指令快照','teleport':'拉取远端会话','tmux':'工作树使用 tmux','tools':'设置原生工具集合','verbose':'增加输出细节','version':'打印版本','worktree':'创建隔离 git 工作树',
 'advisor':'选择顾问模型','append-subagent-system-prompt':'向子 Agent 追加系统指令','append-subagent-system-prompt-file':'从文件追加子 Agent 系统指令','append-system-prompt-file':'从文件追加系统指令','channels':'选择事件输入通道','dangerously-load-development-channels':'允许开发通道','enable-auto-mode':'允许使用自动审批模式','exec':'执行原生命令入口','init':'触发初始化 Hook','init-only':'初始化后退出','maintenance':'触发维护 Hook','max-turns':'限制交互轮数','permission-prompt-tool':'指定权限审批工具','ref':'选择云会话代码分支','remote':'远程会话入口','system-prompt-file':'从文件替换系统指令','teammate-mode':'设置团队成员运行方式','resume-session-at':'恢复到最后保留记录 UUID（包含）','resume-drops-turn':'声明拟丢弃轮次并执行截断校验',
 'all':'作用于全部条目','available':'包含可用但未安装条目','cwd':'按工作目录筛选','json':'输出机器可读 JSON','text':'输出文本','email':'指定登录邮箱','sso':'使用 SSO 登录','console':'使用 Console 身份','claudeai':'使用 Claude 订阅登录','label':'按标签筛选','yes':'跳过该命令的确认','config':'指定配置文件或设置值','dry-run':'预览而不应用','force':'强制执行允许的覆盖','scope':'指定配置作用域','transport':'选择 MCP 传输','env':'设置子进程环境项','header':'配置 HTTP 头','client-id':'设置 OAuth client ID','client-secret':'设置 OAuth client secret','callback-port':'指定 OAuth 回调端口','no-browser':'不自动打开浏览器','marketplace':'指定插件市场','strict':'严格检查','description':'设置说明','author':'设置作者','author-email':'设置作者邮箱','with':'选择模板组件','keep-data':'保留持久数据','prune':'清理无引用依赖','sparse':'选择稀疏检出路径','accept-command':'按命令摘要确认安装','data-size':'统计数据大小','values-stdin':'从标准输入读取配置值','eval-dir':'选择评测目录','case':'选择评测用例','runs':'每用例运行次数','concurrency':'并行数量','timeout':'配置超时','judge-model':'选择评审模型','max-cost-usd':'评测费用上限','ablation':'对照/消融模式','threshold':'通过阈值','output-dir':'输出目录','mocks':'指定模拟依赖','allow-real-servers':'允许评测访问真实 MCP','allow-tools':'允许评测工具','disallow-tools':'禁止评测工具','trust-plugin':'声明信任插件','trust-workspace':'声明信任工作区','publish-report':'发布评测报告','keep-temp':'保留临时目录','report':'报告输出形式','scaffold':'创建模板文件','no-scaffold':'不创建模板','tag':'插件发布标签','message':'标签说明','push':'推送发布结果','registry':'插件注册目标','no-publish':'不发布','post':'发布审查结果','no-post':'不发布审查结果','profile':'选择配置 Profile','interactive':'逐项交互确认','json-path':'守护进程配置路径','log-file':'日志路径',
 'api-url':'服务 API 地址','base-dir':'工作目录根','capacity':'并发会话容量','client-label':'注册观察标签','configure-git':'配置 git 身份与提交规则','confine-repo-settings':'约束仓库设置作用域','debug-token-dir':'调试令牌输出目录','defer-shutdown-max-min':'延迟排空的最长时间','drain-grace-sec':'空闲后的继续等待期','drain-marker-file':'标注宿主计划排空','drain-wait-sec':'退出前等待在途任务','environment-secret-file':'环境密钥文件','exec-path':'会话 CLI 可执行文件','hooks-dir':'生命周期脚本目录','lock-to-account':'锁定运行账号','metrics-port':'监控监听端口','poll-timeout-sec':'轮询超时','post-session-hook-timeout-sec':'结束 Hook 超时','proxy-authorization-command':'动态代理认证命令','proxy-authorization-file':'代理认证文件','agent-proxy-url':'会话代理地址','release-idle-session-min':'用户空闲后释放会话','hold-idle-file':'保持空闲会话的标记文件','max-hold-min':'最长空闲保持时间','startup-timeout-min':'会话启动超时','kill-session-after-min':'会话生命周期上限','session-stop-grace-sec':'CLI 优雅停止等待','checkout-hook-timeout-min':'检出 Hook 超时','retire-at':'计划退役时间','max-idle-min':'Runner 空闲退出时间','hook-timeout':'派生 Hook 超时','spawn-runner':'派生 Runner 的命令','scm-connector-host':'SCM 连接目标','scm-connector-ca-file':'SCM 证书文件','scm-connector-authorization-command':'SCM 认证命令','scm-connector-insecure':'SCM 证书校验设置','keep-workers':'关闭 supervisor 时保留 workers','any':'允许停止按需 supervisor'
};
Object.assign(flagNotes,{'git-ssh-rewrite':'改写 git SSH 地址','git-host-rewrite':'改写 git 主机地址','use-anthropic-git-proxy':'使用 Anthropic git 代理','push-outcome-on-release':'释放前推送会话结果','remove-session-state':'清理已结束会话状态','diff-finds-nested-repository':'差异检测嵌套仓库','server-auto-mode-lists':'使用服务端自动审批列表','host-config-snapshot':'宿主配置快照','health-port':'健康检查端口','log-level':'日志等级','exit-if-unused-min':'未分配任务时退出','hook-concurrency':'派生 Hook 并发数','expected-spawn-seconds':'预计派生耗时','min-idle':'保持最少空闲 Runner','shutdown-drain-sec':'关闭时排空等待','debug-dir':'诊断输出目录','scm-connector-id':'SCM 连接标识','scm-connector-provider':'SCM 服务提供方','scm-connector-host-rewrite':'SCM 主机改写'});
Object.assign(flagNotes,{'spawn':'远控创建会话的方式','sandbox':'远控入口已于 2.1.300 移除；传入会报错'});
Object.assign(flagNotes,{'enable-auto-mode':'已于 2.1.111 移除，改用 --permission-mode auto','exec':'以 PTY 后台任务运行 Shell 命令；与 --bg 联用','init':'会话前运行 Setup:init（print 模式）','init-only':'运行 Setup/SessionStart 后退出','maintenance':'会话前运行 Setup:maintenance（print 模式）'});
const note=flag=>flagNotes[flag.replace(/^--/,'')]??'用途与取值见对应来源';
const commands=new Map(inventory.commands.map(c=>[c.id,{id:c.id,usage:c.usage,aliases:[],sources:['本机 '+c.id+' --help'],options:c.options.map(o=>({...o})),help:true}]));
for(const c of inventory.commands)for(const sub of c.commands){const aliases=sub.syntax.split(/\s/)[0].split('|'),name=c.id+' '+aliases[0];if(commands.has(name))commands.get(name).aliases.push(...aliases.slice(1).map(x=>c.id+' '+x));}
for(const row of tables(pages['cli-reference'])){const syntax=clean(row.cells[0]);if(!syntax.startsWith('claude '))continue;const words=syntax.split(/\s+/).slice(1),parts=[];for(const w of words){if(!/^[a-z][a-z-]*$/.test(w))break;parts.push(w);}if(!parts.length)continue;const id='claude '+parts.join(' '),c=commands.get(id)??{id,usage:syntax,aliases:[],sources:[],options:[],help:false};c.sources.push(official('cli-reference')+'#cli-commands');commands.set(id,c);}
if(commands.has('claude daemon'))for(const name of ['run','status','logs','uninstall','stop']){const id='claude daemon '+name,c=commands.get(id)??{id,usage:id,aliases:[],sources:[],options:[],help:false};c.sources.push('本机 claude daemon --help');if(name==='stop')c.options.push({syntax:'--any',description:''},{syntax:'--keep-workers',description:''});commands.set(id,c);}
const runner=commands.get('claude self-hosted-runner');
if(runner){let item;const txt=await fs.readFile(path.join(helpDir,'self-hosted-runner.txt'),'utf8');for(const line of txt.split(/\r?\n/)){if(/^  --/.test(line)){const a=/^  (\S.*?)\s{2,}(\S.*)$/.exec(line);item={syntax:a?a[1]:line.trim(),description:a?a[2]:''};runner.options.push(item);}else if(item&&/^\s{10}/.test(line))item.description+=' '+line.trim();else if(!line.trim())item=undefined;}}
for(const row of tables(pages['self-hosted-environments-reference']))if(optionKey(row.cells[0])){const id=/orchestrator|SCM connector/i.test(row.heading)?'claude self-hosted-runner orchestrator':'claude self-hosted-runner';const c=commands.get(id)??{id,usage:id,aliases:[],sources:[],options:[],help:false};c.sources.push(official('self-hosted-environments-reference'));c.options.push({syntax:clean(row.cells[0]),description:row.cells.at(-1),source:official('self-hosted-environments-reference')});commands.set(id,c);}
for(const row of tables(pages['plugins/cli-reference']))if(optionKey(row.cells[0])&&/^plugin /i.test(row.heading)){const id='claude '+row.heading.split('[')[0].trim(),c=commands.get(id)??{id,usage:id,aliases:[],sources:[],options:[],help:false};c.sources.push(official('plugins/cli-reference'));c.options.push({syntax:clean(row.cells[0]),description:row.cells[1],source:official('plugins/cli-reference')});commands.set(id,c);}
for(const row of tables(pages['remote-control']))if(optionKey(row.cells[0])&&/flag|option/i.test(row.table)){const c=commands.get('claude remote-control');if(c)c.options.push({syntax:clean(row.cells[0]),description:row.cells[1],source:official('remote-control')});}
const commandNotes={
 'claude':'启动会话','agents':'列出或管理后台会话','attach':'连接后台会话终端','auth':'身份认证命令组','auth login':'登录','auth logout':'退出登录','auth status':'读取登录状态','auto-mode':'自动审批配置命令组','auto-mode config':'读取生效配置','auto-mode defaults':'读取默认规则','auto-mode critique':'检查自动审批配置','auto-mode reset':'恢复默认配置','doctor':'读取安装与配置诊断','gateway':'启动企业认证/遥测网关','import':'导入其他 Agent 配置','install':'安装指定版本','logs':'读取后台输出','mcp':'MCP 命令组','mcp add':'登记 MCP 服务','mcp add-from-claude-desktop':'从桌面配置导入 MCP','mcp add-json':'按 JSON 登记 MCP','mcp get':'读取服务配置','mcp list':'列出 MCP 服务','mcp login':'执行 MCP OAuth 登录','mcp logout':'清除 MCP OAuth 登录','mcp remove':'移除 MCP 服务','mcp reset-project-choices':'清除项目 MCP 选择','mcp serve':'以 MCP 服务方式暴露 Claude','plugin':'插件命令组','plugin configure':'配置插件选项','plugin details':'查询插件详情','plugin disable':'禁用插件','plugin enable':'启用插件','plugin eval':'运行插件评测','plugin eval init':'初始化评测目录','plugin init':'创建插件项目','plugin install':'安装插件','plugin list':'列出插件','plugin marketplace':'市场命令组','plugin marketplace add':'登记市场','plugin marketplace list':'列出市场','plugin marketplace remove':'移除市场','plugin marketplace update':'更新市场索引','plugin prune':'移除无引用依赖','plugin tag':'创建发布标签','plugin test':'运行插件测试','plugin uninstall':'卸载插件','plugin update':'更新插件','plugin validate':'验证插件配置','purge':'删除本机项目会话数据','respawn':'重启后台会话','rm':'删除已停止后台会话','setup-token':'创建长期登录凭证','stop':'停止后台会话','ultrareview':'运行云端代码审查','update':'更新 CLI','daemon':'后台 supervisor 管理','daemon run':'前台运行 supervisor','daemon status':'读取 supervisor 状态','daemon logs':'订阅 supervisor 日志','daemon uninstall':'卸载后台服务','daemon stop':'停止 supervisor','remote-control':'启动远程控制服务','self-hosted-runner':'承接自托管云会话','self-hosted-runner orchestrator':'按队列派生 Runner'
};
const slashNotes={
 'add-dir':'增加文件访问目录','advisor':'设置顾问模型','agents':'管理子 Agent 入口','artifact-capabilities':'加载制品能力资料','artifact-diagramming':'加载图解指导','artifacts':'查找和附加制品','auto-mode-setup':'生成自动审批配置','autocompact':'设置自动压缩窗口','autofix-pr':'启动 PR 自动修复','background':'当前会话转后台','batch':'批量并行代码修改','branch':'切换到独立会话副本','btw':'会话外旁支提问','bug':'提交问题报告','cd':'切换工作目录','chrome':'配置浏览器集成','claude-api':'加载 API 开发资料','claude-in-chrome':'执行浏览器任务','clear':'清空当前上下文','code-review':'执行代码审查','color':'会话提示条颜色','compact':'压缩会话上下文','config':'查看或修改设置','context':'查看上下文占用','copy':'复制回答','cost':'用量命令旧名','dataviz':'创建数据可视化','debug':'诊断当前故障','deep-research':'开展深度研究','design':'执行设计任务','design consent':'管理设计资料同意','design-login':'登录设计服务','design-sync':'同步设计状态','desktop':'转入桌面端','diff':'查看文件差异','doctor':'配置检查和修复','effort':'选择思考强度','exit':'退出会话','export':'导出对话','fast':'切换快速模式','feedback':'反馈入口','fewer-permission-prompts':'减少重复权限提示','focus':'切换专注界面','fork':'复制到后台会话','goal':'设置持续目标','heapdump':'输出内存诊断','help':'显示帮助','hooks':'检查 Hook','ide':'连接 IDE','import':'导入其他工具配置','init':'初始化项目说明','insights':'分析使用习惯','install-github-app':'安装 GitHub 集成','install-slack-app':'安装 Slack 集成','keybindings':'编辑键位','list-agents':'列出会话 Agent','login':'登录','logout':'退出登录','loop':'会话内周期任务','mcp':'管理 MCP 连接','memory':'管理记忆','mobile':'移动端入口','model':'切换模型','output-style':'设置输出风格','passes':'分享通行资格','permissions':'管理权限规则','plan':'进入计划模式','plugin':'插件管理入口','plugin-authoring':'插件创作指导','powerup':'扩展使用能力','pr-comments':'获取 PR 评论','privacy-settings':'隐私选项','radio':'语音播报控制','rate-limit-options':'限额等待策略','recap':'回顾当前会话','release-notes':'查看更新说明','reload-plugins':'重载插件','reload-skills':'重载技能','remote-control':'远程控制入口','remote-env':'云端环境选择','rename':'重命名会话','restart':'重启并保留会话','resume':'恢复历史会话','review':'代码审查别名','rewind':'回退对话或文件','run':'运行项目任务','run-skill-generator':'生成运行技能','sandbox':'沙箱设置','schedule':'定时任务入口','scroll-speed':'滚动速度','security-review':'安全审查','setup-bedrock':'配置 Bedrock','setup-vertex':'配置 Vertex','simplify':'简化当前代码','skill-doctor':'诊断技能','skills':'列出技能','slides':'制作演示文稿','stats':'用量命令别名','status':'当前运行状态','statusline':'配置状态栏','stickers':'贴纸入口','stop':'停止持续目标等工作','subtask':'派生会话内子任务','tasks':'管理后台任务','team-onboarding':'生成团队上手说明','teleport':'拉取云会话','terminal-setup':'配置终端键位','theme':'选择主题','tui':'切换终端渲染器','ultraplan':'已移除的云计划入口','ultrareview':'云审查入口','update-config':'按描述修改配置','upgrade':'套餐升级入口','usage':'用量和额度','usage-credits':'额外额度入口','verify':'运行并验证应用','vim':'切换 Vim 输入','voice':'语音输入模式','web-setup':'配置网页运行环境','workflow-authoring':'工作流编写指导','workflows':'工作流管理'
};
const slashes=new Map();
for(const r of tables(pages.commands)){const syntax=clean(r.cells[0]);if(!syntax.startsWith('/'))continue;const id=syntax.startsWith('/design consent')?'/design consent':syntax.split(/\s/)[0],desc=r.cells[1];const item=slashes.get(id)??{id,syntax,aliases:[],sources:[],kind:/\*\*.*Skill/.test(desc)?'内置技能':/Removed\./.test(desc)?'已移除':'会话命令',note:slashNotes[id.slice(1)]??'用途见来源'};const aliasPart=desc.match(/(?:Alias(?:es)?|Also available as|Previously):?\s*([^.]*)/);if(aliasPart)for(const m of aliasPart[1].matchAll(new RegExp(B+'(/[^'+B+']+)'+B,'g')))item.aliases.push(m[1]);item.sources.push(official('commands')+'#all-commands');slashes.set(id,item);}
for(const [alias,target] of [['/cost','/usage'],['/stats','/usage'],['/review','/code-review'],['/ultrareview','/code-review']])if(slashes.has(alias)&&slashes.has(target)){slashes.get(target).aliases.push(alias);slashes.delete(alias);}
for(const item of slashes.values())item.aliases=[...new Set(item.aliases)].filter(x=>x!==item.id);
slashes.get('/code-review').alias_arguments={'/ultrareview':'ultra'};
const actions=new Map(),contexts=new Map();
for(const r of tables(pages.keybindings)){const name=clean(r.cells[0]);if(/^[a-zA-Z]+:[A-Za-z<>]+$/.test(name)){const a=actions.get(name)??{id:name,contexts:[],defaults:[],sources:[]};a.contexts.push(r.heading);if(r.cells[1])a.defaults.push(clean(r.cells[1]));a.sources.push(official('keybindings'));actions.set(name,a);}else if(r.heading==='Contexts')contexts.set(name,{id:name,source:official('keybindings')+'#contexts'});}
for(const name of ['messageSelector:up','messageSelector:down','messageSelector:top','messageSelector:bottom','messageSelector:select'])actions.set(name,{id:name,contexts:['旧 MessageSelector 兼容名（2.1.283 前）'],defaults:[],sources:[official('keybindings')+'#message-selector-actions']});
const keyNotes={'Ctrl+C':'中断或清空输入','Ctrl+X Ctrl+K':'停止本会话后台子任务；需再次确认','Ctrl+D':'退出会话','Ctrl+G or Ctrl+X Ctrl+E':'在外部编辑器编辑草稿','Ctrl+L':'重绘终端','Ctrl+O':'切换完整对话查看器','Ctrl+R':'搜索历史输入','Ctrl+B':'任务转入后台','Ctrl+T':'切换任务清单','Ctrl+S':'暂存/恢复草稿','Ctrl+Z':'挂起进程','Left/Right arrows':'切换对话框标签','Tab':'接受补全或填写审批意见','Up/Down arrows or Ctrl+P/Ctrl+N':'移动光标或浏览历史','Esc':'中断任务或关闭对话框','Esc + Esc':'清空草稿；空输入时打开回退','Ctrl+Enter or Ctrl+X Ctrl+S':'立即发送队列消息','Ctrl+A':'移动到行首','Ctrl+E':'移动到行尾','Ctrl+K':'删除至行尾','Ctrl+U':'删除至行首','Ctrl+W':'删除前一个空白分隔词','Ctrl+Y':'粘贴已删除文本','Alt+Y (after Ctrl+Y)':'轮换粘贴历史','Alt+B':'向前移动一词','Alt+F':'向后移动一词','Alt+D':'删除至词尾','Ctrl+_ or Ctrl+Shift+-':'撤销输入修改','/ at start':'打开命令/技能输入','! at start':'Shell 输入模式','@':'引用路径',':':'表情短码','? on empty input':'快捷键帮助','?':'快捷键帮助','{ / }':'跳转相邻用户输入','[':'输出对话到终端滚动缓冲','q, Ctrl+C, Esc':'离开完整对话查看器','Hold or tap Space':'语音输入','Esc or Ctrl+[':'进入 Vim NORMAL 模式','i':'光标前插入','I':'行首插入','a':'光标后插入','A':'行尾插入','o':'下方新行','O':'上方新行','v':'字符选择模式','V':'整行选择模式','h/j/k/l':'左/下/上/右移动','Space':'右移','w':'下一词','e':'词尾','b':'前一词','0':'行首','$':'行尾','^':'首个非空白字符','gg':'输入开头','G':'最后一行开头','f{char}':'跳到本行后续字符','F{char}':'跳到本行前方字符','t{char}':'跳到后续字符前','T{char}':'跳到前方字符后',';':'重复字符定位',',':'反向重复字符定位','%':'跳到配对括号','/':'反向历史搜索','x':'删除字符','r{char}':'替换字符','dd':'删除整行','D':'删除至行尾','dw/de/db':'按词删除','df{char}/dt{char}':'删除到指定字符','dj/dk':'删除当前与相邻行','dgg/dG':'删除至开头/末尾','d0/c0/y0':'删除/修改/复制至行首','d%/c%/y%':'删除/修改/复制至配对括号','cc':'修改整行','C':'修改至行尾','cw/ce/cb':'按词修改','s':'删除当前字符后插入','S':'清空当前行后插入','yy/Y':'复制整行','yw/ye/yb':'按词复制','p':'光标后粘贴','P':'光标前粘贴','>>':'增加缩进','<<':'减少缩进','J':'合并行','u':'撤销','.':'重复上次修改','iw/aw':'词内部/含边界','iW/aW':'空白分隔词内部/含边界','i"/a"':'双引号内部/含边界',"i'/a'":'单引号内部/含边界','i(/a(':'圆括号内部/含边界','i[/a[':'方括号内部/含边界','i{/a{':'花括号内部/含边界','d/x':'删除所选','y':'复制所选','c/s':'修改所选','~/u/U':'切换/转小写/转大写','>/<':'调整所选行缩进','iw/aw/i"/…':'选择文本对象','v/V':'切换选区方式或退出'};
function keyPurpose(key,context){
 if(context==='Multiline input')return '插入多行文本：'+({'Quick escape':'反斜线后回车','Option key':'Option+Enter','Shift+Enter':'Shift+Enter','Control sequence':'Ctrl+J','Paste mode':'直接粘贴'}[key]??key);
 if(context==='Theme and display'&&key==='Ctrl+T')return '切换代码高亮';
 if(context==='Transcript viewer'&&key==='Ctrl+E')return '展开全部内容（传统渲染器）';
 if(context==='Transcript viewer'&&key==='v')return '将对话临时文件交外部编辑器打开';
 if(context==='Visual mode'&&key==='o')return '交换选区光标与锚点';
 if(context==='Visual mode'&&key==='p')return '寄存器内容替换选区';
 if(context==='Visual mode'&&key==='r{char}')return '替换所选每个字符';
 if(/^Ctrl\+V/.test(key))return '粘贴剪贴板图片';
 if(/^Shift\+Tab/.test(key))return '循环权限模式';
 if(/^Option\+P/.test(key))return '选择模型';
 if(/^Option\+T/.test(key))return '切换扩展思考';
 if(/^Option\+O/.test(key))return '切换快速模式';
 return keyNotes[key]??'按键用途见官方对应上下文';
}
const keybindings=tables(pages['interactive-mode']).filter(r=>/controls|editing|display|input|commands|viewer|switching|navigation|normal mode|visual mode/i.test(r.heading)).map(r=>({id:r.heading+'::'+clean(r.cells[0]),keys:clean(r.cells[0]),context:r.heading,action:keyPurpose(clean(r.cells[0]),r.heading),source:official('interactive-mode')}));
const uniqueKeys=[...new Map(keybindings.map(r=>[r.id,r])).values()];
const esc=s=>String(s??'').replaceAll('|','\\|').replaceAll('\n',' '),code=s=>B+esc(s)+B,link=s=>s.startsWith('https:')?'[官方]('+s+')':esc(s);
const commandItems=[...commands.values()].sort((a,b)=>a.id.localeCompare(b.id)).map(c=>{const opts=new Map();for(const o of c.options)addOption(opts,o.syntax,o.source??c.sources[0],o.description);return{...c,sources:[...new Set(c.sources)],options:c.id==='claude'?[]:[...opts.values()].map(o=>({id:o.id,syntax:o.syntax,aliases:o.aliases,sources:o.sources,note:note(o.id)})),note:commandNotes[c.id.replace(/^claude ?/,'')]??commandNotes[c.id]??'命令用途见来源'};});
const secretOption=commandItems.find(c=>c.id==='claude self-hosted-runner')?.options.find(o=>o.id==='--environment-secret-file');
if(secretOption)secretOption.aliases.push('--pool-secret-file');
const rootItems=[...rootOptions.values()].map(({description,...o})=>({...o,note:note(o.id)})).sort((a,b)=>a.id.localeCompare(b.id));
const documents=pageNames.map(n=>({url:official(n),snapshot:path.relative(root,path.join(pagesDir,n.replaceAll('/','__')+'.md')).replaceAll('\\','/'),sha256:sha(pages[n])}));
const counts={help_commands:inventory.commands.length,canonical_commands:commandItems.length,root_flags:rootItems.length,scoped_subcommand_flags:commandItems.filter(c=>c.id!=='claude').reduce((n,c)=>n+c.options.length,0),slash_commands:slashes.size,slash_aliases:[...slashes.values()].reduce((n,c)=>n+c.aliases.length,0),keybinding_actions:actions.size,keybinding_contexts:contexts.size,interactive_key_rows:uniqueKeys.length};
const allIds=[...rootItems.map(o=>'flag:'+o.id),...commandItems.map(c=>'command:'+c.id),...[...slashes.keys()].map(s=>'slash:'+s),...[...actions.keys()].map(s=>'action:'+s),...uniqueKeys.map(k=>'key:'+k.id)];
if(allIds.length!==new Set(allIds).size)throw Error('Duplicate canonical IDs');
const officialFlags=[...new Set(tables(pages['cli-reference']).filter(r=>clean(r.cells[0]).startsWith('--')).map(r=>optionKey(r.cells[0])))];
const coveredFlags=new Set([...rootOptions.keys(),...rootItems.flatMap(o=>o.aliases)]);
const officialSlash=tables(pages.commands).map(r=>clean(r.cells[0])).filter(x=>x.startsWith('/')).map(x=>x.startsWith('/design consent')?'/design consent':x.split(/\s/)[0]);
const coveredSlash=new Set([...slashes.keys(),...[...slashes.values()].flatMap(x=>x.aliases)]);
const coverage={duplicate_ids:0,unmapped_root_purposes:rootItems.filter(x=>x.note==='用途与取值见对应来源').map(x=>x.id),official_root_flags:officialFlags,missing_official_root_flags:officialFlags.filter(f=>!coveredFlags.has(f)),official_slash_rows:officialSlash.length,missing_official_slash:officialSlash.filter(x=>!coveredSlash.has(x)),invalid_aliases:[...rootItems,...commandItems.flatMap(c=>c.options)].flatMap(o=>o.aliases.filter(a=>!/^--[A-Za-z][A-Za-z0-9-]*$|^-[A-Za-z]$/.test(a)))};
if(coverage.missing_official_root_flags.length||coverage.missing_official_slash.length||coverage.invalid_aliases.length)throw Error('CLI coverage mismatch');
const result={schema_version:1,captured_at:inventory.captured_at,cli_version:inventory.cli_version,sdk_version:'0.3.312',scope:'documented CLI and installed help; not undisclosed internal protocol',counts,documents,help_failures:inventory.failures,root_flags:rootItems,commands:commandItems,slash_commands:[...slashes.values()],keybinding_actions:[...actions.values()].map(a=>({...a,contexts:[...new Set(a.contexts)],defaults:[...new Set(a.defaults)],sources:[...new Set(a.sources)]})),keybinding_contexts:[...contexts.values()],interactive_keys:uniqueKeys,coverage};
await fs.writeFile(path.join(out,'cli-inventory.json'),JSON.stringify(result,null,2)+'\n');
const lines=['# Claude CLI 命令与交互接口档案','', '核验日期：2026-11-09（Asia/Shanghai）。本机 CLI：**'+inventory.cli_version+'**；SDK 声明：**0.3.312**。','',
'本文件按“命令路径＋选项名”去重；同名选项在不同子命令中具有独立作用域。别名指向规范定义。范围是官方当前公开文档与本机帮助所声明的接口，不涵盖未公开或未来接口。机器清单见 [cli-inventory.json](cli-inventory.json)。','',
'## 如何选入口','',
'- Shell 启动与运维用 '+code('claude ...')+'；会话中的 '+code('/...')+' 不是同一种协议。',
'- 无界面调用使用 '+code('-p')+' 和流式输入输出；审批和生命周期优先使用 [SDK 公开接口](SDK.md)，不要把界面按键当作稳定远程 API。',
'- 参数在文档存在、根帮助没列出，不能推导为不支持；须按运行环境和版本验证。',
'- 本次只执行帮助查询，没有登录、改配置、删除、发布、云任务或模型操作。','',
'## 覆盖统计','',...Object.entries(counts).map(([k,v])=>'- '+k+': '+v),'',
'## 根启动参数','',
'参数值、可用模式和默认值以对应版本来源为准；本机根帮助表示该版本明确显示，不等于所有模式都可用。','',
'| 规范参数 / 语法 | 别名 | 用途 | 来源 |','| --- | --- | --- | --- |',
...rootItems.map(o=>'| '+code(o.syntax)+' | '+(o.aliases.map(a=>code(a)+(o.deprecated_aliases?.includes(a)?'（弃用）':'')).join('、')||'—')+' | '+o.note+(o.sdk?'；SDK '+code(o.sdk):'')+(o.choices?.length?'；值：'+o.choices.map(code).join('/'):'')+(o.default_value?'；默认：'+code(o.default_value):'')+(o.print_only?'；仅 print':'')+' | '+o.sources.map(link).join('；')+' |'),'',
'### 联合约束','',
'- '+code('--fork-session')+' 是启动选项；SDK '+code('forkSession()')+' 是独立历史复制函数，两者不是同一性能路径。',
'- '+code('--resume-session-at')+' 包含目标 UUID；编辑重发需要旧输入之前的最后保留记录。',
'- '+code('--resume-drops-turn')+' 校验截断范围；确定性拒绝不能通过删除保护或重发绕过。',
'- 以上两项属于 SDK / print 启动；交互式恢复不保证执行同样截断逻辑。',
'- 输入回显、模型结果与进程退出是不同证据；流式确认需要输入和输出双方 '+code('stream-json')+'。',
'- 权限模式、审批接收方、allow/deny 规则、工具集合分别起作用；隔离配置也不取消管理员策略。',
'- 本机权限帮助出现 '+code('manual')+'，固定 SDK 可能保留 '+code('default')+' 等枚举，应按运行版本核验。',
'- 系统提示快照会影响恢复后的参数生效；新建、恢复和压缩应分开验证。','',
'## Shell 命令与专属选项','',
'带登录、创建、安装、更新、删除、停止、发布或执行任务的入口会改变状态。下表只描述接口；本次未执行这些动作。',''];
for(const c of commandItems){lines.push('### '+code(c.id),'','用途：'+c.note+'。语法：'+code(c.usage??c.id)+'。','','来源：'+c.sources.map(link).join('；')+'。'+(c.aliases.length?'别名：'+c.aliases.map(code).join('、')+'。':''),'');if(c.id==='claude'){lines.push('根选项统一见上表。','');continue;}if(c.options.length)lines.push('| 选项语法 | 别名 | 用途 | 来源 |','| --- | --- | --- | --- |',...c.options.map(o=>'| '+code(o.syntax)+' | '+(o.aliases.map(code).join('、')||'—')+' | '+o.note+' | '+o.sources.map(link).join('；')+' |'),'');else lines.push('已核对来源未提供独立选项表；不据此推定根参数可任意继承。','');}
lines.push('## 会话命令与内置技能','',
'来自官方完整目录。内置技能会执行 Agent 任务，不是确定性管理 RPC；账号、平台、策略和功能开关可能影响显示。移除项保留作迁移记录。','',
'| 规范命令 / 语法 | 别名 | 类型 | 用途 |','| --- | --- | --- | --- |',
...[...slashes.values()].map(c=>'| '+code(c.syntax)+' | '+(c.aliases.map(a=>code(a)+(c.alias_arguments?.[a]?' → '+code(c.id+' '+c.alias_arguments[a]):'')).join('、')||'—')+' | '+c.kind+' | '+c.note+' |'),'',
'来源：[官方命令目录]('+official('commands')+'#all-commands)。','',
'### 回退、分支与重发','',
code('/rewind')+' 回退对话或文件并恢复草稿；'+code('/branch')+' 切换到副本；'+code('/fork')+' 通常复制到后台，其行为受 Agent view 影响；'+code('/subtask')+' 派生会话内子任务。不能统一等价于复制 JSONL。',
'文件回退不撤销所有外部副作用；'+code('Query.rewindFiles()')+' 不是对话回退。来源：[checkpointing]('+official('checkpointing')+')、[sessions]('+official('sessions')+')。','',
'## 键盘与快捷输入','',
'终端交互不等于无界面协议；按“上下文＋按键”去重。动作前提见 [interactive-mode]('+official('interactive-mode')+')。','',
'| 上下文 | 按键/语法 | 动作索引 |','| --- | --- | --- |',
...uniqueKeys.map(k=>'| '+esc(k.context)+' | '+code(k.keys)+' | '+code(k.action)+' |'),'',
'## 可配置键位接口','',
'文件 '+code('~/.claude/keybindings.json')+'；顶层 '+code('$schema/$docs/bindings')+'；绑定区块使用 '+code('context')+' 和 '+code('bindings')+'。'+code('null')+' 解除绑定，未配置项继承默认。来源：[keybindings]('+official('keybindings')+')。','',
'### 上下文枚举','',...[...contexts.keys()].map(x=>'- '+code(x)),'',
'### 动作枚举','',
'同一动作可在多个上下文复用；旧别名单独标明。','',
'| 动作 | 上下文/类别 | 文档默认键 |','| --- | --- | --- |',
...result.keybinding_actions.map(a=>'| '+code(a.id)+' | '+esc(a.contexts.join('；'))+' | '+(a.defaults.map(code).join('；')||'—')+' |'),'',
'## 版本与发现差异','',
'- 官方公开 '+code('daemon/remote-control/self-hosted-runner')+'，本机根帮助未逐项列出，已补读 daemon、runner 自身帮助。',
'- 本机 Windows 的 '+code('remote-control --help')+' 未返回标准 Usage；按官方接口收录，不宣称本机可运行。',
'- daemon 生命周期帮助为自定义版式，未执行 stop/uninstall 等动作探测能力。',
'- 移除项、兼容别名与版本门槛不能视为所有旧版本的共同契约。','',
'## 来源与更新','',
...documents.map(d=>'- ['+d.url+']('+d.url+')；快照 SHA-256：'+code(d.sha256)),'',
'更新：先刷新官方快照；运行 '+code('node scripts/claude-reference-cli.mjs --capture --capture-only')+'、'+code('node scripts/claude-reference-cli.mjs --capture --capture-only --supplement')+' 读取帮助，再运行 '+code('node scripts/claude-reference-cli.mjs')+' 生成文档。审阅接口增删和 '+code('help_failures')+'；未说明的新项必须人工补充用途与兼容范围。','');
await fs.writeFile(path.join(out,'CLI.md'),lines.join('\n'));
console.log(JSON.stringify({counts,coverage:result.coverage,output:'docs/claude-native-reference/CLI.md'}));
