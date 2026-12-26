import * as React from 'react';
import { Component, createElement, useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import type { PluginInfo } from '../../client/src/types.ts';
import { client, read, type Procedure } from './lib-api.ts';
import { href, navigate, readRoute, type Route } from './lib-hooks.ts';
import { getLocale, t, useLocale } from './lib-i18n.ts';
import { beginPlugins } from './lib-plugin-safety.ts';
import { createStore, toast, useStore } from './lib-store.ts';
import { Icon, isIconName } from './ui-icons.tsx';
import * as ui from './ui-kit.tsx';
import { ProviderMark } from './ui-provider-mark.tsx';
import './styles-plugins.css';

/**
 * Page side of plugins: loads each enabled plugin's client.js into this page and keeps what it
 * adds. The API is documented in docs/PLUGINS.md, which every new plugin also gets as its README.
 */
export type PluginItem = {
  /** `<plugin>:<id>`, unique across plugins. */
  key: string;
  plugin: string;
  title: string;
  icon?: string;
  /** Titlebar items only: how wide the popover is, in pixels. */
  width?: number;
  /** One of the two: a React component, or a function that fills an element itself. */
  render?: ComponentType<Record<string, unknown>>;
  mount?: (element: HTMLElement, props: Record<string, unknown>) => unknown;
};
export type PluginComposer = {
  projectId: string | null;
  conversationId: string | null;
  getText: () => string;
  setText: (text: string) => void;
  insertText: (text: string) => void;
  send: () => void;
};
export type PluginCommand = {
  plugin: string;
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
  run: (argument: string, composer: PluginComposer) => unknown;
};
type Slots = { pages: PluginItem[]; panels: PluginItem[]; titlebar: PluginItem[]; composer: PluginItem[]; commands: PluginCommand[] };
type PageEvent = { source: 'system' | 'project'; project_id?: string; sequence: number; kind: string; payload: unknown };
type Listener = (kind: string, event: PageEvent) => void;
type Run = { info: PluginInfo; active: boolean; disposers: Array<() => unknown>; listeners: Set<Listener> };

const slots = createStore<Slots>({ pages: [], panels: [], titlebar: [], composer: [], commands: [] });
export const usePluginSlots = () => useStore(slots);
/** Errors from this page, by plugin. Host errors come with `plugins.list`. */
export const pluginErrors = createStore<Record<string, string>>({});
/** Moves whenever the plugin list should be read again. */
export const pluginsVersion = createStore(0);
/** False until the first round of plugins has loaded, so an unknown page can say "loading". */
const pluginsReady = createStore(false);

const runs = new Map<string, Run>();
let started = false;
let permitted = false;
let queue: Promise<void> = Promise.resolve();

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
function report(plugin: string, error: unknown) {
  console.error(`[plugin ${plugin}]`, error);
  pluginErrors.set({ ...pluginErrors.get(), [plugin]: describe(error) });
}
function clearError(plugin: string) {
  const { [plugin]: removed, ...rest } = pluginErrors.get();
  if (removed !== undefined) pluginErrors.set(rest);
}

/** Called once by the real app entry, after the first render. */
export function startPlugins() {
  started = true;
  return syncPlugins();
}
/** Makes this page match the enabled plugins and their current files. */
export function syncPlugins(): Promise<void> {
  if (!started) return Promise.resolve();
  return queue = queue.then(sync).catch((error) => console.error('[plugins]', error));
}
async function sync() {
  try {
    const list = await read('plugins.list', {});
    // An older Host answers without this method.
    if (!Array.isArray(list)) return;
    const wanted = new Map(list.filter((info) => info.enabled && (info.client || info.style)).map((info) => [info.id, info]));
    for (const [id, run] of runs) if (wanted.get(id)?.revision !== run.info.revision) unload(id, run);
    if (!wanted.size) return;
    permitted ||= beginPlugins();
    if (!permitted) return;
    const loading = [...wanted.values()].filter((info) => !runs.has(info.id)).map(load);
    // A plugin that never finishes starting must not hold back later changes.
    await Promise.race([Promise.all(loading), new Promise((resolve) => setTimeout(resolve, 5000))]);
  } finally {
    pluginsReady.set(true);
    pluginsVersion.update((value) => value + 1);
  }
}

function own(run: Run, dispose: () => unknown) {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    try { dispose(); } catch (error) { console.error(`[plugin ${run.info.id}]`, error); }
  };
  if (run.active) run.disposers.push(once); else once();
  return once;
}
function unload(id: string, run: Run) {
  run.active = false;
  runs.delete(id);
  run.listeners.clear();
  for (const dispose of run.disposers.splice(0).reverse()) dispose();
  clearError(id);
}
async function load(info: PluginInfo) {
  const run: Run = { info, active: true, disposers: [], listeners: new Set() };
  runs.set(info.id, run);
  clearError(info.id);
  try {
    if (info.style) {
      const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: info.style });
      link.dataset.plugin = info.id;
      document.head.append(link);
      own(run, () => link.remove());
    }
    if (!info.client) return;
    const module = await import(info.client) as { default?: unknown; activate?: unknown };
    const setup = module.default ?? module.activate;
    if (!run.active || typeof setup !== 'function') return;
    const cleanup: unknown = await setup(pageApi(run));
    if (typeof cleanup === 'function') own(run, cleanup as () => unknown);
  } catch (error) {
    if (run.active) report(info.id, error);
  }
}

