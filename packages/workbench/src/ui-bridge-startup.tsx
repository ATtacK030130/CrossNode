import {read} from './lib-api.ts';
import {useResource} from './lib-hooks.ts';
import {t as tr,useLocale} from './lib-i18n.ts';
import {sendTiming} from './lib-send-timing.ts';
import {bridgeStartup} from './lib-bridge-startup.ts';
import type {StartupEvent} from './lib-agent-activity.ts';

/** Opening execution details reads a bounded startup page, independent of the output tail. */
export function BridgeStartupDetails({sessionId,events,createdAt,firstResponseAt}:{sessionId:string;events:readonly StartupEvent[];createdAt?:string;firstResponseAt?:string}) {
  useLocale();
  const history=useResource('bridge-startup:'+sessionId,signal=>
    read('sessions.events',{session_id:sessionId,after:0,limit:200},signal));
  const summary=bridgeStartup([...(history.data??[]),...events],sessionId,{createdAt,firstResponseAt,browser:sendTiming(sessionId)});
  const labels:Record<string,string>={
    click_started:tr('点击至收到开工通知','Click to start notification'),
    click_ack:tr('点击至收到原生确认','Click to acceptance notification'),
    host_started:tr('Host 收到请求至开工通知','Host request to start'),
    host_ack:tr('Host 收到请求至原生确认','Host request to acceptance'),
    host_attempt:tr('Host 收到请求至提交标记','Host request to submission marker'),
    session_started:tr('执行记录至开工通知','Session to start'),
    session_ack:tr('执行记录至原生确认','Session to acceptance'),
    session_attempt:tr('执行记录至提交标记','Session to submission marker'),
    send_queue:tr('Host 请求排队','Host request queue'), preflight:tr('发送前检查','Submission checks'),
    admission_wait:tr('等待写入','Waiting for admission'),persist:tr('建立回合与授权','Create turn and grant'),
    projection:tr('更新会话状态','Update session state'),
    execution:tr('准备执行环境','Prepare execution environment'),
    attachment_checks:tr('检查本轮附件','Verify attachments'),
    authority:tr('核对授权与工作目录','Check authority and checkout'),
    context:tr('准备续接上下文','Prepare context'),
    runtime_wait:tr('进入运行时与等待交接','Enter runtime and wait for handoff'),
    runtime_environment:tr('身份核验内 · 运行环境（并行）','Identity · environment (parallel)'),
    runtime_bundle:tr('身份核验内 · 组件版本（并行）','Identity · bundle (parallel)'),
    overlap_messages:tr('同期 Host 忙于读取消息','Concurrent Host message reads'),
    overlap_detail:tr('同期 Host 忙于读取会话详情','Concurrent Host conversation reads'),
    overlap_lists:tr('同期 Host 忙于列表和未读统计','Concurrent Host lists and unread counts'),
    loop_active:tr('准备期间 Host 事件循环忙碌（重叠）','Host event loop active during preparation (overlap)'),
    single_publish:tr('CNS 单次发布往返','CNS single publication round trip'),
    stage_upload:tr('CNS 暂存往返','CNS stage round trip'),
    stage_commit:tr('CNS 提交往返','CNS commit round trip'),
    cns_queue:tr('其中 CNS 排队','CNS queue within requests'),
    cns_server:tr('其中 CNS 处理','CNS processing within requests'),
    worker_receipt:tr('发出发布请求至 Worker 确认','Publication to worker receipt'),
    publish_unknown:tr('发布后未收到确认','Publication unconfirmed'),
    connection:tr('连接节点','Connect node'),components:tr('准备组件','Prepare components'),
    runtime_identity:tr('检查运行配置','Check runtime configuration'),previous_runtime:tr('核对/清理上次运行','Check or clean up previous runtime'),
    previous_runtime_check:tr('核对上次运行状态','Check previous runtime state'),
    previous_runtime_close:tr('关闭上一运行进程','Close previous runtime process'),
    tunnel:tr('连接工具隧道','Connect tool tunnel'),file_channel:tr('打开文件通道','Open file channel'),
    runtime_directory:tr('准备运行目录','Prepare runtime directory'),bootstrap:tr('写入启动配置','Write startup configuration'),
    remote_preparation:tr('组件就绪后的准备等待','Preparation wait after components'),
    worker_start:tr('打开运行通道','Open runtime channel'),worker_handshake:tr('等待运行进程就绪','Wait for runtime process'),
    turn_files:tr('本轮配置与授权','Turn configuration'),agent:tr('启动 Agent','Start agent'),
    fork:tr('准备会话分支','Prepare conversation branch'),
    restore:tr('恢复上下文','Restore context'),submission:tr('提交消息','Submit message'),
    first_output:tr('等待首次 Agent 活动','Wait for first agent activity'),
    storage:tr('浏览器保存发送记录','Save send receipt'),receipt:tr('发送至服务端回执','Send to Host receipt'),
    text_received:tr('发送至收到首段流式正文','Send to first streamed text'),
    rendered:tr('发送至对话正文更新','Send to first chat text update'),host_text:tr('会话创建至首段正文','Session creation to first text'),
    queued:tr('等待调度','Scheduler queue'),maintenance:tr('等待 MCP 维护','Wait for MCP maintenance'),
    prewarm_wait:tr('等待预热进程交接','Wait for prewarm worker'),unused_prewarm:tr('关闭未采用的预热进程','Close unused prewarm worker'),
    mcp_maintenance:tr('等待已有 MCP 操作完成','Wait for current MCP operation'),
    reconnect:tr('首次重连通知至切换 HTTPS','First retry notice to HTTPS fallback'),
    https_text:tr('切换 HTTPS 至首段正文','HTTPS fallback to first text'),
    handoff:tr('预热交接检查','Prewarm handoff'),bridge:tr('建立本轮工具连接','Activate tool bridge'),
    snapshot:tr('检查本机配置','Check local settings'),config_read:tr('读取 Codex 配置','Codex config/read'),
    requirements:tr('读取 Codex 配置要求','Codex configRequirements/read'),permission:tr('确认原生权限','Confirm native permissions'),
    initialize:tr('Codex 初始化握手','Codex initialize'),thread_start:tr('新建 Codex 会话','Codex thread/start'),
    thread_fork:tr('创建 Codex 分支','Codex thread/fork'),
    thread_resume:tr('恢复 Codex 主会话','Codex thread/resume'),child_threads:tr('查询历史子代理','Codex thread/list'),
    catalog:tr('同步 MCP 工具目录','MCP catalog refresh'),worker_to_input:tr('Worker 接收至提交','Worker admission to submission'),
    native_ack:tr('提交至原生确认','Submission to native acknowledgement'),ack_text:tr('原生确认至首段正文','Acknowledgement to first text'),
  };
  const component=summary.component_mode==='reused'?tr('组件已复用','Components reused'):
    summary.component_mode==='uploaded'?tr('组件已更新','Components updated'):'';
  const cli=summary.cli==='resident'?tr('常驻复用','Resident'):summary.cli==='prewarmed'?tr('预热接管','Prewarmed'):tr('本轮启动','Cold start');
  const catalog:Record<string,string>={unchanged:tr('无变化','Unchanged'),refreshed:tr('已刷新','Refreshed'),
    no_client:tr('无客户端','No client'),inactive:tr('未启用','Inactive'),timeout:tr('等待超时','Timed out')};
  const format=(ms:number)=>ms<1000?`${ms} ms`:`${(ms/1000).toFixed(2)} ${tr('秒','s')}`;
  const stages=[...summary.observed,...summary.details,...summary.stages].filter(stage=>stage.milliseconds!==null);
  const reference = (id:string) => ['host_text','ack_text','https_text','first_output','rendered','text_received'].includes(id);
  const primary = summary.primary;
  const highlight=stages.find(stage=>stage.id===summary.highlight);
  const status=(id:string)=>id==='catalog'&&summary.catalog?catalog[summary.catalog]:
    summary.failed.some(stage=>stage===id)?tr('未成功','Failed'):'';
  return <details className="stack tight">
    <summary>{tr('启动耗时','Startup timing')}{primary ? ` · ${labels[primary.id]} ${format(primary.milliseconds)}` : ''}{highlight ? ` · ${labels[highlight.id]} ${format(highlight.milliseconds!)} ${status(highlight.id)}` : component?' · '+component:''}</summary>
    <dl className="kv">
    {summary.cli&&<><dt>{tr('原生 CLI','Native CLI')}</dt><dd>{cli}{summary.resumed?tr(' · 已恢复会话',' · Session resumed'):''}</dd></>}
    {summary.threadStandby&&<><dt>{tr('Codex 原生线程','Codex native thread')}</dt><dd>{summary.threadStandby==='resume'
      ?tr('预先恢复并接管','Resumed in advance'):tr('预先创建并接管','Created in advance')}</dd></>}
    {(summary.retries > 0 || summary.httpsFallback) && <><dt>{tr('Codex 连接','Codex connection')}</dt><dd>
      {[
        summary.retries ? tr('收到 {0} 次重连通知','{0} retry notices',{0:summary.retries}) : '',
        summary.httpsFallback ? tr('已切换到 HTTPS','Switched to HTTPS') : '',
      ].filter(Boolean).join(' · ')}
    </dd></>}
    {stages.filter(stage=>!reference(stage.id)).map(stage=><div key={stage.id} style={{display:'contents'}}>
      <dt>{labels[stage.id]}</dt><dd>{format(stage.milliseconds!)} {status(stage.id)}</dd>
    </div>)}{summary.upload_bytes!==null&&<><dt>{tr('实际上传','Uploaded data')}</dt><dd>{(summary.upload_bytes/1024).toFixed(0)} KB</dd></>}
    {!!summary.imageRefs && !!summary.imageBytesSaved && <><dt>{tr('图片复用','Reused images')}</dt>
      <dd>{tr('{0} 张，少传 {1} KB','{0} images, {1} KB saved',{0:summary.imageRefs,1:(summary.imageBytesSaved/1024).toFixed(1)})}</dd></>}
    {summary.runtime_reused!==null&&<><dt>Worker</dt><dd>{summary.runtime_reused?tr('已复用','Reused'):tr('本轮启动','Started for this turn')}</dd></>}
    </dl>
    {summary.buffered && <small>{tr('界面收到通知的耗时包含事件补同步。','Notification timings include event catch-up.')}</small>}
    {primary?.id.endsWith('_attempt') && <small>{tr('仅观察到提交标记，尚无独立的原生接收回执。','A submission marker does not confirm native acceptance.')}</small>}
    {stages.some(stage=>reference(stage.id)) && <details>
      <summary>{tr('后续活动与正文（不计入启动）','Activity and text (excluded from startup)')}</summary>
      <dl className="kv">{stages.filter(stage=>reference(stage.id)).map(stage=><div key={stage.id} style={{display:'contents'}}>
        <dt>{labels[stage.id]}</dt><dd>{format(stage.milliseconds!)}</dd>
      </div>)}</dl>
    </details>}
    <span className="muted" style={{fontSize:12}}>{tr('只显示有记录的阶段。部分耗时重叠，请勿相加。','Only recorded stages are shown. Timings overlap and should not be summed.')}</span>
  </details>;
}
