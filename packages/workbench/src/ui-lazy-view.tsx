import { Component, Suspense, lazy, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { t } from './lib-i18n.ts';
import { StartupStage } from './ui-boot-stage.tsx';

class ViewLoadBoundary extends Component<
  { children: ReactNode; retry: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error('[ViewLoadBoundary]', error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="panel-body stack" role="alert">
        <p>{t('此区域暂时无法加载。', 'This area could not be loaded.')}</p>
        <button
          className="btn"
          onClick={() => {
            this.props.retry();
            this.setState({ failed: false });
          }}
        >
          {t('重试加载', 'Retry loading')}
        </button>
        <button className="btn" onClick={() => location.reload()}>
          {t('重新载入页面', 'Reload page')}
        </button>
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
