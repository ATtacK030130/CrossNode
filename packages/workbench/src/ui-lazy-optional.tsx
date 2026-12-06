import { Component, Suspense, lazy, type ComponentType, type ReactNode } from 'react';

class QuietBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** For purely decorative pieces (mascots): nothing is shown while loading, and a failed
 * load leaves the space empty instead of an error panel. Never use this for UI that the
 * user must see or act on; use `lazyView` there so a failure stays visible and retryable. */
export function lazyOptional<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  const View = lazy(load);
  return function LazyOptional(props: P) {
    return (
      <QuietBoundary>
        <Suspense fallback={null}>
          <View {...props} />
        </Suspense>
      </QuietBoundary>
    );
  };
}
