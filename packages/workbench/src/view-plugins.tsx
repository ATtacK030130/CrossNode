import { useState } from 'react';
import type { PluginMarketEntry } from '../../client/src/types.ts';
import { mutate, read, type Data, type Procedure } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { useOnChange } from './lib-hooks2.ts';
import { t, useLocale } from './lib-i18n.ts';
import { pluginsPaused, resumePlugins } from './lib-plugin-safety.ts';
import { PluginIcon, pluginErrors, pluginsVersion, syncPlugins } from './lib-plugins.tsx';
import { useStore } from './lib-store.ts';
import { hasUnsent } from './lib-unsent.ts';
import { Button, Empty, ErrorNote, Field, Loading, Notice, Pill, Tabs, useAction } from './ui-kit.tsx';
import { PluginMarketPanel } from './ui-plugin-market.tsx';

type Plugin = Data<'plugins.list'>[number];

/** A page's network policy is fixed when it loads, and one loaded without plugins keeps them off the network. */
const lacksNetwork = (plugin: Plugin) => plugin.enabled && !!plugin.client &&
  !document.querySelector('meta[name="crossnode-plugins"]');

export function PluginsView() {
  useLocale();
  const plugins = useResource('plugins', (signal) => read('plugins.list', {}, signal));
  const version = useStore(pluginsVersion);
  const pageErrors = useStore(pluginErrors);
  useOnChange(() => plugins.reload(), [version]);
  const [tab, setTab] = useState<'installed' | 'market'>('installed');
  const [marketCount, setMarketCount] = useState<number | undefined>(undefined);
  const [source, setSource] = useState('');
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  // The switch moves on click; starting a plugin can take seconds, and the list follows after that.
  const [switched, setSwitched] = useState<{ id: string; on: boolean } | null>(null);
  useOnChange(() => setSwitched(null), [plugins.data]);
  const action = useAction();
  const run = async (key: string, work: () => Promise<Plugin | { removed: true }>, success?: string) => {
    const result = await action.run(key, work, success);
    // The first plugin: reload for the user, unless that would lose something they entered.
    if (result && 'client' in result && lacksNetwork(result) && !pluginsPaused() && !hasUnsent()) {
      location.reload();
      return result;
    }
    plugins.reload();
    void syncPlugins();
    return result;
  };
  const change = <M extends Extract<Procedure, `plugins.${string}`>>(method: M, plugin: Plugin, label: string, extra = {}) =>
    run(`${method}:${plugin.id}`, () => mutate(method, { id: plugin.id, ...extra } as never, label + plugin.name) as Promise<Plugin | { removed: true }>);
  const installFromMarket = async (plugin: PluginMarketEntry) => {
    await run(
      `market-install:${plugin.id}`,
      () => mutate('plugins.install', { source: plugin.install_source }, t('安装插件 ', 'Install plugin ') + plugin.name),
      t('插件已安装', 'Plugin installed'),
    );
  };
  const toggle = async (plugin: Plugin) => {
    const enabled = !plugin.enabled;
    setSwitched({ id: plugin.id, on: enabled });
    const label = enabled ? t('启用插件 ', 'Turn on plugin ') : t('停用插件 ', 'Turn off plugin ');
    const done = await run(`plugins.set_enabled:${plugin.id}`, () => mutate('plugins.set_enabled', { id: plugin.id, enabled }, label + plugin.name));
    if (!done) setSwitched(null);
  };
  const busy = !!action.busy;
  // Left for a plugin turned on in another window, or when something here is not sent yet.
  const needsReload = !!plugins.data?.some(lacksNetwork);

  return (
    <div className="page plugins-page">
      <header className="page-head">
        <div className="titles">
          <h1 className="h1">{t('插件', 'Plugins')}</h1>
          <p className="lede">{t(
            '插件可以加页面、面板、命令，也可以改 Crossnode 的任何地方。它们能做 Crossnode 能做的所有事，请只安装信得过的。',
            'Plugins can add pages, panels and commands, or change anything in Crossnode. They can do everything Crossnode can, so install only ones you trust.',
          )}</p>
        </div>
        <Button variant="quiet" icon="plus" aria-expanded={creating} onClick={() => { setTab('installed'); setCreating((open) => !open); }}>
          {t('新建插件', 'New plugin')}
        </Button>
      </header>
      <Tabs
        label={t('插件分区', 'Plugin sections')}
        value={tab}
        onChange={(next) => setTab(next === 'market' ? 'market' : 'installed')}
        items={[
          { id: 'installed', label: t('已安装', 'Installed'), count: plugins.data?.length },
          { id: 'market', label: t('插件市场', 'Marketplace'), count: marketCount },
        ]}
      />
      <div className="stack">
        {pluginsPaused() ? <Notice tone="wait" title={t('插件的界面部分已暂停', 'Plugin interfaces are paused')}
          action={<Button small onClick={() => { resumePlugins(); location.reload(); }}>{t('恢复并刷新', 'Resume and reload')}</Button>}>
          {t('上次加载插件时页面出了问题。可以先停用或修好出错的插件，再恢复。', 'The page had trouble while loading plugins. Turn off or fix the faulty one, then resume.')}
        </Notice> : needsReload ? <Notice tone="wait" title={t('刷新一次，插件才能访问网络', 'Reload once so plugins can use the network')}
          action={<Button small onClick={() => location.reload()}>{t('刷新', 'Reload')}</Button>}>
          {hasUnsent() ? t('你还有没提交的内容，例如填了一半的回答或没传完的附件，刷新后会丢失，所以没有自动刷新。',
            'Something you entered is not sent yet, such as a half-finished answer or an upload. Reloading would lose it, so the page did not reload by itself.') : null}
        </Notice> : null}
        <ErrorNote error={action.error} onDismiss={action.clear} />
        {tab === 'market' ? (
          <PluginMarketPanel
            installed={plugins.data ?? []}
            busy={busy}
            activeAction={action.busy}
            onInstall={installFromMarket}
            onUpdate={async (plugin) => { await change('plugins.update', plugin, t('更新插件 ', 'Update plugin ')); }}
            onOpenInstalled={() => setTab('installed')}
            onCountChange={setMarketCount}
          />
        ) : <>
        {creating ? <CreatePlugin busy={busy} onClose={() => setCreating(false)} onCreate={async (input) => {
          const created = await run('create', () => mutate('plugins.create', input, t('新建插件 ', 'Create plugin ') + input.id));
          if (created) setCreating(false);
        }} /> : null}
        <form className="plugin-install" onSubmit={(event) => {
          event.preventDefault();
          void run('install', () => mutate('plugins.install', { source: source.trim() }, t('安装插件', 'Install plugin')), t('插件已安装', 'Plugin installed'))
            .then((installed) => { if (installed) setSource(''); });
        }}>
          <input className="input" value={source} onChange={(event) => setSource(event.target.value)} autoComplete="off" spellCheck={false}
            aria-label={t('插件地址', 'Plugin address')}
            placeholder={t('Git 地址、GitHub 的 owner/repo（可带子目录），或本机文件夹的完整路径', 'Git address, GitHub owner/repo (with optional subdir), or the full path of a local folder')} />
          <Button type="submit" variant="primary" icon="download" busy={action.busy === 'install'} disabled={busy || !source.trim()}
            title={source.trim() ? undefined : t('先填写插件地址', 'Enter a plugin address first')}>{t('安装', 'Install')}</Button>
        </form>
        <ErrorNote error={plugins.error} onRetry={plugins.reload} />
        {!plugins.data ? plugins.error ? null : <Loading label={t('读取插件', 'Loading plugins')} />
          : !plugins.data.length ? <Empty title={t('还没有插件', 'No plugins yet')}>
            {t('填地址安装别人的插件，或新建一个。新建的文件夹里有完整说明，可以直接让 Agent 按你的想法改。',
              'Install one from an address, or create your own. A new plugin folder includes the full guide, so an Agent can build your idea from it.')}
          </Empty> : <ul className="plugin-list">
            {plugins.data.map((plugin) => {
              const error = plugin.error ?? pageErrors[plugin.id] ?? null;
              const working = (method: string) => action.busy === `${method}:${plugin.id}`;
              const on = switched?.id === plugin.id ? switched.on : plugin.enabled;
              return <li key={plugin.id} className="panel plugin-row" data-plugin={plugin.id} data-off={on ? undefined : ''}>
                <PluginIcon size={20} />
                <div className="plugin-row-body">
                  <div className="plugin-row-title">
                    <b>{plugin.name}</b>
                    {plugin.version ? <span className="plugin-row-meta">{plugin.version}</span> : null}
                    {error ? <Pill tone="bad">{t('出错', 'Error')}</Pill>
                      : on && plugin.host === 'starting' ? <Pill tone="muted">{t('启动中', 'Starting')}</Pill> : null}
                  </div>
                  {plugin.description ? <p>{plugin.description}</p> : null}
                  <p className="plugin-row-meta" title={plugin.path}>
                    {[plugin.author, plugin.source, plugin.commit?.slice(0, 7)].filter(Boolean).join(' · ')}
                    {plugin.homepage && /^https?:\/\//.test(plugin.homepage)
                      ? <> · <a href={plugin.homepage} target="_blank" rel="noreferrer">{t('主页', 'Homepage')}</a></> : null}
                  </p>
                  {error ? <pre className="plugin-row-error">{error}</pre> : null}
                  {removing === plugin.id ? <div className="plugin-row-confirm" role="group" aria-label={t('确认卸载', 'Confirm removal')}>
                    <span>{plugin.kind === 'folder'
                      ? t('卸载后，你的插件文件夹会保留。', 'Your plugin folder stays where it is.')
                      : t('会删除下载的插件文件，插件保存的数据会保留。', 'The downloaded files are deleted; data the plugin saved is kept.')}</span>
                    <Button small variant="danger" disabled={busy} onClick={() => { setRemoving(null); change('plugins.remove', plugin, t('卸载插件 ', 'Remove plugin ')); }}>{t('卸载', 'Remove')}</Button>
                    <Button small variant="quiet" onClick={() => setRemoving(null)}>{t('取消', 'Cancel')}</Button>
                  </div> : null}
                </div>
                <div className="plugin-row-actions">
                  {plugin.enabled ? plugin.kind === 'git'
                    ? <Button small variant="quiet" icon="download" iconOnly title={t('更新', 'Update')} busy={working('plugins.update')} disabled={busy}
                      onClick={() => change('plugins.update', plugin, t('更新插件 ', 'Update plugin '))}>{t('更新 ', 'Update ') + plugin.name}</Button>
                    : <Button small variant="quiet" icon="refresh" iconOnly title={t('重新加载', 'Reload')} busy={working('plugins.reload')} disabled={busy}
                      onClick={() => change('plugins.reload', plugin, t('重新加载插件 ', 'Reload plugin '))}>{t('重新加载 ', 'Reload ') + plugin.name}</Button> : null}
                  <Button small variant="quiet" icon="trash" iconOnly title={t('卸载', 'Remove')} busy={working('plugins.remove')} disabled={busy}
                    onClick={() => setRemoving(plugin.id)}>{t('卸载 ', 'Remove ') + plugin.name}</Button>
                  <button type="button" role="switch" className="memory-switch" aria-checked={on} aria-label={plugin.name}
                    title={on ? t('停用', 'Turn off') : t('启用', 'Turn on')} disabled={busy} onClick={() => void toggle(plugin)}>
                    <span className="memory-switch-thumb" aria-hidden="true" />
                  </button>
                </div>
              </li>;
            })}
          </ul>}
        </>}
      </div>
    </div>
  );
}

