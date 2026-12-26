import { Component, Suspense, lazy, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { t } from './lib-i18n.ts';
import { StartupStage } from './ui-boot-stage.tsx';

const loadFailures = new WeakSet<object>();
const BUILD_META_RE = /<meta\s+name=["']crossnode-build["']\s+content=["']([^"']+)["']/i;

function markLoadFailure(error: unknown) {
  if (error && typeof error === 'object') loadFailures.add(error);
}

function isLoadFailure(error: unknown) {
  return Boolean(error && typeof error === 'object' && loadFailures.has(error));
}

function errorSummary(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  return '';
}

/** Check once after a dynamic import failure whether the server now serves a newer workbench build. */
async function hasNewerWorkbenchBuild(signal: AbortSignal): Promise<boolean> {
  if (typeof document === 'undefined' || typeof fetch === 'undefined') return false;
  const currentBuild = document
    .querySelector('meta[name="crossnode-build"]')
    ?.getAttribute('content')
    ?.trim();
  if (!currentBuild) return false;
  try {
    const response = await fetch(location.pathname || '/', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'text/html' },
      signal,
    });
    if (!response.ok) return false;
    const html = await response.text();
    const latestBuild = BUILD_META_RE.exec(html)?.[1]?.trim();
    return Boolean(latestBuild && latestBuild !== currentBuild);
  } catch {
    return false;
  }
}

class ViewLoadBoundary extends Component<
  { children: ReactNode; retry: () => void },
  { failed: boolean; error: unknown; outdated: boolean }
> {
  state: { failed: boolean; error: unknown; outdated: boolean } = {
    failed: false,
    error: null,
    outdated: false,
  };
  private checkController: AbortController | null = null;
  private alive = true;

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error, outdated: false };
  }

  componentDidCatch(error: unknown) {
    console.error('[ViewLoadBoundary]', error);
    if (!isLoadFailure(error)) return;
    this.abortCheck();
    const controller = new AbortController();
    this.checkController = controller;
    void hasNewerWorkbenchBuild(controller.signal).then((outdated) => {
      if (!this.alive || controller.signal.aborted || !outdated) return;
      this.setState((prev) => (prev.failed ? { ...prev, outdated: true } : prev));
    });
  }

  componentWillUnmount() {
    this.alive = false;
    this.abortCheck();
  }

  private abortCheck() {
    if (this.checkController) {
      this.checkController.abort();
      this.checkController = null;
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.outdated) {
      return (
        <div className="panel-body stack" role="alert">
          <p>
            {t(
              '前端已更新，请重新载入页面以打开此区域。',
              'The workbench has been updated. Reload the page to open this area.',
            )}
          </p>
          <button className="btn primary" onClick={() => location.reload()}>
            {t('重新载入页面', 'Reload page')}
          </button>
        </div>
      );
    }
    const detail = !isLoadFailure(this.state.error) ? errorSummary(this.state.error) : '';
    return (
      <div className="panel-body stack" role="alert">
        <p>{t('此区域暂时无法加载。', 'This area could not be loaded.')}</p>
        <button
          className="btn"
          onClick={() => {
            this.abortCheck();
            this.props.retry();
            this.setState({ failed: false, error: null, outdated: false });
          }}
        >
          {t('重试加载', 'Retry loading')}
        </button>
        <button className="btn" onClick={() => location.reload()}>
          {t('重新载入页面', 'Reload page')}
        </button>
        {detail ? (
          <details>
            <summary className="muted">{t('错误详情', 'Error details')}</summary>
            <pre className="mono">{detail}</pre>
          </details>
        ) : null}
      </div>
    );
  }
}

/** Keep navigation and other mounted panels available while a feature loads.
 * Recreate React.lazy after failure: its rejected promise is otherwise cached.
 * A page reload remains available for browsers or evaluation failures that cache
 * the rejected ESM module itself. Reload is explicit, never automatic.
 * One lazy component is shared by every mount: a fresh React.lazy always suspends on its
 * first render, so remounting (e.g. a keyed project switch) would otherwise flash the
 * loading fallback even though the module is already loaded.
 * `preload()` fetches the module ahead of time; mounts after that render at once, with no fallback.
 * Pass `fallback` where the loading stage does not fit, e.g. inside the composer. */
export function lazyView<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  options?: { label?: () => string; compact?: boolean; fallback?: (props: P) => ReactNode },
) {
  let resolved: ComponentType<P> | undefined;
  const track = () => load().then((module) => {
    resolved = module.default;
    return module;
  }, (error) => {
    markLoadFailure(error);
    // Do not leave future mounts pinned to a rejected React.lazy wrapper.
    shared = create();
    throw error;
  });
  const create = () => lazy(track) as unknown as ComponentType<P>;
  let shared = create();
  function LazyView(props: P) {
    const [View, setView] = useState(() => resolved ?? shared);
    return (
      <ViewLoadBoundary retry={() => { shared = create(); setView(() => shared); }}>
        <Suspense
          fallback={options?.fallback ? options.fallback(props) :
            <StartupStage
              label={options?.label?.() ?? t('正在加载', 'Loading')}
              compact={options?.compact}
            />
          }
        >
          <View {...props} />
        </Suspense>
      </ViewLoadBoundary>
    );
  }
  // A failed preload is silent: the view loads again, with its error UI, when it is shown.
  return Object.assign(LazyView, { preload: () => { if (!resolved) void track().catch(() => {}); } });
}

/** The first chat route is already modulepreloaded. Start evaluating it while
 * restoring navigation, and commit on resolution without a Suspense retry.
 * Other routes retain normal lazy loading and the same retry UI. */
export function startupView<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  options: { label: () => string },
) {
  let resolved: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  function resolve() {
    return pending ??= load().then(module => {
      resolved = module.default;
      return resolved;
    }).catch(error => {
      markLoadFailure(error);
      pending = undefined;
      throw error;
    });
  }
  function Content(props: P) {
    const [View, setView] = useState(() => resolved);
    const [failure, setFailure] = useState<unknown>();
    useEffect(() => {
      if (View) return;
      let mounted = true;
      void resolve().then(
        component => { if (mounted) setView(() => component); },
        error => { if (mounted) setFailure(() => error); },
      );
      return () => { mounted = false; };
    }, [View]);
    if (failure) throw failure;
    return View ? <View {...props} /> : <StartupStage label={options.label()} />;
  }
  function Route(props: P) {
    const [revision, retry] = useState(0);
    return (
      <ViewLoadBoundary retry={() => retry(value => value + 1)}>
        <Suspense fallback={<StartupStage label={options.label()} />}>
          <Content key={revision} {...props} />
        </Suspense>
      </ViewLoadBoundary>
    );
  }
  return Object.assign(Route, { preload: () => { void resolve().catch(() => {}); } });
}
