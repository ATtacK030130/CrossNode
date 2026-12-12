import { useEffect } from 'react';
import { client, mutate, read, type Data } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t, useLocale } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, useAction } from './ui-kit.tsx';
import { MenuButton } from './ui-menu.tsx';

type Network = Data<'agent_profiles.codex_network.get'>;
type Probe = NonNullable<Network['result']>['standard'];

function ProbeResult({ name, probe }: { name: string; probe: Probe }) {
  return <div className="codex-network-probe">
    <strong>{name}</strong>
    {probe ? <>
      <span data-ok={probe.http}>HTTPS {probe.http ? t('可达','OK') : t('失败','failed')}</span>
      <span data-ok={probe.websocket}>WebSocket {probe.websocket
        ? probe.ms === null ? t('已连接','connected') : probe.ms + ' ms'
        : t('失败','failed')}</span>
    </> : <span>{t('无检测结果','No result')}</span>}
  </div>;
}

export function CodexNetworkSettings({ id, revision }: { id:string; revision:number }) {
  useLocale();
  const action = useAction();
  const { data, loading, error, reload } = useResource('codex-network:'+id+':'+revision,
    signal=>read('agent_profiles.codex_network.get',{id},signal));
  useEffect(()=>{
    if (!data?.checking || loading || error) return;
    const timer = setTimeout(reload, 900);
    return ()=>clearTimeout(timer);
  },[data?.checking,loading,error,reload]);
  // Read the Host's cached result only while this inspector is open.
  useVisiblePoll(() => { if (data?.supported && !data.checking && !action.busy) reload(); },60_000);
  if (data && !data.supported) return null;
  if (!data) return error ? <ErrorNote error={error} onRetry={reload}/> : null;
  const linux=data.location==='linux',remoteWindows=data.location==='windows';
  const modes: Network['mode'][]=linux?['auto','default']:['auto','default','system'];
  const labels = {
    auto: t('自动选择','Automatic'),
    default: t('跟随 Codex 默认设置','Codex defaults'),
    system: remoteWindows?t('使用节点系统代理','Node system proxy'):t('使用系统代理','System proxy'),
  };
  const save = (mode: Network['mode']) => {
    if (data.mode === mode) return;
    void action.run('save',()=>mutate('agent_profiles.codex_network.set',
      {id, expected_revision:revision, network_revision:data.revision, mode},
      t('设置 Codex 连接策略','Set Codex connection policy')),
      t('已保存，下次启动 Codex 进程时生效','Saved for the next Codex process')).then(reload);
  };
  const check = () => void action.run('check',()=>client.call('agent_profiles.codex_network.check',
    {id,expected_revision:revision})).then(reload);
  const heading = linux||remoteWindows?t('Codex 节点连接策略','Codex node connection'):t('Codex 连接策略','Codex connection');
  return <section className="agents-defaults codex-network" aria-label={heading}>
    <header className="agents-defaults-head">
      <span className="agents-defaults-title"><Icon name="globe" size={14}/>{heading}</span>
      <Button small busy={!!data.checking || action.busy==='check'} disabled={!!action.busy || loading}
        onClick={check}>{data.checking ? t('正在检测','Checking') : t('检测网络','Check network')}</Button>
    </header>
    <div className="codex-network-row">
      <MenuButton className="agents-spec-trigger" title={heading}
        label={<span className="agents-spec-value">{labels[data.mode]}</span>}
        disabled={!!action.busy || loading} busy={action.busy==='save'}
        sections={[{id:'route',items: modes.map(mode=>({
          id:mode, label:labels[mode], checked:data.mode===mode, onSelect:()=>save(mode),
          description:mode==='auto' ? (linux ? t('优先保留已成功切换至 HTTPS 的进程','Prefer a process that successfully switched to HTTPS') :
            t('默认握手失败且系统代理可用时切换','Switch if the default handshake fails and the system proxy works'))
            : mode==='default' ? t('保留原生网络配置','Keep native network settings')
            : t('使用 Windows 系统代理设置','Use Windows system proxy settings'),
        }))}]}/>
      <span className="agents-defaults-note" role="status">
        {t('下次启动','Next launch')} · {data.effective==='system' ? t('系统代理','System proxy') : t('Codex 默认','Codex defaults')}
      </span>
    </div>
    {data.result && <div className="codex-network-results">
      <ProbeResult name={t('Codex 默认','Codex defaults')} probe={data.result.standard}/>
      {!linux && (data.result.system || !data.result.standard?.websocket) &&
        <ProbeResult name={t('系统代理','System proxy')} probe={data.result.system}/>}
    </div>}
    <span className="agents-defaults-note">
      {data.result ? new Date(data.result.checked_at).toLocaleString()+' · ' : ''}
      {linux?t('检测在节点运行，保留节点原生网络设置。','Checks run on the node and preserve its native network settings.'):remoteWindows?t('仅使用执行节点的网络设置。','Uses the execution node’s settings only.'):null}
      {t('只检测连接，不发送模型消息。当前任务继续使用原连接。','Checks connectivity without a model message. Running tasks keep their connection.')}
    </span>
    {(action.error || error) && <ErrorNote error={action.error ?? error} onRetry={()=>{action.clear();reload();}}/>}
  </section>;
}
