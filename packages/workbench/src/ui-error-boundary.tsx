import { t, subscribeLocale } from './lib-i18n.ts';
import { Component, type ReactNode } from 'react';
import { pausePlugins, pluginsRunning } from './lib-plugin-safety.ts';

/** Keep an unexpected render failure visible and recoverable in the desktop shell. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state: { message: string | null } = { message: null };
  private unsubscribeLocale?: () => void;
  componentDidMount() { this.unsubscribeLocale = subscribeLocale(() => this.forceUpdate()); }
  componentWillUnmount() { this.unsubscribeLocale?.(); }

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : t("页面出现未预期的错误。", "An unexpected page error occurred.") };
  }

  render() {
    if (this.state.message === null) return this.props.children;
    return <main className="page"><section className="panel" role="alert">
      <div className="panel-body stack">
        <h1 className="h2">{t("页面暂时无法显示", "This page could not be displayed")}</h1>
        <p>{t("已保存的数据仍然保留。", "Your saved data is still available.")}</p>
        <details><summary>{t("错误信息", "Error details")}</summary><pre className="mono" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{this.state.message.slice(0,4000)}</pre></details>
        <div className="row"><button className="btn primary" onClick={()=>location.reload()}>{t("重新载入", "Reload")}</button>
          {pluginsRunning() ? <button className="btn" onClick={()=>{pausePlugins();location.reload();}}>{t("停用插件并重新载入", "Reload without plugins")}</button> : null}</div>
      </div>
    </section></main>;
  }
}