function pageApi(run: Run) {
  const { info } = run;
  const add = <K extends keyof Slots>(slot: K, item: Slots[K][number]) => {
    if (!run.active) return () => {};
    const same = (other: Slots[K][number]) => 'key' in other && 'key' in item && other.key === item.key;
    slots.update((current) => ({ ...current, [slot]: [...(current[slot] as Array<Slots[K][number]>).filter((other) => !same(other)), item] }));
    return own(run, () => slots.update((current) => ({
      ...current, [slot]: (current[slot] as Array<Slots[K][number]>).filter((other) => other !== item),
    })));
  };
  const addItem = (slot: 'pages' | 'panels' | 'titlebar' | 'composer') => (item: Partial<PluginItem> & { id?: string }) => {
    if (typeof item?.render !== 'function' && typeof item?.mount !== 'function')
      throw new Error(t('需要 render 或 mount。', 'render or mount is required.'));
    return add(slot, { ...item, key: `${info.id}:${item.id ?? 'main'}`, plugin: info.id, title: String(item.title ?? info.name) });
  };
  const listen = (listener: Listener) => {
    run.listeners.add(listener);
    return own(run, () => run.listeners.delete(listener));
  };
  const rpc = (method: string, params: unknown = {}): Promise<unknown> => client.call(method as Procedure, params as never);
  return {
    id: info.id,
    info,
    React,
    h: createElement,
    ui,
    Icon,
    ProviderMark,
    client,
    rpc,
    host: (method: string, params?: unknown) => rpc('plugins.call', { id: info.id, method, params }),
    addPage: addItem('pages'),
    addPanel: addItem('panels'),
    addTitlebarItem: addItem('titlebar'),
    addComposerItem: addItem('composer'),
    addCommand: (command: Omit<PluginCommand, 'plugin'>) => {
      if (!command?.name || typeof command.run !== 'function') throw new Error(t('命令需要 name 和 run。', 'A command needs name and run.'));
      return add('commands', { ...command, name: command.name.replace(/^\//, ''), description: command.description ?? info.name, plugin: info.id });
    },
    addStyle: (css: string) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return own(run, () => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet); });
    },
    on: (pattern: string, handler: (event: PageEvent) => unknown) => listen((kind, event) => {
      if (pattern === '*' || pattern === kind || (pattern.endsWith('*') && kind.startsWith(pattern.slice(0, -1)))) return handler(event);
    }),
    onHost: (name: string, handler: (payload: unknown) => unknown) => listen((kind, event) => {
      const message = event.payload as { plugin_id?: string; name?: string; payload?: unknown } | null;
      if (kind === 'plugin.event' && message?.plugin_id === info.id && message.name === name) return handler(message.payload);
    }),
    onDispose: (dispose: () => unknown) => own(run, dispose),
    route: readRoute,
    go: (next: Partial<Route>) => navigate(next),
    openPage: (id = 'main') => navigate({ view: 'plugin', item: `${info.id}:${id}` }),
    toast,
    locale: getLocale,
    url: (path: string) => `/plugins/${info.id}/${info.revision}/${path.replace(/^\.?\//, '').split('/').map(encodeURIComponent).join('/')}`,
  };
}

/** The shell hands every stream event here first. Returns true when it was only about plugins. */
export function handlePluginEvent(event: { sequence: number; kind: string; payload: unknown }, projectId?: string): boolean {
  for (const run of runs.values()) for (const listener of run.listeners) {
    void Promise.resolve().then(() => listener(event.kind, {
      ...event, source: projectId ? 'project' : 'system', ...(projectId ? { project_id: projectId } : {}),
    })).catch((error) => report(run.info.id, error));
  }
  if (event.kind === 'plugin.event') return true;
  // `plugins.changed`, plus the receipt each plugins.* action leaves.
  if (!event.kind.startsWith('plugins.')) return false;
  if (event.kind === 'plugins.changed') void syncPlugins();
  return true;
}

