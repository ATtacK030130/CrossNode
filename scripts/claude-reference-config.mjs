import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

const root=process.cwd(),snap=path.join(root,'.scratch/claude-reference-20261109'),out=path.join(root,'docs/claude-native-reference');
const pages=['settings-reference','env-vars','hooks','permissions','tools-reference','mcp','skills','sub-agents','output-styles','plugins/manifest-reference','plugins/marketplace-reference','plugins/mods/reference','plugins/mods/api','plugins/mods/events','plugins/mods/interface','channels-reference','deep-links','statusline','self-hosted-environments-reference','workflows','sandboxing','authentication','network-config','managed-settings','managed-mcp','auto-mode-config'];
const sha=s=>createHash('sha256').update(s).digest('hex');
const code=s=>[...s.matchAll(/`([^`]+)`/g)].map(m=>m[1]);
const plain=s=>s.replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/[`*_]/g,'').replace(/<[^>]*>/g,'').trim();
const slug=s=>plain(s).toLowerCase().replace(/[^a-z0-9\s-]/g,'').replace(/\s+/g,'-');
const typeSummary=s=>{const text=plain(s),t=text.toLowerCase();const literals=code(s).filter(x=>x.length<60).slice(0,8);let base=/^boolean/.test(t)?'boolean':/^array/.test(t)?'array':/^string/.test(t)?'string':/^number|^integer/.test(t)?'number':/^object/.test(t)?'object':t==='path'?'path':text.length<=65?text:'结构见字段条目';return base+(literals.length?'；'+literals.join(' / '):'');};
function cells(line){let parts=[],current='',tick=false;for(let i=1;i<line.length;i++){let c=line[i];if(c==='`')tick=!tick;if(c==='|'&&!tick&&line[i-1]!=='\\'){parts.push(current.trim());current='';}else current+=c;}if(current.trim())parts.push(current.trim());return parts;}
function parse(text){const lines=text.split(/\r?\n/),head=[],tables=[],headings=[];let fence=false;for(let i=0;i<lines.length;i++){if(/^\s*```/.test(lines[i])){fence=!fence;continue;}if(fence)continue;const h=/^(#{1,6})\s+(.+)$/.exec(lines[i]);if(h){head.length=h[1].length-1;head.push(plain(h[2]));headings.push({line:i+1,title:plain(h[2]),level:h[1].length,context:head.join(' > ')});}if(/^\|/.test(lines[i])&&/^\|\s*:?-/.test(lines[i+1]??'')){const columns=cells(lines[i]),rows=[];let j=i+2;for(;j<lines.length&&/^\|/.test(lines[j]);j++)rows.push({line:j+1,cells:cells(lines[j])});tables.push({line:i+1,context:head.join(' > '),heading:head.at(-1),columns,rows});i=j-1;}}return{lines,headings,tables};}
const topicCN={'Model and responses':'模型与响应','Agents, sessions, and worktrees':'Agent、会话与工作树','Remote, desktop, and notifications':'远程、桌面与通知','MCP':'MCP','Plugins and skills':'插件与技能','Hooks and automation':'Hook与自动化','Permission settings':'权限','Authentication and providers':'身份认证与供应商','Interface and terminal':'界面与终端','Git and attribution':'Git与署名','Memory and context':'记忆与上下文','Global config settings':'全局偏好','Updates and versioning':'更新与版本','Sandbox settings':'沙箱'};
const desc={advisorModel:'选择顾问模型',model:'默认模型',fallbackModel:'备用模型',effortLevel:'默认思考强度',maxEffortLevel:'思考强度上限',alwaysThinkingEnabled:'扩展思考开关',autoCompactEnabled:'自动压缩开关',autoCompactWindow:'自动压缩窗口',autoMemoryEnabled:'自动记忆开关',autoMemoryDirectory:'自动记忆目录',cleanupPeriodDays:'会话保留期限',minimumVersion:'最低版本要求',requiredMinimumVersion:'受管最低版本',requiredMaximumVersion:'受管最高版本',availableModels:'可选模型集合',deniedModels:'禁用模型集合',modelPicker:'模型选择器条目',modelPricing:'自定义模型计价',modelOverrides:'模型映射',modelSettings:'逐模型选项',env:'子进程环境变量',apiKeyHelper:'凭据提供命令',forceLoginMethod:'限定登录方式',forceLoginOrgUUID:'限定组织',forceLoginGatewayUrl:'限定登录网关',hooks:'事件处理器',disableAllHooks:'关闭全部Hook',allowedHttpHookUrls:'HTTP Hook目标范围',httpHookAllowedEnvVars:'HTTP Hook可展开的变量',permissions:'工具权限策略','permissions.allow':'允许规则','permissions.ask':'询问规则','permissions.deny':'拒绝规则','permissions.defaultMode':'初始权限模式','permissions.additionalDirectories':'额外工作目录','permissions.disableBypassPermissionsMode':'禁用权限绕过模式','permissions.blockReadsOutsideWorkingDirectories':'阻止工作目录外读取','permissions.blockWritesOutsideWorkingDirectories':'阻止工作目录外写入',sandbox:'执行隔离配置','sandbox.enabled':'启用执行隔离','sandbox.failIfUnavailable':'隔离不可用时拒绝执行',processWrapper:'原生进程包装器',statusLine:'终端状态栏命令',subagentStatusLine:'子Agent状态栏命令',enabledPlugins:'启用插件集合',extraKnownMarketplaces:'附加插件市场',strictKnownMarketplaces:'允许的插件市场',blockedMarketplaces:'禁用的插件市场',managedMcpServers:'受管MCP服务器',allowedMcpServers:'MCP允许集合',deniedMcpServers:'MCP拒绝集合',enableAllProjectMcpServers:'项目MCP默认启用',enabledMcpjsonServers:'项目MCP启用名单',disabledMcpjsonServers:'项目MCP禁用名单',agent:'默认Agent',teammateMode:'团队显示模式',teammateDefaultModel:'团队默认模型',plansDirectory:'计划文件目录',defaultShell:'默认Shell',outputStyle:'输出风格',language:'回答语言',theme:'显示主题',tui:'终端渲染模式',viewMode:'显示模式',remoteControlAtStartup:'启动时远程控制',channelsEnabled:'入站通道开关',crossSessionInbound:'跨会话收信策略',isolatePeerMachines:'隔离对等主机',fileCheckpointingEnabled:'文件检查点开关',promptCacheTtl:'主会话提示缓存期限',subagentPromptCacheTtl:'子Agent提示缓存期限',skillOverrides:'逐技能可见性',disableWorkflows:'禁用工作流',enableWorkflows:'启用工作流',worktree:'工作树策略','worktree.location':'工作树位置','worktree.baseRef':'工作树基准引用'};
const envSpecial={ANTHROPIC_API_KEY:'直接API密钥；非交互启动会优先使用',ANTHROPIC_AUTH_TOKEN:'Bearer认证值',ANTHROPIC_BASE_URL:'API服务入口',CLAUDE_CONFIG_DIR:'原生配置/历史根目录',API_TIMEOUT_MS:'请求总超时',API_FORCE_IDLE_TIMEOUT:'强制空闲超时策略',CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS:'首个响应字节等待',CLAUDE_STREAM_IDLE_TIMEOUT_MS:'流事件空闲等待',CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS:'字节流空闲等待',CLAUDE_CODE_CONNECT_TIMEOUT_MS:'API连接超时',CLAUDE_CODE_MAX_RETRIES:'API重试上限',CLAUDE_CODE_STARTUP_FAILURE_RESULTS:'启动拒绝结果输出',CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS:'会话状态事件输出',CLAUDE_CODE_RESUME_INTERRUPTED_TURN:'中断轮恢复策略',CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS:'中断轮恢复时效',CLAUDE_CODE_MCP_STARTUP_WAIT_MS:'启动等待MCP的时间',MCP_TIMEOUT:'MCP启动超时',MCP_TOOL_TIMEOUT:'MCP调用超时',MCP_CONNECT_TIMEOUT_MS:'MCP连接超时',MCP_CONNECTION_NONBLOCKING:'MCP后台连接',CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT:'MCP调用无进展超时',ENABLE_TOOL_SEARCH:'工具搜索启用/阈值',CLAUDE_CODE_PROCESS_WRAPPER:'CLI启动包装器',CLAUDE_CODE_RESTRICTED:'受限模式',CLAUDE_CODE_SAFE_MODE:'安全模式',CLAUDE_CODE_OAUTH_TOKEN:'预置OAuth访问令牌',CLAUDE_CODE_OAUTH_REFRESH_TOKEN:'OAuth刷新凭据',CLAUDE_CODE_SESSION_ID:'当前会话身份',CLAUDE_CODE_PROJECT_DIR_NAME:'项目历史目录键',CLAUDE_CODE_SUBPROCESS_ENV_SCRUB:'子进程环境清理',HTTP_PROXY:'HTTP代理',HTTPS_PROXY:'HTTPS代理',NO_PROXY:'绕过代理的目标',DISABLE_TELEMETRY:'关闭遥测',DISABLE_AUTOUPDATER:'关闭自动更新',CLAUDE_CODE_FORCE_SESSION_PERSISTENCE:'强制历史持久化',CLAUDE_CODE_SKIP_PROMPT_HISTORY:'提示历史写入策略'};
const toolDesc={Agent:'启动子Agent',Artifact:'发布会话产物',AskUserQuestion:'向用户提出结构化问题',Bash:'执行Shell命令',CronCreate:'创建会话内定时任务',CronDelete:'删除会话内定时任务',CronList:'列举会话内定时任务',Edit:'精确编辑文件',EndConversation:'结束当前对话',EnterPlanMode:'进入计划模式',EnterWorktree:'进入隔离工作树',ExitPlanMode:'申请退出计划模式',ExitWorktree:'离开工作树',Glob:'按路径模式查找文件',Grep:'检索文件内容',ListAgents:'列举可联系Agent',ListMcpResourcesTool:'列举MCP资源',LSP:'语言服务代码分析',Monitor:'订阅命令或WebSocket事件',NotebookEdit:'修改Notebook单元',PowerShell:'执行PowerShell命令',PushNotification:'发送通知',Read:'读取文件/多媒体',ReadMcpResourceTool:'读取MCP资源',RemoteTrigger:'触发远程任务',ReportFindings:'提交结构化发现',ScheduleWakeup:'安排会话唤醒',SendFeedback:'提交反馈',SendMessage:'向Agent发送消息',SendUserFile:'向用户交付文件',ShareOnboardingGuide:'展示上手指南',Skill:'调用技能',SubagentHandback:'子Agent交还执行',TaskCreate:'新建任务',TaskGet:'读取任务',TaskList:'列举任务',TaskOutput:'获取后台任务输出',TaskStop:'停止任务',TaskUpdate:'更新任务状态',TodoWrite:'维护待办清单',ToolSearch:'搜索并加载工具',WaitForMcpServers:'等待MCP就绪',WebFetch:'获取网页',WebSearch:'搜索网页',Workflow:'运行工作流',Write:'写入文件'};
const hookDesc={SessionStart:'会话启动/恢复',Setup:'初始化或维护',UserPromptSubmit:'提交用户输入',UserPromptExpansion:'命令展开成提示',PreToolUse:'工具执行前',PermissionRequest:'工具授权请求',PermissionDenied:'工具被策略拒绝',PostToolUse:'工具成功后',PostToolUseFailure:'工具失败后',PostToolBatch:'并行工具批结束',Notification:'通知',MessageDisplay:'助手消息展示',SubagentStart:'子Agent启动',SubagentStop:'子Agent结束',TaskCreated:'创建任务',TaskCompleted:'完成任务',Stop:'当前响应结束',StopFailure:'API错误终止',TeammateIdle:'团队成员空闲',InstructionsLoaded:'加载指令',ConfigChange:'配置变更',CwdChanged:'工作目录变更',DirectoryAdded:'加入工作目录',FileChanged:'观察文件变更',WorktreeCreate:'创建工作树',WorktreeRemove:'移除工作树',PreCompact:'压缩前',PostCompact:'压缩后',PreModelSwitch:'切换模型前',PostModelSwitch:'切换模型后',Elicitation:'MCP询问用户',ElicitationResult:'MCP询问结果',SessionEnd:'会话结束'};
const entries=new Map(),sourceRecords=[],coverage=[],sections=[],texts=new Map();
function add(e){const old=entries.get(e.id);if(old){old.sources.push(...e.sources.filter(s=>!old.sources.some(x=>x.url===s.url&&x.line===s.line)));return;}entries.set(e.id,e);}
function source(page,table,row){return{url:'https://code.claude.com/docs/en/'+page+'.md',line:row.line,section:table.context};}
function hints(cells){return [...new Set(cells.flatMap(code).filter(c=>c.length<90))].slice(0,10);}
function envDomain(name){const groups=[[/MCP|TOOL_SEARCH/,'MCP与工具发现'],[/BEDROCK|AWS|VERTEX|FOUNDRY|MANTLE|ANTHROPIC_PROFILE/,'供应商接入'],[/TOKEN|API_KEY|AUTH|OAUTH|SECRET|CREDENTIAL/,'身份认证'],[/TIMEOUT|WATCHDOG|RETR|CONNECT|PROXY|CERT|TLS/,'网络与等待'],[/MODEL|THINK|EFFORT|BETAS|OUTPUT_TOKENS/,'模型与推理'],[/COMPACT|CONTEXT|PROMPT_CACH/,'上下文与缓存'],[/AGENT|TEAM|WORKFLOW|TASK|CRON/,'Agent与任务'],[/TELEMETRY|OTEL|TRAC|DEBUG|LOG/,'观测与诊断'],[/PLUGIN|SKILL|MDS|COMMAND/,'扩展与指令'],[/SESSION|RESUME|HISTORY|TRANSCRIPT/,'会话与恢复'],[/TERMINAL|TUI|SCROLL|MOUSE|CURSOR|SYNTAX|TITLE|AX_|SCREEN/,'界面与终端'],[/SHELL|BASH|POWERSHELL|SUBPROCESS|RIPGREP/,'本机执行'],[/UPDATE|INSTALL/,'安装更新'],[/PERMISSION|SAFE_MODE|RESTRICTED|POLICY/,'权限策略']];return groups.find(([r])=>r.test(name))?.[1]??'运行环境';}
for(const page of pages){const filename=path.join(snap,'pages',page.replaceAll('/','__')+'.md');const text=await fs.readFile(filename,'utf8'),parsed=parse(text);texts.set(page,text);sourceRecords.push({page,url:'https://code.claude.com/docs/en/'+page+'.md',sha256:sha(text),bytes:Buffer.byteLength(text)});
 for(const table of parsed.tables){let role='support_table';let selected=false;
  if(page==='settings-reference'&&table.heading==='Settings index')role='setting';
  else if(page==='env-vars'&&table.heading==='Variables')role='environment';
  else if(page==='tools-reference'&&table.columns[0]==='Tool')role='tool';
  else if(page==='hooks'&&table.heading==='Hook lifecycle')role='hook_event';
  else if(page==='plugins/mods/reference'&&table.heading==='Mods API methods')role='mods_api';
  else if(/Field|Parameter|Variable|Prop|Namespace|Event|Element|Site|Mode|Series|Matcher|Reason/.test(table.columns[0]??'')&&!/Example variable|Plugin component|Subcommand/.test(table.columns[0]??''))role='qualified_member';
  selected=role!=='support_table';
  // Ownership: self-hosted executable flags and keybindings live in CLI.md.
  if(page==='self-hosted-environments-reference'&&table.columns[0]==='Flag')selected=false;
  coverage.push({page,table_line:table.line,section:table.context,source_rows:table.rows.length,selected,role,reason:selected?'enumerated':'behavior/example or CLI-owned table; section remains in source navigation'});
  if(!selected)continue;
  for(const row of table.rows){const label=code(row.cells[0]).join(', ')||plain(row.cells[0]);if(!label)continue;
   const ref=source(page,table,row),base={kind:role,name:label,context:table.context,sources:[ref],hints:hints(row.cells.slice(1))};
   if(role==='setting'){
    const target=parsed.headings.find(h=>h.title===label),end=target?parsed.headings.find(h=>h.line>target.line&&h.level<=target.level)?.line:undefined;
    const body=target?parsed.lines.slice(target.line,(end??parsed.lines.length)-1).join('\n'):'';
    const ty=/\* \*\*Type\*\*:\s*(.+)/.exec(body)?.[1]??'';
    const defaults=/\* \*\*Default\*\*:\s*(.+)/.exec(body)?.[1]??'';
    add({...base,id:'setting:'+label,topic:topicCN[plain(row.cells[2]??'')]??plain(row.cells[2]??''),scope:plain(row.cells[3]??''),type:typeSummary(ty),default_values:code(defaults),description:desc[label]??(topicCN[plain(row.cells[2]??'')]??'配置')+'：'+label,versions_mentioned:[...new Set([...body.matchAll(/\bv(\d+\.\d+\.\d+)/g)].map(m=>m[1]))],removed:/Removed in v([\d.]+)/.exec(row.cells[1]??'')?.[1],anchor:/\]\((#[^)]+)\)/.exec(row.cells[0])?.[1]??'#'+slug(label)});
   }else if(role==='environment')add({...base,id:'env:'+label,topic:envDomain(label),description:envSpecial[label]??envDomain(label)+'控制项；'+label,versions_mentioned:[...new Set([...(row.cells[1]??'').matchAll(/\bv(\d+\.\d+\.\d+)/g)].map(m=>m[1]))]});
   else if(role==='tool')add({...base,id:'tool:'+label,description:toolDesc[label]??label+'原生工具',permission:plain(row.cells[2]??'')});
   else if(role==='hook_event')add({...base,id:'hook:'+label,description:hookDesc[label]??'生命周期事件'});
   else if(role==='mods_api'){
    const names=label==='$.state'?['get','set']:code(row.cells[1].split(/\.(?: |$)/)[0]);for(const method of names.filter(n=>/^[a-zA-Z]\w*$/.test(n)))add({...base,id:'mods:'+label+'.'+method,name:label+'.'+method,description:label==='$.plugin'?'插件身份属性':'进程内扩展接口',hints:[]});
    if(label==='$.state')for(const name of ['atom','read','update','derive','memberOf'])add({...base,id:'mods-import:'+name,name:'claude-code::'+name,description:'claude-code模块导入的状态辅助函数；不是$.state方法',hints:[]});
   }else add({...base,id:page+':'+table.context+':'+label,description:/input/i.test(table.heading)?'事件输入字段':/output|decision/i.test(table.heading)?'事件返回/决策字段':/Event/.test(table.columns[0])?'进程内事件':/Series/.test(table.columns[0])?'监控指标':/Frontmatter/.test(table.heading)?'Markdown前置配置字段':/Site|Element|Prop/.test(table.columns[0])?'界面扩展结构':'配置或协议成员',type:(()=>{const at=table.columns.findIndex(c=>c==='Type');return at<0?'':plain(row.cells[at]??'');})(),required:(()=>{const at=table.columns.findIndex(c=>c==='Required');return at<0?'':plain(row.cells[at]??'');})(),anchor:'#'+slug(table.heading)});
  }
 }
 // These are example payload members, not a claim of a complete hidden schema.
 // It fills the published JSON shapes where an event has no field table.
 if(['hooks','channels-reference','auto-mode-config','sandboxing','managed-mcp'].includes(page)){
  let context='',capture=false,buffer=[],start=0;
  for(let i=0;i<parsed.lines.length;i++){
   const l=parsed.lines[i];if(!capture&&/^#{2,5} /.test(l))context=plain(l.replace(/^#+\s+/,''));
   if(!capture&&/^```json(?:\s|$)/.test(l)){capture=true;buffer=[];start=i+1;continue;}
   if(capture&&/^```/.test(l)){
    capture=false;let obj;try{obj=JSON.parse(buffer.join('\n'));}catch{coverage.push({page,json_line:start,selected:false,role:'example_shape',reason:'non-JSON/placeholder example; source navigation retained'});continue;}
    const walk=(v,p)=>{if(!v||typeof v!=='object')return;if(Array.isArray(v)){for(const x of v)walk(x,p+'[*]');return;}for(const[k,x]of Object.entries(v)){const key=p?p+'.'+k:k;add({id:'example:'+page+':'+context+':'+key,kind:'example_member',name:key,context:page+' > '+context,description:'官方JSON示例中的载荷字段；非完整schema声明',type:x===null?'null':Array.isArray(x)?'array':typeof x,sources:[{url:'https://code.claude.com/docs/en/'+page+'.md',line:start,section:context}],hints:[],anchor:'#'+slug(context)});if(!['tool_input','tool_response','tool_result','updatedInput','env','headers','properties'].includes(k))walk(x,key);}};
    walk(obj,'');continue;
   }if(capture)buffer.push(l);
  }
 }
 sections.push({page,headings:parsed.headings.filter(h=>h.level<=4).map(h=>({line:h.line,title:h.title,anchor:'#'+slug(h.title)}))});
}
// MCP transport contracts are distributed across examples and SDK types rather than one CLI table.
const mcpFields={stdio:['type','command','args','env','timeout','alwaysLoad'],http:['type','url','headers','headersHelper','timeout','alwaysLoad','oauth'],sse:['type','url','headers','headersHelper','timeout','alwaysLoad','oauth'],ws:['type','url','headers','headersHelper','timeout','alwaysLoad'],oauth:['clientId','callbackPort','authServerMetadataUrl','scopes']};
for(const [namespace,names]of Object.entries(mcpFields))for(const name of names)add({id:'mcp:'+namespace+'.'+name,kind:'mcp_member',name:namespace+'.'+name,context:'MCP '+namespace,description:namespace==='tasks'?'MCP异步任务协议':'MCP连接配置',sources:[{url:'https://code.claude.com/docs/en/mcp.md',section:'transport/authentication/tasks'}],hints:[]});
const protocols={'roots/list':'读取当前获准目录根','notifications/roots/list_changed':'目录根集合变更通知','tasks/get':'查询异步任务状态与结果','tasks/update':'提交异步任务询问的答复','tasks/cancel':'取消异步任务；退出时不保证发送','tasks/result':'官方明确未使用，不接入为Claude支持接口','tasks/list':'官方明确未使用，不接入为Claude支持接口','notifications/tasks':'官方明确未使用，不接入为Claude支持接口','elicitation/create':'MCP向用户询问信息','anthropic/maxResultSizeChars':'工具结果长度标记','anthropic/requiresUserInteraction':'工具需要用户交互的标记','anthropic/alwaysLoad':'工具提前加载标记','notifications/claude/channel':'向会话推送通道事件','notifications/claude/channel/permission_request':'通道收到远程权限请求','notifications/claude/channel/permission':'通道回传权限决定'};
for(const [name,description]of Object.entries(protocols)){const page=name.startsWith('notifications/claude/')?'channels-reference':'mcp';const i=texts.get(page).split('\n').findIndex(l=>l.includes(name));if(i<0)throw Error('Missing published protocol '+name);add({id:'mcp-protocol:'+name,kind:'mcp_protocol',name,description,context:'MCP wire protocol',sources:[{url:'https://code.claude.com/docs/en/'+page+'.md',line:i+1}],hints:[]});}
const list=[...entries.values()];
const md=[];const line=s=>md.push(s);
line('# Claude 原生配置、权限与扩展接口档案');
line('');line('采集日期：2026-11-09（Asia/Shanghai）。[返回主档案](../CLAUDE_NATIVE_INTERFACES.md) · [CLI](./CLI.md) · [SDK](./SDK.md)。');
line('');line('本档案保存接口名称、数据类型、作用域、取值标记和官方定位，不复制整篇官方教程。配置键的定义按完整路径去重；Hook、插件和事件中同名字段属于不同对象，使用限定上下文区分。字段目录并不是启用建议，尤其不能从名称直接推断允许范围、默认值或生效版本。');
line('');line('SDK `Options`、运行中 `Query` 方法和类型声明见 SDK 档案；Shell 命令、参数、交互斜杠命令和快捷键见 CLI 档案。这里的原生工具是模型可调用工具，不等于宿主可以直接调用的 RPC。');
line('');line('## 设计前的接口选择');
line('');line('| 需求 | 优先查阅 | 不能混同 |');line('|---|---|---|');
for(const r of [['固定启动参数','CLI / SDK Options','用户环境与受管策略不一定允许覆盖'],['运行中修改模式或MCP','SDK Query公开方法','修改settings文件不代表当前进程立即应用'],['检查/阻止执行','permissions + PreToolUse / PermissionRequest','Hook结束、工具结果、模型结果是不同边界'],['外部事件进入会话','channels-reference','channel notification不是用户输入授权'],['工具运行较久','MCP异步任务、进度和idle timeout','无输出不一定退出；传输未知不等于可重放'],['压缩/恢复/编辑重发','SDK会话与文件检查点接口','文件回滚、对话回退、独立fork不同'],['插件内UI或细粒度拦截','Mods事件与$ API','插件进程内API不是可任意发送的stdin控制请求'],['持久并行任务','Agent/Workflow/self-hosted runner','本机会话定时器不能替代守护服务']])line('| '+r.join(' | ')+' |');
line('');line('## 配置层、身份与权限');
line('');line('配置先明确执行用户、HOME、CLAUDE_CONFIG_DIR、cwd与项目根，再解析作用域。用户配置、项目共享配置、项目私有配置和受管配置不是同一文件；原生会话历史也随配置目录与项目键定位。Crossnode的SSH登录用户和Claude执行用户可以不同，因此禁止从root登录身份推断Claude使用root配置。');
line('');line('权限规则和操作系统隔离分层：permissions约束工具使用；sandbox约束命令实际可触及的文件与网络；本地Crossnode授权仍须独立校验。allow/ask/deny、权限模式和受管禁止项一起决定结果，不能用bypass名称推断项目工具自动获得所有权限。认证凭据由选定执行环境读取，档案只记录变量名，不存密钥。');
line('');line('官方入口：[配置优先级](https://code.claude.com/docs/en/settings.md)、[权限](https://code.claude.com/docs/en/permissions.md)、[权限模式](https://code.claude.com/docs/en/permission-modes.md)、[身份认证](https://code.claude.com/docs/en/authentication.md)、[网络配置](https://code.claude.com/docs/en/network-config.md)。');
function render(title,filter,columns,row){line('');line('## '+title);line('');line('| '+columns.join(' | ')+' |');line('|'+columns.map(()=>'---').join('|')+'|');for(const e of list.filter(filter))line('| '+row(e).map(v=>String(v??'').replaceAll('|','&#124;').replaceAll('\n',' ')).join(' | ')+' |');}
const ref=e=>'[官方]('+e.sources[0].url.replace(/\.md$/,'')+(e.anchor??'')+') · L'+(e.sources[0].line??'—');
render('settings.json 与全局偏好键',e=>e.kind==='setting',['完整键名','用途/主题','类型与原文取值标记（含示例）','作用域','条目提及版本/官方定位'],e=>['`'+e.name+'`',e.description,e.type||'见该键条目',e.scope,(e.removed?'已移除 '+e.removed+'；':e.versions_mentioned?.length?'提及 '+e.versions_mentioned.join('/')+'；':'')+ref(e)]);
line('');line('`Global config` 行属于原生全局偏好文件；不可原样写入项目 settings.json。嵌套对象中动态的模型名、市场名、插件名不是固定schema字段。完整成员及对象规则在后面的限定字段表中列出。');
line('');line('类型列保留的代码值可能是示例或关联字段，不是穷尽枚举，也不是默认值。提及版本可能限定子功能、行为变更或修复，不等于整个键的首次支持版本。官方文档自己有不一致时保留两条来源：例如设置目录把 taskOutputMaxChars 标为已移除，但工具参考仍列 TaskOutput；开发时以目标CLI实际能力和对应版本说明复核，不自行统一为“支持”或“不支持”。');
render('环境变量全集',e=>e.kind==='environment',['变量','用途/领域','文档中关联的代码值（不是默认值清单）','官方定位'],e=>['`'+e.name+'`',e.description,e.hints.map(s=>'`'+s+'`').join('、'),(e.versions_mentioned?.length?'提及 '+e.versions_mentioned.join('/')+'；':'')+ref(e)]);
line('');line('环境变量中既有配置输入，也有CLI向子进程注入的上下文。不要给只读身份变量赋值来伪造会话；不要把所有变量带入模型进程。MCP连接超时、工具执行超时、字节空闲超时、API总超时的计时边界不同，调大其中一个并不能修复另一层的断线。');
render('原生工具全集',e=>e.kind==='tool',['名称','用途','官方权限列','官方定位'],e=>['`'+e.name+'`',e.description,e.permission,ref(e)]);
line('');line('此表是官方工具目录的快照。实际会话提供的工具受平台、模型、账号、权限模式、功能开关和插件影响；列表中的“无需普通权限提示”不代表绕过环境或组织边界。具体参数字段见后文Hook/工具输入限定表及 SDK 工具类型。');
render('Hook 事件全集',e=>e.kind==='hook_event',['事件','发生时点','官方定位'],e=>['`'+e.name+'`',e.description,ref(e)]);
line('');line('Hook入口支持命令、HTTP、MCP工具、提示和Agent等处理器，Mods的JavaScript函数Hook另有进程内契约。命令Hook从stdin接收JSON；返回码与JSON决策共同解释，不可把所有事件的exit 2都当同一种阻止方式。只在对应事件允许的返回字段中给出决策，不能用PostToolUse的返回值倒推工具未执行。具体事件的input/output字段按其对象作用域分别列举。');
line('');line('## MCP、技能、子Agent与插件接入');
line('');line('MCP连接配置、工具权限和工具结果是三层接口。stdio启动本地子进程；HTTP/SSE连接服务端；OAuth和动态头提供认证。工具名称、资源URI、提示与后台任务各自有协议身份；请求超时或SSH断线后先核实原任务，不换幂等键重复执行。MCP注册、登录与诊断命令见CLI档案；SDK管理在Query方法目录。');
line('');line('技能和子Agent由Markdown前置字段定义；插件通过manifest装载它们以及Hook、MCP、LSP、Monitor和Mods。目录、相对路径、默认扫描和显式替换规则不同；不能把技能目录当可执行程序，也不能把plugin自身的userConfig值当作组织授权。');
render('MCP传输对象成员',e=>e.kind==='mcp_member',['限定成员','用途','官方定位'],e=>['`'+e.name+'`',e.description,ref(e)]);
render('MCP消息与工具元数据',e=>e.kind==='mcp_protocol',['协议标识','用途/支持边界','官方定位'],e=>['`'+e.name+'`',e.description,ref(e)]);
render('Mods 进程内 API 成员',e=>e.kind==='mods_api',['限定名称','接口类别','官方定位'],e=>['`'+e.name+'`',e.description,ref(e)]);
line('');line('Mods的`$`对象属于官方插件执行环境；不能假设Node.js进程或Crossnode自身可直接取得。`$.model.*`可能调用模型，`$.process.*`执行程序，`$.http.fetch`访问网络，`$.session.send`发送消息，均具有实际副作用。UI render site和element由surface决定；不同客户端能力不可互相替代。');
line('');line('## 限定对象、事件载荷和扩展配置字段');
line('');line('以下按官方页面与对象层次组织；相同名字在不同事件或配置对象中保留各自条目。关联代码值帮助检索枚举/参数名称，不应当作完整默认值或自由可组合的选项。示例表和权限匹配矩阵没有伪装成新的API，其入口集中在末尾来源导航。');
let last='';for(const e of list.filter(e=>e.kind==='qualified_member'||e.kind==='example_member')){if(last!==e.context){line('');line('### '+e.context);line('');line('| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |');line('|---|---|---|---|---|');last=e.context;}line('| '+['`'+e.name+'`',e.description,[typeSummary(e.type??''),e.required].filter(Boolean).join(' / '),e.hints.map(s=>'`'+s+'`').join('、'),ref(e)].map(s=>String(s??'').replaceAll('|','&#124;').replaceAll('\n',' ')).join(' | ')+' |');}
line('');line('## 结构化覆盖与维护边界');
line('');line('本文件的逐项覆盖范围为下面26个核心参考页，不是主档案203个来源的全部字段。固定来源中的设置索引、环境变量表、工具表、Hook事件表和Mods方法表逐行进入清单；限定成员按“页面＋对象层级＋名称”去重。JSON示例载荷单独标记，并非新增正式API。完整性只针对本快照公开资料，不能覆盖服务端灰度、未公开接口或未来版本。表格外的说明、代码示例、返回码语义和版本差异必须阅读对应章节；不能把仅出现于示例的对象推断成稳定完整schema。');
line('');line('`sandboxing`、`managed-mcp`和`auto-mode-config`是行为与嵌套对象补充；其示例字段另列。`authentication`、`network-config`和`workflows`以行为指南/功能入口为主，已有设置与环境变量在统一目录登记，未将自然语言流程、超时矩阵或示例脚本伪装为额外稳定API。新的字段若出现在这些章节而未进入主参考表，应先追加来源与作用域，再接入实现。');
line('');line('配置源文件均记录SHA-256。使用 `node scripts/claude-reference-config.mjs` 从已审核快照重新生成；刷新网页之后，应比较 config-inventory.json 中的 ID 集合和来源哈希。SDK方法/类型差异由SDK清单负责，CLI命令/flag差异由CLI清单负责。');
line('');line('| 类别 | 唯一条目数 |');line('|---|---:|');for(const kind of [...new Set(list.map(x=>x.kind))])line('| '+kind+' | '+list.filter(x=>x.kind===kind).length+' |');
line('');line('## 官方来源与补充章节');line('');for(const p of sourceRecords){line('### '+p.page);line('');line('[官方页面]('+p.url+') · SHA-256 `'+p.sha256+'`');line('');for(const h of sections.find(s=>s.page===p.page).headings)line('- ['+h.title+']('+p.url.replace(/\.md$/,'')+h.anchor+')（快照 L'+h.line+'）');line('');}
await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'CONFIGURATION.md'),md.join('\n')+'\n');
const inventory={version:1,as_of:'2026-11-09',source:'official documentation snapshot',sources:sourceRecords,counts:Object.fromEntries([...new Set(list.map(x=>x.kind))].map(k=>[k,list.filter(e=>e.kind===k).length])),entries:list,coverage,sections};
const missingRows=[];
for(const page of pages)for(const table of parse(texts.get(page)).tables){
 const selected=coverage.find(v=>v.page===page&&v.table_line===table.line)?.selected;
 if(!selected)continue;
 for(const row of table.rows){const url='https://code.claude.com/docs/en/'+page+'.md';if(!list.some(e=>e.sources.some(s=>s.url===url&&s.line===row.line)))missingRows.push({page,line:row.line});}
}
inventory.validation={duplicate_canonical_ids:list.length-new Set(list.map(x=>x.id)).size,selected_table_rows_without_inventory:missingRows.length,missing_rows:missingRows,rule:'Each selected official table row must map to at least one canonical entry; aliases/context duplicates may share one entry. JSON examples are separately classified.'};
await fs.writeFile(path.join(out,'config-inventory.json'),JSON.stringify(inventory,null,2)+'\n');
if(new Set(list.map(x=>x.id)).size!==list.length)throw Error('Duplicate canonical ID');
if(missingRows.length)throw Error('Selected reference rows missing from inventory: '+JSON.stringify(missingRows));
console.log(JSON.stringify({entries:list.length,counts:inventory.counts,pages:sourceRecords.length,tables:coverage.length,selected_tables:coverage.filter(x=>x.selected).length,markdown_lines:md.length,validation:inventory.validation}));
