import {read} from './lib-api.ts';
import {useResource} from './lib-hooks.ts';
import {t as tr,useLocale} from './lib-i18n.ts';
import {bridgeStartup} from './lib-bridge-startup.ts';
import type {StartupEvent} from './lib-agent-activity.ts';

/** Opening execution details reads a bounded startup page, independent of the output tail. */
export function BridgeStartupDetails({sessionId,events}:{sessionId:string;events:readonly StartupEvent[]}) {
  useLocale();
  const history=useResource('bridge-startup:'+sessionId,signal=>
    read('sessions.events',{session_id:sessionId,after:0,limit:200},signal));
  const summary=bridgeStartup([...(history.data??[]),...events],sessionId);
  const labels:Record<string,string>={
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
    first_output:tr('等待首个模型输出','Wait for first model output'),
  };
  const component=summary.component_mode==='reused'?tr('组件已复用','Components reused'):
    summary.component_mode==='uploaded'?tr('组件已更新','Components updated'):'';
  return <details className="stack tight">
    <summary>{tr('启动耗时','Startup timing')}{component?' · '+component:''}</summary>
    <dl className="kv">{summary.stages.map(stage=><div key={stage.id} style={{display:'contents'}}>
      <dt>{labels[stage.id]}</dt><dd>{stage.milliseconds===null?'—':`${(stage.milliseconds/1000).toFixed(2)} ${tr('秒','s')}`}</dd>
    </div>)}{summary.upload_bytes!==null&&<><dt>{tr('实际上传','Uploaded data')}</dt><dd>{(summary.upload_bytes/1024).toFixed(0)} KB</dd></>}
    {summary.runtime_reused!==null&&<><dt>{tr('运行进程','Runtime process')}</dt><dd>{summary.runtime_reused?tr('已复用','Reused'):tr('本轮启动','Started for this turn')}</dd></>}
    </dl>
    <span className="muted" style={{fontSize:12}}>{tr('— 表示没有对应记录；这些阶段不相加作为总耗时。','— means no corresponding record; stages are not summed into a total.')}</span>
  </details>;
}
