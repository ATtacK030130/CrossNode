import { useEffect, useMemo, useState } from "react";
import { useLocale, t } from "./lib-i18n.ts";
import { getLoadedTemml, loadTemml, renderMathWithTemml } from "./lib-math.ts";

function useTemml() {
  const [temml, setTemml] = useState(getLoadedTemml);
  useEffect(() => {
    if (temml) return;
    let active = true;
    void loadTemml()
      .then((loaded) => {
        if (active) setTemml(() => loaded);
      })
      .catch(() => {
        // Keep raw TeX fallback if chunk loading fails.
      });
    return () => {
      active = false;
    };
  }, [temml]);
  return temml;
}

export function MathInline({ tex, display }: { tex: string; display: boolean }) {
  const temml = useTemml();
  const rendered = useMemo(
    () => (temml ? renderMathWithTemml(temml, tex, display) : null),
    [temml, tex, display],
  );
  if (!rendered) {
    return <span className="md-math md-math-pending">{tex}</span>;
  }
  if (!rendered.ok) {
    return (
      <code className="md-code md-math-fallback" title={rendered.error}>
        {display ? `$$${tex}$$` : `$${tex}$`}
      </code>
    );
  }
  if (display) {
    return (
      <span className="md-math md-math-inline-display" data-math-display="true">
        {rendered.node}
      </span>
    );
  }
  return <span className="md-math">{rendered.node}</span>;
}

export function MathBlock({ tex, live }: { tex: string; live?: boolean }) {
  useLocale();
  const temml = useTemml();
  const rendered = useMemo(
    () => (!live && temml && tex.trim() ? renderMathWithTemml(temml, tex, true) : null),
    [live, temml, tex],
  );
  if (live) {
    return (
      <div className="md-math-block md-math-live" role="region" aria-label={t("公式", "Formula")}>
        <span className="md-math-live-tag">{t("公式生成中…", "Rendering formula…")}</span>
        <code className="md-math-live-src">{tex}</code>
      </div>
    );
  }
  if (!rendered) {
    return (
      <div className="md-math-block md-math-pending" tabIndex={0} role="region" aria-label={t("公式", "Formula")}>
        <code className="md-math-live-src">{tex}</code>
      </div>
    );
  }
  if (!rendered.ok) {
    return (
      <div
        className="md-math-block md-math-fallback-block"
        tabIndex={0}
        role="region"
        aria-label={t("公式", "Formula")}
        title={rendered.error}
      >
        <code className="md-math-live-src">{tex}</code>
      </div>
    );
  }
  return (
    <div className="md-math-block" tabIndex={0} role="region" aria-label={t("公式", "Formula")}>
      {rendered.node}
    </div>
  );
}
