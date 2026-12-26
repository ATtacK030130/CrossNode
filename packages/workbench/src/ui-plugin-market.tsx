import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PluginInfo, PluginMarketEntry, PluginMarketListResult, PluginMarketPreviewResult } from '../../client/src/types.ts';
import { mutate, read, toApiError, type ApiError } from './lib-api.ts';
import { t, useLocale } from './lib-i18n.ts';
import { PluginIcon } from './lib-plugins.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, CopyId, Dialog, Empty, ErrorNote, Field, Loading, Pill, useAction } from './ui-kit.tsx';
import { Markdown } from './ui-markdown.tsx';
import { ReplyImageContext, type ReplyImageContextValue } from './ui-reply-image.tsx';
import { StepImageViewer } from './ui-step-image-viewer.tsx';

function hasNewerVersion(installed: PluginInfo | undefined, market: PluginMarketEntry): boolean {
  if (!installed || !market.version) return false;
  if (!installed.version) return true;
  return installed.version.trim() !== market.version.trim();
}

function buildAssetUrl(id: string, relativePath: string, customSource?: string | null): string | null {
  const clean = relativePath.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || /^(?:https?:|data:|blob:)/i.test(clean)) return null;
  if (clean.split('/').some((part) => !part || part === '.' || part === '..')) return null;
  const params = new URLSearchParams({ id, file: clean });
  if (customSource) params.set('source', customSource);
  return `/plugin-market/asset?${params.toString()}`;
}

function MarketIcon({ plugin, size = 18 }: { plugin: PluginMarketEntry; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (plugin.icon_url && !broken) {
    return (
      <img
        className="plugin-market-icon-img"
        src={plugin.icon_url}
        alt=""
        width={size}
        height={size}
        decoding="async"
        onError={() => setBroken(true)}
      />
    );
  }
  return <PluginIcon name={plugin.icon ?? undefined} size={size} />;
}

function MarketCover({ plugin, status }: { plugin: PluginMarketEntry; status: 'installed' | 'update' | null }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [plugin.cover_url]);
  return (
    <div className="plugin-market-cover" data-empty={!plugin.cover_url || broken ? '' : undefined}>
      {plugin.cover_url && !broken ? (
        <img
          src={plugin.cover_url}
          alt={plugin.name}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
        />
      ) : (
        <div className="plugin-market-cover-fallback" aria-hidden="true">
          <div className="plugin-market-cover-glyph">
            <MarketIcon plugin={plugin} size={32} />
          </div>
          <span className="mono">{plugin.id}</span>
        </div>
      )}
      {status === 'update' ? (
        <span className="plugin-market-cover-badge">
          <Pill tone="wait">{t('有新版本', 'Update')}</Pill>
        </span>
      ) : status === 'installed' ? (
        <span className="plugin-market-cover-badge">
          <Pill tone="accepted">{t('已安装', 'Installed')}</Pill>
        </span>
      ) : null}
    </div>
  );
}

