import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root=path.resolve('.scratch/claude-reference-20261109'),file='pages/agent-sdk__python.md';
const source=await fs.readFile(path.join(root,file),'utf8'),lines=source.split(/\r?\n/);
const url='https://code.claude.com/docs/en/agent-sdk/python',B=String.fromCharCode(96);
const sources=JSON.parse(await fs.readFile(path.join(root,'sources.json'),'utf8')),provenance=sources.sources.find(s=>s.file===file);
const clean=s=>s.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/<[^>]+>/g,'').replaceAll('\\|','|').replaceAll(B,'').replaceAll('\\_','_').trim();
const slug=s=>clean(s).toLowerCase().replace(/[^a-z0-9 _-]/g,'').replaceAll(' ','-');
const strip=s=>s.replace(/\s+#.*$/,'').trimEnd();
const depth=s=>{let n=0,q=null,escape=false;for(const c of s){if(q){if(escape)escape=false;else if(c==='\\')escape=true;else if(c===q)q=null;}else if(c==="'"||c==='"')q=c;else if('([{'.includes(c))n++;else if(')]}'.includes(c))n--;}return n;};
const sections=[],records=new Map(),tables=[],blocks=[];
function put(section,owner,name,kind,syntax,line,extra={}){
 const id=owner+'.'+name,origin={file,line,url:url+'#'+section.anchor},old=records.get(id);
 if(old){if(!old.sources.some(s=>s.line===line))old.sources.push(origin);if(syntax&&!old.syntax.includes(syntax))old.syntax.push(syntax);Object.assign(old,extra);return;}
 records.set(id,{id,section:section.name,owner,name,kind,syntax:syntax?[syntax]:[],sources:[origin],...extra});
}
function parseBlock(section,code,start,shape){
 if(!section)return;const block=code.join('\n');
 const declaration=section.group==='Functions'
  ?new RegExp('^(?:async\\s+)?def\\s+'+section.name+'\\s*\\(','m').test(block)
  :/^(?:class\s+[A-Z]\w*|[A-Z]\w*\s*=)/m.test(block);
 if(!declaration&&section.group!=='Tool Input/Output Types'&&section.name!=='OutputFormat')return;
 let owner=section.name;const nested=[];
 for(let i=0;i<code.length;i++){
  const raw=strip(code[i]),s=raw.trim();if(!s||/^(#|@|import |from )/.test(s))continue;
  const cl=/^class\s+([A-Za-z_]\w*)(?:\((.*)\))?:/.exec(s);
  if(cl){owner=cl[1];put(section,owner,'$type','class',s,start+i);continue;}
  const method=/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(s);
  if(method){const row=start+i;let text=s,n=depth(s);while(n>0&&i+1<code.length){const next=strip(code[++i]).trim();text+=' '+next;n+=depth(next);}put(section,section.group==='Functions'?'claude_agent_sdk':owner,method[1],section.group==='Functions'?'function':'method',text.replace(/:\s*\.\.\.$/,''),row);continue;}
  const alias=/^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(s);
  if(alias&&/^[A-Z]/.test(alias[1])&&(!/^\s/.test(raw)||alias[1]===section.name)){
   const row=start+i;let text=s,n=depth(s);while(n>0&&i+1<code.length){const next=strip(code[++i]).trim();if(next&&!next.startsWith('#'))text+=' '+next;n+=depth(next);}
   put(section,alias[1],'$type','alias',text,row);continue;
  }
  const field=/^([A-Za-z_]\w*):\s*(.+)$/.exec(s);
  if(field){const row=start+i;let type=field[2],n=depth(type);while(n>0&&i+1<code.length){const next=strip(code[++i]).trim();type+=' '+next;n+=depth(next);}put(section,owner,field[1],'field',type,row);continue;}
  const dict=/^["']([^"']+)["']:\s*(.*)$/.exec(s);
  if(dict){const indent=raw.length-raw.trimStart().length;while(nested.length&&nested.at(-1).indent>=indent)nested.pop();const type=dict[2].replace(/,\s*$/,'').trim();
   put(section,section.name+'.'+shape,[...nested.map(v=>v.name),dict[1]].join('.'),'schema-field',type,start+i);
   if(type==='{'||type==='[')nested.push({name:dict[1],indent});}
 }
 return true;
}
let stack=[],current=null,inFence=false,code=[],codeLine=0,lang='',codeSection=null,shape='declaration',example=false;
for(let i=0;i<lines.length;i++){
 const line=lines[i],fence=new RegExp('^\\s*'+B.repeat(3)+'(\\w*)').exec(line);
 if(fence){if(!inFence){inFence=true;code=[];codeLine=i+2;lang=fence[1];codeSection=example?null:current;}else{const accepted=lang==='python'?parseBlock(codeSection,code,codeLine,shape):false;blocks.push({line:codeLine,language:lang,section:codeSection?.name??null,api_declaration_or_schema:accepted===true});inFence=false;}continue;}
 if(inFence){code.push(line);continue;}
 const h=/^(#{1,6})\s+(.+)$/.exec(line);
 if(h){const level=h[1].length,title=clean(h[2]);stack=stack.filter(x=>x.level<level);stack.push({level,title});
  example=stack.some(x=>/^(Example|Hook Usage Example|Build a continuous|Error handling|Installation|Choosing between|Permissions Fallback)/i.test(x.title));
  if(level<=2){current=null;shape='declaration';}
  const returned=/^Return type:\s+(.+)$/.exec(title);
  if(level===4&&returned&&!example){
   current={name:returned[1],group:'Returned record types',line:i+1,anchor:slug(title),stability:'official_documented'};
   sections.push(current);shape='declaration';continue;
  }
  if((level===3||level===4)&&!example&&(h[2].startsWith(B)||stack.find(x=>x.level===2)?.title==='Tool Input/Output Types')){
   current={name:title.replace(/\(\)$/,''),group:stack.find(x=>x.level===2)?.title??'Types',line:i+1,anchor:slug(title),stability:title==='Transport'?'internal_low_level':'official_documented'};
   if(current.name==='TaskOutput')current.stability='removed_cli_2.1.277';
   sections.push(current);shape='declaration';}
  continue;
 }
 if(/^\*\*(Input|Output)/.test(line))shape=clean(line).replaceAll('*','').replace(/:$/,'').replace(/\W+/g,'_').replace(/_$/,'');
 if(!current||example||!line.startsWith('|'))continue;
 const cells=line.replaceAll('\\|','\u0001').split('|').slice(1,-1).map(x=>clean(x.replaceAll('\u0001','|')));
 if(cells.every(x=>/^[: -]+$/.test(x)))continue;
 if(['Parameter','Property','Field','Method'].includes(cells[0])){tables.push({section:current.name,header:cells,line:i+1,rows:[]});continue;}
 const table=tables.at(-1);if(!table||table.section!==current.name)continue;
 const name=cells[0].replace(/\(.*$/,'');if(!/^[A-Za-z_]\w*$/.test(name))continue;
 const typeIndex=table.header.indexOf('Type'),defaultIndex=table.header.indexOf('Default');
 const type=typeIndex>=0?cells[typeIndex]:cells[0],kind=table.header[0]==='Parameter'?'parameter':table.header[0]==='Method'?'method':'field';
 table.rows.push({name,line:i+1});put(current,current.name,name,kind,type,i+1,defaultIndex>=0?{default:cells[defaultIndex]}:{});
}
const uniqueSections=[...new Map(sections.map(s=>[s.name,s])).values()];
const storageFile='pages/agent-sdk__session-storage.md',storage=await fs.readFile(path.join(root,storageFile),'utf8');
const storageNames=[...new Set([...storage.matchAll(/([a-z_]+(?:_from_store|_via_store))\(\)/g)].map(m=>m[1]))];
const storageFunctions=storageNames.map(name=>({id:name,kind:'function',signature_verified:false,source_url:'https://code.claude.com/docs/en/agent-sdk/session-storage#supported-on'}));
const storageMembers=[
 ['SessionKey.project_key','str','项目目录的稳定编码'],
 ['SessionKey.session_id','str','原生会话ID'],
 ['SessionKey.subpath','NotRequired[str]','子Agent或侧车记录的路径后缀'],
 ['SessionStore.append','async append(self, key: SessionKey, entries: list[SessionStoreEntry]) -> None','必需：按顺序追加记录'],
 ['SessionStore.load','async load(self, key: SessionKey) -> list[SessionStoreEntry] | None','必需：返回完整记录，未知会话返回None'],
 ['SessionStore.list_sessions','async list_sessions(self, project_key: str) -> list[SessionStoreListEntry]','可选：枚举项目会话'],
 ['SessionStore.list_session_summaries','async list_session_summaries(self, project_key: str) -> list[SessionSummaryEntry]','可选：批量会话摘要'],
 ['SessionStore.delete','async delete(self, key: SessionKey) -> None','可选：删除历史及关联子记录'],
 ['SessionStore.list_subkeys','async list_subkeys(self, key: SessionListSubkeysKey) -> list[str]','可选：发现子Agent及侧车记录'],
 ['SessionSummaryEntry.session_id','str','会话ID'],
 ['SessionSummaryEntry.mtime','int','摘要持久化时间'],
 ['SessionSummaryEntry.data','dict[str, Any]','SDK管理的不透明摘要']
].map(([id,syntax,purpose])=>({id,syntax,purpose,source_url:'https://code.claude.com/docs/en/agent-sdk/session-storage#the-sessionstore-interface'}));
const purpose={
 query:'单次调用的异步消息流入口；持续对话需显式恢复或使用客户端。',tool:'把异步 Python 函数注册为 SDK MCP 工具。',ToolAnnotations:'MCP 工具行为提示，不是权限授权。',create_sdk_mcp_server:'将工具组成进程内 MCP 服务。',
 list_sessions:'枚举会话摘要，支持目录、分页和工作树范围。',get_session_messages:'读取恢复后的有效消息链，不是原始历史全记录。',get_session_info:'按会话 ID 读取元数据。',rename_session:'修改会话标题。',tag_session:'设置或清除会话标签。',fork_session:'生成独立会话；up_to_message_id 包含目标记录。',
 ClaudeSDKClient:'保持连接和会话的异步客户端；适合流式多轮交互。',Transport:'官方明确标为低层内部 API；跨版本可能变化，不能作为稳定协议承诺。',
 ClaudeAgentOptions:'启动与运行配置；字段之间的约束以选定版本官方说明为准。',AgentDefinition:'程序化子 Agent 的提示词、工具、模型及执行选项。',PermissionMode:'权限模式枚举。',EffortLevel:'思考强度枚举，受模型与 CLI 支持范围约束。',
 CanUseTool:'权限流程进入询问分支时调用，不保证每次工具调用都触发。',ToolPermissionContext:'权限回调上下文。',PermissionResult:'允许或拒绝工具执行的联合结果。',PermissionResultAllow:'允许结果及审核后的工具输入。',PermissionResultDeny:'拒绝结果及反馈。',PermissionUpdate:'权限规则、范围和模式变更。',PermissionRuleValue:'工具名及规则内容。',
 OutputFormat:'结构化输出格式。',SystemPromptPreset:'Claude Code 预设系统提示词，可追加内容。',SystemPromptCustom:'自定义系统提示词及持久化选项。',SystemPromptFile:'从文件载入系统提示词。',SettingSource:'配置层级来源；空列表不等于关闭组织策略。',
 ThinkingConfig:'thinking启用、关闭或自适应配置。',TaskBudget:'API token预算，与客户端美元预算不同。',ToolsPreset:'原生工具预设。',SdkBeta:'显式启用的beta标识。',SdkMcpTool:'SDK工具描述和处理器。',
 McpServerConfig:'stdio、SSE、HTTP服务配置联合。',McpSdkServerConfig:'进程内SDK MCP服务引用。',McpStdioServerConfig:'子进程命令、参数及环境。',McpSSEServerConfig:'SSE连接配置。',McpHttpServerConfig:'HTTP连接配置。',McpServerStatusConfig:'状态回报中的服务配置。',McpStatusResponse:'MCP状态响应。',McpServerStatus:'单个服务连接状态及工具信息。',ContextUsageResponse:'上下文占用分类；可能产生额外token-count请求。',SdkPluginConfig:'本地插件路径配置。',
 Message:'用户、助手、系统、结果、流事件和任务通知的联合。',UserMessage:'用户输入或工具结果载体；user不必然是独立用户轮。',AssistantMessage:'助手内容与关联信息。',AssistantMessageError:'助手消息级错误枚举。',SystemMessage:'系统事件，subtype决定data含义。',ResultMessage:'执行终态；success仍要检查is_error和stop_reason。',StreamEvent:'部分流输出，不是完整回复或成功凭证。',RateLimitEvent:'额度/限流事件。',RateLimitInfo:'限流分类和窗口。',ConversationResetMessage:'会话重置通知。',TaskStartedMessage:'后台任务启动。',TaskUsage:'任务用量。',TaskProgressMessage:'后台任务进度。',TaskNotificationMessage:'后台任务完成、失败或停止。',
 ContentBlock:'文本、thinking、工具调用及结果联合。',TextBlock:'文本内容块。',ThinkingBlock:'推理文本与签名。',ToolUseBlock:'工具调用ID、名称和输入。',ToolResultBlock:'工具调用结果或错误。',
 ClaudeSDKError:'SDK异常基类。',CLINotFoundError:'找不到CLI。',CLIConnectionError:'连接建立或通信错误。',ProcessError:'子进程退出错误。',ResultError:'执行结果错误。',CLIJSONDecodeError:'输出JSON解析错误。',
 HookEvent:'Python文档支持的Hook名集合，不等同CLI/TypeScript全集。',HookCallback:'异步Hook回调。',HookContext:'Hook上下文。',HookMatcher:'匹配器、回调与超时。',HookInput:'按事件名分派的输入联合。',BaseHookInput:'Hook公共字段。',HookJSONOutput:'同步与异步结果联合。',SyncHookJSONOutput:'继续、阻止、反馈和专属输出。',HookSpecificOutput:'各事件专属输出联合。',AsyncHookJSONOutput:'异步Hook回执。',
 SandboxSettings:'沙箱总配置。',SandboxNetworkConfig:'沙箱网络配置。',SandboxIgnoreViolations:'过滤违规报告；匹配后仍然阻止相应访问，不是解除限制。',TaskOutput:'已在 CLI 2.1.277 移除；旧别名 BashOutput 也不再有效。使用 Read 读取后台任务输出文件；不要把旧 deny 条目视作仍然有效的限制。'};
const notes={
 allowed_tools:'自动允许规则，不是唯一可用工具白名单',disallowed_tools:'禁止工具或规则',permission_mode:'原生权限模式',continue_conversation:'继续最近会话',resume:'恢复指定会话',session_id:'指定新UUID，与恢复组合受fork限制',
 max_turns:'代理轮次上限',max_budget_usd:'客户端估计美元上限',model:'主模型',fallback_model:'备用模型',tools:'工具集合或预设',system_prompt:'系统提示词来源',mcp_servers:'MCP服务配置或文件',strict_mcp_config:'仅用显式MCP配置',
 cwd:'工作目录',cli_path:'CLI可执行文件',env:'叠加进程环境',extra_args:'附加CLI参数',settings:'配置文件或JSON',add_dirs:'附加目录',max_buffer_size:'stdout缓冲上限',stderr:'错误输出回调',debug_stderr:'已弃用，使用stderr',
 can_use_tool:'权限决策回调',hooks:'Hook配置',user:'POSIX执行身份，不自动修改HOME',include_partial_messages:'部分流事件',include_hook_events:'Hook生命周期事件',forward_subagent_text:'子Agent内容转发',verbatim_prompts:'按宿主已组装文本提交',
 fork_session:'恢复时使用新会话ID',resume_session_at:'包含式恢复边界',resume_drops_turn:'待丢弃的一轮输入UUID',agents:'程序化Agent定义',setting_sources:'配置来源',skills:'技能集合',sandbox:'执行隔离',plugins:'本地插件',
 max_thinking_tokens:'已弃用，使用thinking',thinking:'思考模式',effort:'思考强度',enable_file_checkpointing:'启用文件检查点',session_store:'外部历史存储',session_store_flush:'镜像刷写模式',load_timeout_ms:'存储恢复读取超时',task_budget:'API token预算',
 query:'提交输入',connect:'建立连接',disconnect:'关闭连接',receive_messages:'接收全部消息',receive_response:'接收到本轮结果',interrupt:'请求中断',rewind_files:'回滚文件，不回退对话',set_permission_mode:'修改权限模式',set_model:'修改模型',get_mcp_status:'查询MCP状态',get_context_usage:'查询上下文占用',stop_task:'停止后台任务',get_server_info:'读取初始化信息',toggle_mcp_server:'开关服务',reconnect_mcp_server:'重连服务'};
const esc=s=>String(s).replaceAll('|','\\|').replaceAll('\n',' '),inline=s=>B+esc(s)+B;
let md='# Python Agent SDK 官方接口档案\n\n生成日期：2026-11-09。来源为当日官方文档快照；本机未安装或执行 Python SDK，因此不是某个已安装 Python 包的导出验收。TypeScript 见 [SDK.md](SDK.md)。\n\n';
md+='## 范围与规则\n\n- 覆盖 Python 参考页的命名 API/类型章节、声明、参数表、成员表及工具结构；教程代码不是新增 API。\n- 工具输入/输出是 CLI 消息约定，官方明确说明它们不作为 Python 类型导出。\n- 同名项按所属对象区分；同一字段的声明/表格合并来源。跨章节引用不再定义一次。\n- '+inline('Transport')+' 是官方文档公开的低层内部接口，不应当作跨版本稳定API。\n- 外部会话存储从独立官方页补充；不得仅凭 TypeScript 名称猜测 Python 对应方法。\n\n';
md+='## 先选原生能力\n\n| 需求 | 入口 | 设计边界 |\n| --- | --- | --- |\n| 单次任务 | '+inline('query()')+' | 返回异步消息流 |\n| 常驻多轮 | '+inline('ClaudeSDKClient')+' | 负责连接、提交、接收和关闭 |\n| 继续已有上下文 | '+inline('resume / continue_conversation')+' | 指定ID与最近会话不同 |\n| 历史文件分支 | '+inline('fork_session()')+' | 包含指定记录；不是原地回退 |\n| 启动时截断恢复 | '+inline('resume + resume_session_at + fork_session')+' | '+inline('resume_drops_turn')+'校验丢弃范围，不自动撤销校验重试 |\n| 文件回滚 | '+inline('rewind_files()')+' | 不是对话回退 |\n| 自定义工具 | '+inline('tool() + create_sdk_mcp_server()')+' | 行为提示与权限分开 |\n| 外部历史存储 | '+inline('session_store')+' | 按完整有序原生记录保存/恢复 |\n\n';
md+='官方文档要求 '+inline('resume_session_at/resume_drops_turn')+' 使用 Python SDK ≥ 0.2.137，后者还需 CLI ≥ 2.1.223。Python HookEvent 不等同 TypeScript 全集；'+inline('ResultMessage.subtype == "success"')+' 也不免除 '+inline('is_error')+' 检查。来源：[Python参考]('+url+')、[存储说明](https://code.claude.com/docs/en/agent-sdk/session-storage)。\n\n';
let group;
for(const s of uniqueSections){
 if(group!==s.group){group=s.group;md+='## '+group+'\n\n';}
 md+='### '+s.name+'\n\n'+(purpose[s.name]??(s.group==='Hook Types'?'事件专用Hook结构；公共字段从基类继承。':s.group==='Tool Input/Output Types'?'原生 '+s.name+' 工具消息输入/输出约定。':'该类型的成员和签名索引。'))+'\n\n';
 md+='[官方章节]('+url+'#'+s.anchor+')；快照 '+inline(file)+' 第 '+s.line+' 行。\n\n';
 const own=[...records.values()].filter(r=>r.section===s.name);
 if(!own.length){md+='本节以联合/跨页契约描述为主，没有独立字段表。按官方章节查成员关联。\n\n';continue;}
 md+='| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |\n| --- | --- | --- | --- |\n';
 for(const r of own){const note=[r.default!==undefined?'默认：'+r.default:undefined,notes[r.name]].filter(Boolean).join('；');
  md+='| '+inline(r.name==='$type'?r.owner:r.id)+' | '+r.syntax.map(inline).join('<br>')+' | '+esc(note||({field:'类型数据成员',parameter:'调用参数',method:'可调用成员','schema-field':'工具消息结构字段',alias:'类型联合/枚举',class:'类型声明',function:'函数签名'}[r.kind]))+' | '+r.sources.map(x=>x.line).join(', ')+' |\n';}
 md+='\n';
}
md+='## 外部存储跨页补充\n\n下列名称来自独立官方存储页；该页未提供每个函数完整 Python 签名，本档案不虚构签名或本地验收。\n\n| 名称 | 用途 |\n| --- | --- |\n';
const storagePurpose={list_sessions_from_store:'枚举会话',get_session_info_from_store:'读会话元数据',get_session_messages_from_store:'读有效消息链',list_subagents_from_store:'枚举子Agent',get_subagent_messages_from_store:'读子Agent消息',rename_session_via_store:'改标题',tag_session_via_store:'改标签',delete_session_via_store:'删除历史',fork_session_via_store:'新建分支'};
for(const s of storageFunctions)md+='| '+inline(s.id)+' | '+storagePurpose[s.id]+' |\n';
md+='\n来源：[官方存储支持范围](https://code.claude.com/docs/en/agent-sdk/session-storage#supported-on)。'+inline('SessionStore')+' 必需方法为 '+inline('append/load')+'，可选方法为 '+inline('list_sessions/list_session_summaries/delete/list_subkeys')+'。'+inline('fold_session_summary')+'用于摘要折叠，'+inline('claude_agent_sdk.testing.run_session_store_conformance')+'用于适配器契约检查。TypeScript '+inline('startup()')+'没有 Python 等价入口。\n\n';
md+='| 存储成员 | 签名 / 类型 | 用途 |\n| --- | --- | --- |\n';
for(const m of storageMembers)md+='| '+inline(m.id)+' | '+inline(m.syntax)+' | '+m.purpose+' |\n';
md+='\n来源：[官方存储接口](https://code.claude.com/docs/en/agent-sdk/session-storage#the-sessionstore-interface)。'+inline('SessionStoreEntry')+'是SDK所有的原生JSON记录，不按界面消息自行裁剪；文档没有在本页穷举其全部CLI内部联合变体。\n\n';
const inventory={generated_at:new Date().toISOString(),scope:'Official Python SDK reference snapshot, not a Python package export audit',source:{url:url+'.md',file,sha256:createHash('sha256').update(source).digest('hex'),fetched_at:provenance?.fetched_at},counts:{canonical_sections:uniqueSections.length,records:records.size,tables:tables.length,table_rows:tables.reduce((n,t)=>n+t.rows.length,0),python_schema_blocks:blocks.filter(b=>b.api_declaration_or_schema).length,storage_functions:storageFunctions.length,storage_members:storageMembers.length},sections:uniqueSections,records:[...records.values()],storage_functions:storageFunctions,storage_members:storageMembers,coverage:{all_table_rows_mapped:tables.every(t=>t.rows.every(r=>[...records.values()].some(x=>x.section===t.section&&x.sources.some(s=>s.line===r.line)))),duplicate_record_ids:records.size-new Set(records.keys()).size},table_row_sources:tables};
md+='## 完整性与复现\n\n- 命名 API/类型章节：'+inventory.counts.canonical_sections+'；合并后规范项：'+inventory.counts.records+'。\n- 结构化表格：'+inventory.counts.tables+'；字段/参数/方法行：'+inventory.counts.table_rows+'；声明/结构代码块：'+inventory.counts.python_schema_blocks+'。\n- 所有已识别表格行已映射：'+inventory.coverage.all_table_rows_mapped+'；重复规范ID：'+inventory.coverage.duplicate_record_ids+'。\n- 运行 '+inline('node scripts/claude-reference-python.mjs')+' 从相同快照重建；升级先刷新来源再比较 [python-inventory.json](python-inventory.json)。\n- 快照SHA-256：'+inline(inventory.source.sha256)+'。\n';
await fs.mkdir('docs/claude-native-reference',{recursive:true});
await fs.writeFile('docs/claude-native-reference/PYTHON.md',md);
await fs.writeFile('docs/claude-native-reference/python-inventory.json',JSON.stringify(inventory,null,2)+'\n');
console.log(JSON.stringify({counts:inventory.counts,coverage:inventory.coverage}));
