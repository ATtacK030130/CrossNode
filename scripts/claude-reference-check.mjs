import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

const dir=path.resolve('docs/claude-native-reference');
const load=async name=>JSON.parse(await fs.readFile(path.join(dir,name),'utf8'));
const cli=await load('cli-inventory.json'),sdk=await load('sdk-inventory.json'),python=await load('python-inventory.json'),config=await load('config-inventory.json'),sources=await load('sources.json');
const errors=[];
const unique=(label,keys)=>{if(keys.some(k=>!k))errors.push(label+': missing ID');const seen=new Set();for(const k of keys){if(seen.has(k))errors.push(label+': duplicate '+k);seen.add(k);}return keys.length;};
const totals={};
totals.cli_commands=unique('CLI commands',cli.commands.map(x=>x.id));
totals.cli_root_flags=unique('CLI root flags',cli.root_flags.map(x=>x.id));
totals.cli_scoped_flags=0;
for(const c of cli.commands){
 totals.cli_scoped_flags+=unique('CLI flags '+c.id,(c.options??[]).map(x=>x.id));
 for(const opt of c.options??[])for(const alias of opt.aliases??[])if(!/^--[a-zA-Z][\w-]*$|^-[a-zA-Z?]$/.test(alias))errors.push('Invalid flag alias '+c.id+' '+alias);
}
for(const name of ['slash_commands','keybinding_actions','keybinding_contexts'])totals['cli_'+name]=unique(name,cli[name].map(x=>x.id??x.name));
totals.sdk_definitions=unique('SDK definitions',sdk.definitions.map(x=>x.id));
totals.sdk_exported=sdk.definitions.filter(x=>x.exported).length;
totals.sdk_exported_members=sdk.definitions.filter(x=>x.exported).reduce((n,d)=>n+d.members.length,0);
totals.sdk_dependency_members=sdk.definitions.filter(x=>!x.exported).reduce((n,d)=>n+d.members.length,0);
const defined=new Set(sdk.definitions.map(x=>x.id));
for(const e of sdk.entrypoints){unique('SDK entry '+e.entry,e.exports.map(x=>x.name));for(const d of e.exports)if(!defined.has(d.definition))errors.push('Missing SDK definition '+d.definition);}
for(const f of sdk.source_files){const bytes=await fs.readFile(path.join('node_modules/@anthropic-ai/claude-agent-sdk',f.file));if(createHash('sha256').update(bytes).digest('hex')!==f.sha256)errors.push('SDK source changed '+f.file);}
totals.python_records=unique('Python',python.records.map(x=>x.id));
if(!python.coverage?.all_table_rows_mapped)errors.push('Unmapped Python table rows');
totals.config_entries=unique('Configuration',config.entries.map(x=>x.id));
totals.config_examples=config.entries.filter(x=>x.kind==='example_member').length;
const requiredFlags=['--resume','--fork-session','--resume-session-at','--resume-drops-turn','--permission-mode','--mcp-config','--input-format','--output-format'];
for(const flag of requiredFlags)if(!cli.root_flags.some(x=>x.id===flag))errors.push('Required root flag absent '+flag);
for(const symbol of ['query','startup','prewarm','forkSession','getSessionMessages','Options','Query','SessionStore','SDKMessage'])if(!sdk.definitions.some(x=>x.name===symbol&&x.exported))errors.push('Required SDK symbol absent '+symbol);
for(const field of ['resume','forkSession','resumeSessionAt','resumeDropsTurn'])if(!sdk.definitions.find(x=>x.name==='Options')?.members.some(x=>x.path===field))errors.push('Required Options field absent '+field);
const localFiles=['../CLAUDE_NATIVE_INTERFACES.md','CLI.md','SDK.md','SDK-INVENTORY.md','PYTHON.md','CONFIGURATION.md','SOURCES.md'];
const broken=[];
for(const name of localFiles){
 const file=path.resolve(dir,name),text=await fs.readFile(file,'utf8');
 const explicitIds=[...text.matchAll(/<a id="([^"]+)"/g)].map(x=>x[1]);
 unique('Markdown anchors '+name,explicitIds);
 if(name==='SDK-INVENTORY.md'){
  const ids=new Set(explicitIds);
  for(const ref of text.matchAll(/\]\(#(sdk-[^)]+)\)/g))if(!ids.has(ref[1]))errors.push('Missing SDK anchor '+ref[1]);
 }
 for(const m of text.matchAll(/(?<!!)\[[^\]\n]*\]\(([^)\s]+)\)/g)){
  const href=m[1];if(/^(https?:|#|mailto:|data:)/.test(href))continue;
  const target=href.split('#')[0];if(!/\.(md|json|mjs)(:\d+)?$/.test(target))continue;
  const resolved=path.resolve(path.dirname(file),decodeURIComponent(target).replace(/:\d+$/,''));
  if(resolved===path.join(dir,'COVERAGE.md'))continue;
  try{await fs.access(resolved);}catch{broken.push({from:name,target:href});}
 }
}
if(broken.length)errors.push(...broken.map(x=>'Broken local link '+x.from+' '+x.target));
const report={checked_at:new Date().toISOString(),scope:'fixed official snapshots and installed declaration/help inventories',passed:errors.length===0,totals,cli_counts:cli.counts,sdk_counts:sdk.counts,python_counts:python.counts,config_counts:config.counts,source_pages:sources.unique_pages,captured_pages:sources.captured_pages,source_unavailable:sources.pages.filter(x=>x.status==='unavailable'),help_limitations:cli.help_failures,sdk_documentation_differences:sdk.documentation_check?.differences,errors};
const md=['# 覆盖检查与版本差异','','[返回主档案](../CLAUDE_NATIVE_INTERFACES.md)','','本报告由 node scripts/claude-reference-check.mjs 从最终清单生成。它验证集合唯一性、来源哈希、关键易漏接口、表格映射及本地链接；不声称对未公开接口或未来版本完成证明。','','## 本次结果','','- 检查通过：'+report.passed,'- 官方目录唯一页面：'+sources.unique_pages+'；实际Markdown快照：'+sources.captured_pages+'。','- 其余页面为周报导航与Claude Tag独立产品入口，分类见 sources.json。','- 本机 CLI：'+cli.cli_version+'；固定 SDK：'+sdk.version+'；Python为官方文档快照。','','| 类别 | 数量 |','| --- | ---: |'];
for(const [k,v] of Object.entries(totals))md.push('| '+k+' | '+v+' |');
md.push('','配置示例字段单独计数，不能当作与正式schema同级的API。SDK成员包含嵌套对象、重载与联合分支，不是独立可调用函数数。Root flags在不同子命令作用域可重名，按作用域分别定义；别名不重复计作能力。','','## 完整性的具体口径','','- CLI：官方参数表＋本机根与子命令帮助＋官方交互命令、键位目录。文档公开但当前平台帮助失败的入口保留，不以失败删除。','- TypeScript：package.json所有导出入口、公开声明及本包依赖形状。第三方和标准库类型只保留引用，非导出形状不冒充公共方法。','- Python：官方参考页的API章节、声明及表格，另加存储专页函数；不是未安装Python包的全导出审计。','- 配置：核心规范页的设置／变量／工具／Hook及扩展表、限定成员。每张表的纳入或排除理由在config-inventory.json中；其它官方页面作为导航，不把整个产品说明当接口。','','## 版本差异','','固定SDK与当前文档的差异由生成器保存，以下差异不自动解释成不可用或已支持：','');
for(const [group,data] of Object.entries(report.sdk_documentation_differences??{}))md.push('- '+group+'：仅官方网页 '+JSON.stringify(data.only_in_docs??[])+'；仅当前安装包 '+JSON.stringify(data.only_in_package??[])+'。');
md.push('','本机帮助的不可验证入口见 cli-inventory.json 的 help_failures；运行文件有导出但公开类型未声明的项，见 SDK.md 中的内部／未稳定清单。Windows帮助不代表Linux实际支持情况，云端2.1.311验收也不代表2.1.316所有接口都已测试。','','## 更新步骤','','1. 先保存现有清单，确定新的核对日期与CLI／SDK目标版本；脚本当前快照路径固定为20261109，更新时同步调整，不能让新数据冒用旧日期。','2. 获取官方llms目录及参考页快照：node scripts/claude-reference-sources.mjs；不采集账号、认证值或用户会话。','3. 分别运行CLI、SDK、Python、配置枚举脚本。CLI帮助采集命令见CLI.md；只运行--help。','4. 运行 node scripts/claude-reference-index.mjs，再运行 node scripts/claude-reference-check.mjs。','5. 比较新增、删除、类型和默认值变化；对目标功能做隔离验证后才能修改Crossnode。更新本档案不等于升级CLI／SDK。','','## 校验错误','','~~~json',JSON.stringify(errors,null,2),'~~~','');
await fs.writeFile(path.join(dir,'COVERAGE.md'),md.join('\n'));
await fs.writeFile(path.join(dir,'coverage.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({passed:report.passed,totals,errors}));
if(errors.length)process.exitCode=1;