export function PluginMarketPanel({
  installed,
  busy: parentBusy,
  activeAction,
  onInstall,
  onUpdate,
  onOpenInstalled,
  onCountChange,
}: {
  installed: PluginInfo[];
  busy: boolean;
  activeAction: string | null;
  onInstall: (plugin: PluginMarketEntry) => Promise<void>;
  onUpdate: (plugin: PluginInfo) => Promise<void>;
  onOpenInstalled: () => void;
  onCountChange?: (count: number | undefined) => void;
}) {
  useLocale();
  const [data, setData] = useState<PluginMarketListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [query, setQuery] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [editingSource, setEditingSource] = useState(false);
  const [sourceDraft, setSourceDraft] = useState('');
  const [previewPlugin, setPreviewPlugin] = useState<PluginMarketEntry | null>(null);
  const sourceAction = useAction();

  const loadMarket = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const next = await read('plugins.market.list', refresh ? { refresh: true } : {});
      setData(next);
      onCountChange?.(next.plugins.length);
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    void loadMarket(false);
  }, [loadMarket]);

  const installedById = useMemo(() => new Map(installed.map((item) => [item.id, item])), [installed]);
  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const plugin of data?.plugins ?? []) {
      for (const tag of plugin.tags) tags.add(tag);
    }
    return [...tags];
  }, [data]);

  const filtered = useMemo(() => {
    const list = data?.plugins ?? [];
    const needle = query.trim().toLowerCase();
    return list.filter((plugin) => {
      if (activeTag && !plugin.tags.includes(activeTag)) return false;
      if (!needle) return true;
      const haystack = [plugin.id, plugin.name, plugin.description, plugin.author, ...plugin.tags]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [data, query, activeTag]);

  const busy = parentBusy || !!sourceAction.busy;
  const openSourceEditor = () => {
    setSourceDraft(data?.source ?? data?.effective_source ?? '');
    setEditingSource((open) => !open);
  };
  const applySource = async (nextSource: string | null) => {
    const saved = await sourceAction.run(
      'market-source',
      () => mutate('plugins.market.source.set', { source: nextSource }, t('切换插件市场源', 'Set plugin marketplace source')),
      nextSource ? t('已切换插件市场源', 'Marketplace source updated') : t('已恢复默认插件市场源', 'Reset to default marketplace source'),
    );
    if (saved) {
      setEditingSource(false);
      setActiveTag(null);
      await loadMarket(true);
    }
  };

  return (
    <div className="stack plugin-market">
      <div className="plugin-market-bar">
        <div className="plugin-market-search">
          <Icon name="search" size={15} />
          <input
            className="input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('搜索插件名称、简介或标签…', 'Search plugins by name, summary, or tag…')}
            aria-label={t('搜索插件市场', 'Search plugin marketplace')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="plugin-market-controls">
          <Button
            small
            variant={editingSource ? 'primary' : 'quiet'}
            icon="globe"
            aria-expanded={editingSource}
            onClick={openSourceEditor}
            title={data?.effective_source ?? undefined}
          >
            {data?.source ? t('自定义源', 'Custom source') : t('切换源', 'Source')}
          </Button>
          <Button
            small
            variant="quiet"
            icon="refresh"
            iconOnly
            busy={loading && !!data}
            disabled={loading}
            title={t('刷新市场列表', 'Refresh marketplace')}
            onClick={() => void loadMarket(true)}
          >
            {t('刷新市场列表', 'Refresh marketplace')}
          </Button>
        </div>
      </div>

      {data ? (
        <div className="plugin-market-source-line">
          <span>{t('当前源：', 'Source: ')}</span>
          <span className="mono">{data.effective_source}</span>
          {data.source ? <Pill tone="muted">{t('自定义', 'Custom')}</Pill> : null}
          {data.repository ? (
            <a
              href={`https://github.com/${data.repository}/tree/${encodeURIComponent(data.branch ?? 'main')}/plugins`}
              target="_blank"
              rel="noreferrer"
              className="plugin-market-repo-link"
            >
              {t('在 GitHub 浏览 / 投稿 PR', 'Browse / submit PR on GitHub')}
              <Icon name="external" size={12} />
            </a>
          ) : null}
        </div>
      ) : null}

      {editingSource ? (
        <form
          className="panel pad stack plugin-market-source-form"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = sourceDraft.trim();
            void applySource(trimmed && trimmed !== data?.default_source ? trimmed : null);
          }}
        >
          <Field
            label={t('插件市场源地址', 'Marketplace source')}
            hint={t(
              `默认使用 ${data?.default_source ?? 'ATtacK030130/CrossNode'}。也支持自定义 GitHub 的 owner/repo（可带子目录或 #分支）、HTTP(S) 索引地址，或本机文件夹完整路径。`,
              `Defaults to ${data?.default_source ?? 'ATtacK030130/CrossNode'}. Also accepts GitHub owner/repo (with optional subdir or #branch), an HTTP(S) index URL, or a local folder path.`,
            )}
          >
            <input
              className="input"
              value={sourceDraft}
              onChange={(event) => setSourceDraft(event.target.value)}
              placeholder={data?.default_source ?? 'ATtacK030130/CrossNode'}
              autoFocus
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <div className="row wrap-row">
            <Button type="submit" variant="primary" small busy={sourceAction.busy === 'market-source'} disabled={busy}>
              {t('应用', 'Apply')}
            </Button>
            {data?.source ? (
              <Button small variant="quiet" disabled={busy} onClick={() => void applySource(null)}>
                {t('恢复默认', 'Reset to default')}
              </Button>
            ) : null}
            <Button small variant="quiet" onClick={() => setEditingSource(false)}>
              {t('取消', 'Cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      <ErrorNote error={sourceAction.error} onDismiss={sourceAction.clear} />
      <ErrorNote error={error} onRetry={() => void loadMarket(true)} />

      {allTags.length > 0 ? (
        <div className="plugin-market-tags" role="group" aria-label={t('按标签筛选', 'Filter by tag')}>
          <button
            type="button"
            className="plugin-market-tag"
            data-active={activeTag === null ? '' : undefined}
            onClick={() => setActiveTag(null)}
          >
            {t('全部', 'All')}
          </button>
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="plugin-market-tag"
              data-active={activeTag === tag ? '' : undefined}
              onClick={() => setActiveTag((current) => (current === tag ? null : tag))}
            >
              {tag}
            </button>
          ))}
        </div>
      ) : null}

      {loading && !data ? (
        <Loading label={t('读取插件市场', 'Loading marketplace')} />
      ) : !data ? null : !data.plugins.length ? (
        <Empty title={t('插件市场还没有收录插件', 'No plugins listed yet')}>
          {t(
            '当前市场源中暂无插件。你可以在 GitHub 仓库的 plugins/ 目录下按规范提交 PR，或点击上方「切换源」指向本地插件目录进行预览。',
            'This marketplace source has no plugins yet. Submit a PR under plugins/ on GitHub, or switch to a custom/local source above.',
          )}
        </Empty>
      ) : !filtered.length ? (
        <Empty title={t('没有匹配的插件', 'No matching plugins')}>
          {t('换个关键词或清空标签筛选再试试。', 'Try another search term or clear the active tag filter.')}
        </Empty>
      ) : (
        <div className="plugin-market-grid">
          {filtered.map((plugin) => {
            const local = installedById.get(plugin.id);
            const updatable = hasNewerVersion(local, plugin);
            const status = updatable ? 'update' : local ? 'installed' : null;
            const installing = activeAction === `market-install:${plugin.id}`;
            const updating = activeAction === `plugins.update:${plugin.id}`;
            return (
              <article key={plugin.id} className="panel plugin-market-card" data-market-plugin={plugin.id}>
                <button
                  type="button"
                  className="plugin-market-cover-btn"
                  onClick={() => setPreviewPlugin(plugin)}
                  aria-label={t('预览插件：', 'Preview plugin: ') + plugin.name}
                >
                  <MarketCover plugin={plugin} status={status} />
                </button>
                <div className="plugin-market-card-body">
                  <div className="plugin-market-card-head">
                    <MarketIcon plugin={plugin} size={18} />
                    <button
                      type="button"
                      className="plugin-market-card-title"
                      onClick={() => setPreviewPlugin(plugin)}
                    >
                      {plugin.name}
                    </button>
                    {plugin.version ? <span className="plugin-row-meta mono">v{plugin.version.replace(/^v/, '')}</span> : null}
                  </div>
                  {plugin.description ? <p className="plugin-market-card-desc">{plugin.description}</p> : null}
                  {plugin.tags.length > 0 ? (
                    <div className="plugin-market-card-tags">
                      {plugin.tags.slice(0, 4).map((tag) => (
                        <span key={tag} className="plugin-market-chip">{tag}</span>
                      ))}
                    </div>
                  ) : null}
                  <div className="plugin-market-card-foot">
                    <span className="plugin-row-meta plugin-market-author">
                      {plugin.author ?? plugin.id}
                    </span>
                    <div className="plugin-market-card-actions">
                      <Button small variant="quiet" onClick={() => setPreviewPlugin(plugin)}>
                        {t('预览', 'Preview')}
                      </Button>
                      {updatable && local ? (
                        <Button small variant="primary" icon="download" busy={updating} disabled={busy}
                          onClick={() => void onUpdate(local)}>
                          {t('更新', 'Update')}
                        </Button>
                      ) : local ? (
                        <Button small variant="quiet" icon="check" onClick={onOpenInstalled}>
                          {t('已安装', 'Installed')}
                        </Button>
                      ) : (
                        <Button small variant="primary" icon="download" busy={installing} disabled={busy}
                          onClick={() => void onInstall(plugin)}>
                          {t('安装', 'Install')}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <PluginMarketPreviewDialog
        plugin={previewPlugin}
        installed={previewPlugin ? installedById.get(previewPlugin.id) : undefined}
        busy={busy}
        activeAction={activeAction}
        onClose={() => setPreviewPlugin(null)}
        onInstall={onInstall}
        onUpdate={onUpdate}
      />
    </div>
  );
}

function PluginMarketPreviewDialog({
  plugin,
  installed,
  busy,
  activeAction,
  onClose,
  onInstall,
  onUpdate,
}: {
  plugin: PluginMarketEntry | null;
  installed: PluginInfo | undefined;
  busy: boolean;
  activeAction: string | null;
  onClose: () => void;
  onInstall: (plugin: PluginMarketEntry) => Promise<void>;
  onUpdate: (plugin: PluginInfo) => Promise<void>;
}) {
  useLocale();
  const [preview, setPreview] = useState<PluginMarketPreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [shotIndex, setShotIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const stageRef = useRef<HTMLButtonElement>(null);
  const viewerId = useId();

  useEffect(() => {
    if (!plugin) {
      setPreview(null);
      setError(null);
      setShotIndex(0);
      setLightboxOpen(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPreview(null);
    setShotIndex(0);
    read('plugins.market.preview', { id: plugin.id }).then(
      (result) => {
        if (!cancelled) setPreview(result);
      },
      (caught) => {
        if (!cancelled) setError(toApiError(caught));
      },
    ).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [plugin]);

  const gallery = useMemo(() => {
    if (!plugin) return [];
    const urls: Array<{ url: string; name: string }> = [];
    const seen = new Set<string>();
    const add = (url: string | null | undefined, file: string | null | undefined) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      urls.push({ url, name: file?.split('/').pop() ?? plugin.name });
    };
    add(plugin.cover_url, plugin.cover);
    plugin.screenshot_urls.forEach((url, index) => add(url, plugin.screenshots[index]));
    return urls;
  }, [plugin]);

  const imageContext = useMemo<ReplyImageContextValue | null>(() => {
    if (!plugin) return null;
    return {
      resolveUrl: (src: string) => buildAssetUrl(plugin.id, src),
    };
  }, [plugin]);

  const updatable = plugin ? hasNewerVersion(installed, plugin) : false;
  const activeShot = gallery[Math.min(shotIndex, Math.max(0, gallery.length - 1))];
  const installing = plugin ? activeAction === `market-install:${plugin.id}` : false;
  const updating = plugin ? activeAction === `plugins.update:${plugin.id}` : false;
  const webHref = plugin?.web_url && /^https?:\/\//.test(plugin.web_url) ? plugin.web_url
    : plugin?.homepage && /^https?:\/\//.test(plugin.homepage) ? plugin.homepage : null;

  return (
    <>
      <Dialog
        open={!!plugin}
        onClose={onClose}
        wide
        layout="fixed"
        height="lg"
        className="plugin-preview-dialog"
        title={
          plugin ? (
            <span className="plugin-preview-head-title">
              <MarketIcon plugin={plugin} size={20} />
              <span>{plugin.name}</span>
              {plugin.version ? <span className="plugin-row-meta mono">v{plugin.version.replace(/^v/, '')}</span> : null}
            </span>
          ) : ''
        }
        description={
          plugin ? (
            [
              plugin.author ? t('作者：', 'By ') + plugin.author : null,
              plugin.min_crossnode ? t('最低 Crossnode 版本：', 'Min Crossnode: ') + plugin.min_crossnode : null,
            ].filter(Boolean).join(' · ') || undefined
          ) : undefined
        }
        headerActions={
          plugin ? (
            <div className="row" style={{ gap: 6 }}>
              {webHref ? (
                <a className="btn quiet sm" href={webHref} target="_blank" rel="noreferrer">
                  <Icon name="external" size={14} />
                  <span>{t('GitHub', 'GitHub')}</span>
                </a>
              ) : null}
              {updatable && installed ? (
                <Button small variant="primary" icon="download" busy={updating} disabled={busy}
                  onClick={() => void onUpdate(installed)}>
                  {t('更新', 'Update')}
                </Button>
              ) : installed ? (
                <Pill tone="accepted">{t('已安装', 'Installed')}</Pill>
              ) : (
                <Button small variant="primary" icon="download" busy={installing} disabled={busy}
                  onClick={() => void onInstall(plugin)}>
                  {t('安装', 'Install')}
                </Button>
              )}
            </div>
          ) : null
        }
        footer={
          plugin ? (
            <div className="plugin-preview-footer">
              <span className="plugin-row-meta">{t('安装地址：', 'Install source: ')}</span>
              <CopyId value={plugin.install_source} />
            </div>
          ) : null
        }
      >
        {plugin ? (
          <div className="stack plugin-preview-content">
            {gallery.length > 0 && activeShot ? (
              <div className="plugin-preview-gallery">
                <button
                  ref={stageRef}
                  type="button"
                  className="plugin-preview-stage"
                  onClick={() => setLightboxOpen(true)}
                  aria-label={t('查看大图：', 'View full image: ') + activeShot.name}
                >
                  <img src={activeShot.url} alt={activeShot.name} decoding="async" />
                </button>
                {gallery.length > 1 ? (
                  <div className="plugin-preview-thumbs" role="group" aria-label={t('预览截图', 'Preview screenshots')}>
                    {gallery.map((shot, index) => (
                      <button
                        key={shot.url}
                        type="button"
                        className="plugin-preview-thumb"
                        data-active={index === shotIndex ? '' : undefined}
                        onClick={() => setShotIndex(index)}
                        aria-label={t('切换到第 ', 'Switch to image ') + (index + 1)}
                      >
                        <img src={shot.url} alt="" decoding="async" />
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {plugin.tags.length > 0 ? (
              <div className="plugin-market-card-tags">
                {plugin.tags.map((tag) => (
                  <span key={tag} className="plugin-market-chip">{tag}</span>
                ))}
              </div>
            ) : null}

            <ErrorNote error={error} />

            {loading ? (
              <Loading label={t('读取插件介绍', 'Loading preview')} />
            ) : preview?.markdown ? (
              <div className="plugin-preview-md">
                {imageContext ? (
                  <ReplyImageContext.Provider value={imageContext}>
                    <Markdown text={preview.markdown} />
                  </ReplyImageContext.Provider>
                ) : (
                  <Markdown text={preview.markdown} />
                )}
              </div>
            ) : (
              <div className="panel pad stack">
                {plugin.description ? <p style={{ margin: 0 }}>{plugin.description}</p> : null}
                <p className="plugin-row-meta" style={{ margin: 0 }}>
                  {t(
                    `该插件暂未提供专门的市场介绍文件（${preview?.preview_file ?? plugin.preview}）。`,
                    `This plugin has not provided a dedicated preview document (${preview?.preview_file ?? plugin.preview}) yet.`,
                  )}
                </p>
              </div>
            )}
          </div>
        ) : null}
      </Dialog>

      {lightboxOpen && activeShot ? (
        <StepImageViewer
          id={viewerId}
          src={activeShot.url}
          name={activeShot.name}
          downloadUrl={activeShot.url}
          downloadName={activeShot.name}
          index={shotIndex}
          total={gallery.length}
          onIndexChange={setShotIndex}
          onClose={() => setLightboxOpen(false)}
          returnFocus={stageRef.current}
        />
      ) : null}
    </>
  );
}