function CreatePlugin({ busy, onCreate, onClose }: {
  busy: boolean; onCreate: (input: { id: string; name?: string; directory?: string }) => Promise<void>; onClose: () => void;
}) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState('');
  const valid = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
  return <form className="panel pad stack" onSubmit={(event) => {
    event.preventDefault();
    void onCreate({ id, ...(name.trim() ? { name: name.trim() } : {}), ...(directory.trim() ? { directory: directory.trim() } : {}) });
  }}>
    <Field label="id" hint={t('小写字母、数字、- 和 _，也是文件夹名。', 'Lowercase letters, digits, - and _. Also the folder name.')}>
      <input className="input" value={id} onChange={(event) => setId(event.target.value)} placeholder="my-plugin" autoFocus autoComplete="off" spellCheck={false} />
    </Field>
    <Field label={t('名称（可选）', 'Name (optional)')}>
      <input className="input" value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" />
    </Field>
    <Field label={t('放在哪个文件夹下（可选）', 'Parent folder (optional)')} hint={t('不填就放在用户目录的 CrossnodePlugins 里。', 'Defaults to CrossnodePlugins in your home folder.')}>
      <input className="input" value={directory} onChange={(event) => setDirectory(event.target.value)} autoComplete="off" spellCheck={false} />
    </Field>
    <div className="row">
      <Button type="submit" variant="primary" disabled={busy || !valid} title={valid ? undefined : t('先填写有效的 id', 'Enter a valid id first')}>{t('新建', 'Create')}</Button>
      <Button variant="quiet" onClick={onClose}>{t('取消', 'Cancel')}</Button>
    </div>
  </form>;
}