/** Plugin commands go last and never take a name the conversation already uses. */
export function mergePluginCommands<T extends { name: string; aliases?: string[] }>(
  own: T[], commands: PluginCommand[], composer: PluginComposer,
) {
  if (!commands.length) return own;
  const taken = new Set(own.flatMap((command) => [command.name, ...(command.aliases ?? [])]).map((name) => name.toLowerCase()));
  const added = commands.filter(({ name }) => {
    const free = !taken.has(name.toLowerCase());
    taken.add(name.toLowerCase());
    return free;
  }).map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.aliases ? { aliases: command.aliases.filter((alias) => !taken.has(alias.toLowerCase())) } : {}),
    ...(command.argumentHint ? { argumentHint: command.argumentHint, stageArgument: true } : {}),
    acceptsArgument: true,
    run: async (argument: string) => {
      // false keeps what was typed.
      try { return (await command.run(argument, composer)) !== false; }
      catch (error) {
        report(command.plugin, error);
        toast(`/${command.name}: ${describe(error)}`, 'bad');
        return false;
      }
    },
  }));
  return [...own, ...added];
}

/* ---------- rendering ---------- */

export function PluginIcon({ name, size = 18 }: { name?: string; size?: number }) {
  if (!name || isIconName(name)) return <Icon name={name && isIconName(name) ? name : 'plugin'} size={size} />;
  return <span className="plugin-icon" aria-hidden="true" style={{ width: size, height: size, fontSize: size - 3 }}>{name}</span>;
}

/** One broken plugin shows its own error; everything around it keeps working. */
class PluginBoundary extends Component<{ plugin: string; compact?: boolean; children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error: describe(error) }; }
  componentDidCatch(error: unknown) { report(this.props.plugin, error); }
  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const retry = () => this.setState({ error: null });
    const title = t(`插件 ${this.props.plugin} 出错了`, `Plugin ${this.props.plugin} failed`);
    if (this.props.compact) return <ui.Button small variant="quiet" icon="alert" iconOnly title={`${title}：${error}`} onClick={retry}>{title}</ui.Button>;
    return <div className="plugin-failure"><ui.Notice tone="bad" title={title} detail={error}
      action={<ui.Button small onClick={retry}>{t('重试', 'Retry')}</ui.Button>} /></div>;
  }
}
function Mounted({ item, props }: { item: PluginItem; props: Record<string, unknown> }) {
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const [failure, setFailure] = React.useState<{ error: unknown } | null>(null);
  // Functions in props stay current by reference; only a different project or chat mounts again.
  const identity = JSON.stringify(props);
  useEffect(() => {
    const target = element.current!;
    let cleanup: unknown;
    try { cleanup = item.mount!(target, latest.current); }
    catch (error) { setFailure({ error }); }
    return () => {
      try { if (typeof cleanup === 'function') cleanup(); } catch (error) { report(item.plugin, error); }
      target.replaceChildren();
    };
  }, [item, identity]);
  if (failure) throw failure.error;
  return <div ref={element} className="plugin-mount" />;
}
export function PluginSlot({ item, props, compact }: { item: PluginItem; props: Record<string, unknown>; compact?: boolean }) {
  return <PluginBoundary key={item.key} plugin={item.plugin} compact={compact}>
    {item.render ? createElement(item.render, props) : <Mounted item={item} props={props} />}
  </PluginBoundary>;
}

function Missing() {
  const ready = useStore(pluginsReady);
  if (!ready) return <div className="plugin-failure"><ui.Loading /></div>;
  return <ui.Empty title={t('这个插件没有在运行', 'This plugin is not running')}
    action={<a className="btn primary" href={href({ project: readRoute().project, view: 'plugins', item: null })}>{t('打开插件列表', 'Open plugins')}</a>}>
    {t('它可能已停用、卸载，或者启动时出错。', 'It may be off, removed, or have failed to start.')}
  </ui.Empty>;
}
export function PluginPageView({ page, projectId }: { page: string | null; projectId: string | null }) {
  useLocale();
  const item = usePluginSlots().pages.find((entry) => entry.key === page);
  return item ? <PluginSlot key={item.key} item={item} props={{ projectId }} /> : <div className="page"><Missing /></div>;
}
export function PluginPanel({ panel, ...props }: { panel: string; projectId: string; conversationId: string; workspaceId: string | null }) {
  useLocale();
  const item = usePluginSlots().panels.find((entry) => entry.key === panel);
  return <div className="plugin-panel">{item ? <PluginSlot key={item.key} item={item} props={props} /> : <Missing />}</div>;
}
