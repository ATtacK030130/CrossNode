import { useState } from 'react';
import { useLocale, t } from './lib-i18n.ts';
import type { Tone } from './lib-labels.ts';
import { ago } from './lib-format.ts';
import { Button, Dialog, ErrorNote, Field, Loading, Pill } from './ui-kit.tsx';
import { MenuButton, type MenuSection } from './ui-menu.tsx';
import { ProviderMark } from './ui-provider-mark.tsx';
import {
  cancelAgentUpdateJob,
  checkAgentUpdates,
  installationStatus,
  loadAgentUpdatesInventory,
  startAgentUpdate,
  useAgentUpdates,
  type AgentUpdateChannel,
  type AgentUpdateInstallationItem,
  type AgentUpdateJobState,
  type ExtendedAgentUpdateInstallation,
} from './lib-agent-updates.ts';

function asExtended(item: AgentUpdateInstallationItem): ExtendedAgentUpdateInstallation {
  return item as ExtendedAgentUpdateInstallation;
}

const KNOWN_CHANNELS: readonly AgentUpdateChannel[] = ['latest', 'stable', 'next', 'beta', 'alpha'];

const PACKAGE_OWNERS = new Set<AgentUpdateInstallationItem['owner']>([
  'npm_global',
  'pnpm_global',
  'bun_global',
  'npm_local_dir',
  'npm_prefix',
]);

function isAgentUpdateChannel(value: string | null | undefined): value is AgentUpdateChannel {
  return !!value && (KNOWN_CHANNELS as readonly string[]).includes(value);
}

function shortCommit(commit: string | null | undefined): string | null {
  const trimmed = commit?.trim();
  return trimmed ? trimmed.slice(0, 7) : null;
}

function isClaudeNative(item: ExtendedAgentUpdateInstallation): boolean {
  return item.provider === 'claude' && item.owner === 'native_self_updater';
}

function isGrokNative(item: ExtendedAgentUpdateInstallation): boolean {
  return item.provider === 'grok' && item.owner === 'native_self_updater';
}

function resolveChannelCapabilities(item: ExtendedAgentUpdateInstallation): {
  channels: AgentUpdateChannel[];
  supportsVersionPin: boolean;
} {
  const ch = item.channel_versions ?? null;
  const isStandaloneCodex = item.provider === 'codex' && item.owner === 'standalone_versioned';
  const isFallbackManaged = isClaudeNative(item) || isGrokNative(item) || PACKAGE_OWNERS.has(item.owner) || isStandaloneCodex;

  const channels: AgentUpdateChannel[] = [];
  if (Array.isArray(item.supported_channels)) {
    const seen = new Set<AgentUpdateChannel>();
    for (const raw of item.supported_channels) {
      if (isAgentUpdateChannel(raw) && !seen.has(raw)) {
        seen.add(raw);
        channels.push(raw);
      }
    }
  } else if (isFallbackManaged) {
    const seen = new Set<AgentUpdateChannel>();
    const add = (c: AgentUpdateChannel) => {
      if (!seen.has(c)) {
        seen.add(c);
        channels.push(c);
      }
    };
    if (isClaudeNative(item)) {
      add('latest');
      add('stable');
      if (ch?.next) add('next');
    } else if (isGrokNative(item)) {
      add('stable');
      add('alpha');
    }
    if (ch) {
      for (const c of KNOWN_CHANNELS) {
        if (ch[c]) add(c);
      }
    }
    if (!channels.length) {
      if (isAgentUpdateChannel(item.dist_tag)) add(item.dist_tag);
      else add('latest');
    }
  }

  const supportsVersionPin = typeof item.supports_version_pin === 'boolean'
    ? item.supports_version_pin
    : isFallbackManaged;

  return { channels, supportsVersionPin };
}

function activeChannelFor(item: ExtendedAgentUpdateInstallation): AgentUpdateChannel | null {
  if (isAgentUpdateChannel(item.dist_tag)) return item.dist_tag;
  if (isClaudeNative(item)) return 'latest';
  return null;
}

function packageManagerName(owner: AgentUpdateInstallationItem['owner']): string {
  if (owner === 'pnpm_global') return 'pnpm';
  if (owner === 'bun_global') return 'Bun';
  return 'npm';
}

function ownerLabel(item: AgentUpdateInstallationItem): string {
  switch (item.owner) {
    case 'npm_global':
      return t('npm 全局安装', 'Global npm');
    case 'pnpm_global':
      return t('pnpm 全局安装', 'Global pnpm');
    case 'bun_global':
      return t('Bun 全局安装', 'Global Bun');
    case 'volta':
      return t('Volta 安装', 'Volta');
    case 'homebrew':
      return t('Homebrew 安装', 'Homebrew');
    case 'npm_local_dir':
      return t('独立目录安装', 'Local npm directory');
    case 'npm_prefix':
      return t('独立发行目录', 'Managed prefix');
    case 'standalone_versioned':
      return t('独立版本目录', 'Standalone version directory');
    case 'native_self_updater':
      return t('原生自更新器', 'Native self-updater');
    case 'desktop_managed':
      return item.provider === 'codex'
        ? t('由 Codex 桌面端管理', 'Managed by Codex desktop')
        : t('由桌面应用管理', 'Managed by desktop app');
    case 'vscode_extension':
      return t('由编辑器扩展管理', 'Managed by editor extension');
    case 'source_checkout':
      return t('源码安装', 'Source checkout');
    default:
      return t('安装来源未知', 'Unknown installation source');
  }
}

type JobItem = AgentUpdateJobState['items'][number];

function jobItemStatusLabel(status: JobItem['status']): { label: string; tone: Tone } {
  switch (status) {
    case 'queued':
      return { label: t('排队中', 'Queued'), tone: 'muted' };
    case 'preflight':
      return { label: t('检查状态', 'Preflight'), tone: 'active' };
    case 'draining':
      return { label: t('停止空闲进程', 'Draining idle processes'), tone: 'active' };
    case 'updating':
      return { label: t('更新中', 'Updating'), tone: 'active' };
    case 'verifying':
      return { label: t('校验版本', 'Verifying'), tone: 'active' };
    case 'updated':
      return { label: t('已更新', 'Updated'), tone: 'ended' };
    case 'up_to_date':
      return { label: t('已是最新', 'Up to date'), tone: 'ended' };
    case 'skipped':
      return { label: t('已跳过', 'Skipped'), tone: 'wait' };
    case 'blocked':
      return { label: t('已暂停', 'Blocked'), tone: 'wait' };
    case 'failed':
      return { label: t('失败', 'Failed'), tone: 'bad' };
    case 'uncertain':
      return { label: t('待核对', 'Unconfirmed'), tone: 'wait' };
    case 'cancelled':
      return { label: t('已取消', 'Cancelled'), tone: 'muted' };
  }
}

function updateAction(rawItem: AgentUpdateInstallationItem) {
  const item = asExtended(rawItem);
  const status = installationStatus(rawItem);
  if (item.check_mode === 'git_source' && item.source_dirty === true) return 'check';
  if (status === 'broken' && item.can_reinstall) return 'reinstall';
  if (item.check_mode === 'git_source' && item.can_reinstall && item.capability === 'auto_update' && status !== 'offline') return 'reinstall';
  if (item.capability !== 'auto_update' || (status !== 'ok' && status !== 'unchecked')) return 'check';
  if (item.update_available === false) return 'check';
  if (item.check_mode === 'update_only') return 'onDemand';
  return status === 'ok' && item.update_available === true ? 'update' : 'check';
}

function statusBadge(rawItem: AgentUpdateInstallationItem) {
  const item = asExtended(rawItem);
  switch (installationStatus(rawItem)) {
    case 'offline':
      return <Pill tone="wait">{t('节点离线', 'Node offline')}</Pill>;
    case 'error':
      return <Pill tone="bad">{t('检查失败', 'Check failed')}</Pill>;
    case 'broken':
      return <Pill tone="bad">{t('安装损坏', 'Broken installation')}</Pill>;
    case 'uncertain':
      return <Pill tone="wait">{t('结果待核对', 'Result unconfirmed')}</Pill>;
    case 'unchecked':
      return <Pill tone="muted">{t('未检查', 'Not checked')}</Pill>;
  }
  if (item.check_mode === 'git_source' && item.source_dirty === true) {
    return <Pill tone="wait">{t('有未提交改动', 'Uncommitted changes')}</Pill>;
  }
  if (item.check_mode === 'git_source' && item.can_reinstall && item.last_update_result?.status === 'failed') {
    return <Pill tone="bad">{t('上次构建失败', 'Last build failed')}</Pill>;
  }
  if (item.update_available === true) return <Pill tone="wait">{t('可更新', 'Update available')}</Pill>;
  if (item.update_available === false) return <Pill tone="ended">{t('已是最新', 'Up to date')}</Pill>;
  if (item.check_mode === 'update_only') return <Pill tone="muted">{t('按需更新', 'On demand')}</Pill>;
  if (item.capability === 'managed_externally') return <Pill tone="muted">{t('外部管理', 'External')}</Pill>;
  if (item.capability === 'unsupported') return <Pill tone="muted">{t('手动更新', 'Manual update')}</Pill>;
  return <Pill tone="muted">{t('已检查', 'Checked')}</Pill>;
}

const SEMVER_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.-]{1,60})?$/;

function compareSimpleSemver(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/i, '').split('+', 1)[0] ?? '';
    const dashIndex = clean.indexOf('-');
    const core = dashIndex >= 0 ? clean.slice(0, dashIndex) : clean;
    const pre = dashIndex >= 0 ? clean.slice(dashIndex + 1) : '';
    const parts = core.split('.').map(Number);
    return parts.length === 3 && parts.every(Number.isFinite)
      ? { parts, prerelease: pre ? pre.split('.') : [] }
      : null;
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i++) {
    if (left.parts[i]! !== right.parts[i]!) return left.parts[i]! < right.parts[i]! ? -1 : 1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const maxLen = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const lp = left.prerelease[i];
    const rp = right.prerelease[i];
    if (lp === undefined) return -1;
    if (rp === undefined) return 1;
    if (lp === rp) continue;
    const lNum = /^\d+$/.test(lp);
    const rNum = /^\d+$/.test(rp);
    if (lNum && rNum) {
      const diff = Number(lp) - Number(rp);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1;
    } else {
      return lp < rp ? -1 : 1;
    }
  }
  return 0;
}

function localizeResultMessage(message: string | null | undefined): string | null {
  if (!message) return null;
  const already = message.match(/^Already at ([^.]+)\.?$/);
  if (already) return t('已是最新版本 {ver}。', 'Already at {ver}.', { ver: already[1]! });
  const verified = message.match(/^Verified installed version ([^.]+)\.?$/);
  if (verified) return t('已确认安装版本 {ver}。', 'Verified installed version {ver}.', { ver: verified[1]! });
  return message;
}

function installationNote(rawItem: AgentUpdateInstallationItem): string | null {
  const item = asExtended(rawItem);
  if (item.check_error) return item.check_error;
  if (item.last_update_result?.status === 'uncertain') {
    return t('更新结果尚未确认。请先复测版本。', 'The update result is unknown. Recheck the version first.');
  }
  if (item.check_mode === 'git_source') {
    const branch = item.source_branch || t('当前分支', 'current branch');
    const local = shortCommit(item.source_commit);
    const remote = shortCommit(item.source_remote_commit);
    if (item.source_dirty === true) {
      if (item.update_available === true && local && remote && local !== remote) {
        return t(
          '源码仓库有未提交改动，自动更新前需先提交或暂存（上游 {branch} 已有新提交 {local} → {remote}）。',
          'Source repository has uncommitted changes. Commit or stash them before auto-updating (upstream {branch} has {local} → {remote}).',
          { branch, local, remote },
        );
      }
      return t(
        '源码仓库有未提交改动，自动更新前需先提交或暂存。',
        'Source repository has uncommitted changes. Commit or stash them before auto-updating.',
      );
    }
    if (item.update_available === true) {
      if (local && remote && local !== remote) {
        return t(
          '上游 {branch} 有新提交（{local} → {remote}），点击「更新」将快进拉取并构建。',
          'Upstream {branch} has new commits ({local} → {remote}). Click Update to fast-forward pull and rebuild.',
          { branch, local, remote },
        );
      }
      return t(
        '上游 {branch} 有新提交，点击「更新」将快进拉取并构建。',
        'Upstream {branch} has new commits. Click Update to fast-forward pull and rebuild.',
        { branch },
      );
    }
    if (item.update_available === false) {
      return local
        ? t('已与 {branch} 同步（{local}）。', 'Up to date with {branch} ({local}).', { branch, local })
        : t('已与 {branch} 同步。', 'Up to date with {branch}.', { branch });
    }
  }
  if (item.capability === 'check_only') {
    return item.owner === 'standalone_versioned'
      ? t('可手动替换新版，或改用包管理器以支持一键更新。', 'Replace this version manually or use a package manager for one-click updates.')
      : t('仅支持检查版本，请通过原安装渠道更新。', 'Version checks only. Use the original installation source to update.');
  }
  if (item.capability === 'managed_externally') {
    return t('请通过原安装渠道更新，然后重新扫描版本。', 'Update through the original installation source, then rescan.');
  }
  if (item.capability === 'source_checkout') {
    return t('请在源码仓库中拉取并构建新版。', 'Pull and build the new version in the source repository.');
  }
  if (item.capability === 'auto_update' && item.channel_versions) {
    const ch = item.channel_versions;
    const { channels } = resolveChannelCapabilities(item);
    const active = activeChannelFor(item);
    const baseline = item.latest_version ?? item.current_version;
    if (channels.length > 0 && baseline) {
      if (active === 'stable' && channels.includes('latest') && ch.latest && compareSimpleSemver(baseline, ch.latest) === -1) {
        return t(
          '当前跟随 stable 通道（v{stable}）；latest 通道已有 v{latest}，可在右侧「通道与版本」切换。',
          'Following stable (v{stable}); latest has v{latest}. Switch via Channel & version.',
          { stable: item.latest_version ?? ch.stable ?? item.current_version ?? '', latest: ch.latest },
        );
      }
      let best: { channel: AgentUpdateChannel; version: string } | null = null;
      for (const candidate of channels) {
        if (candidate === active) continue;
        const ver = ch[candidate];
        if (!ver || ver === item.current_version) continue;
        if (compareSimpleSemver(baseline, ver) !== -1) continue;
        if (!best || compareSimpleSemver(best.version, ver) === -1) {
          best = { channel: candidate, version: ver };
        }
      }
      if (best) {
        return active
          ? t(
              '当前跟随 {active} 通道；{channel} 通道已有 v{ver}，可在右侧「通道与版本」切换。',
              'Following {active}; {channel} channel has v{ver}. Switch via Channel & version.',
              { active, channel: best.channel, ver: best.version },
            )
          : t(
              '{channel} 通道已有 v{ver}，可在右侧「通道与版本」切换。',
              '{channel} channel has v{ver}. Switch via Channel & version.',
              { channel: best.channel, ver: best.version },
            );
      }
    }
  }
  if (item.check_mode === 'update_only') return localizeResultMessage(item.last_update_result?.message);
  return null;
}

function channelItemDescription(item: ExtendedAgentUpdateInstallation, channel: AgentUpdateChannel): string {
  if (isClaudeNative(item)) {
    if (channel === 'latest') return t('最新正式版（写入 settings.json）', 'Latest release (updates settings.json)');
    if (channel === 'stable') return t('稳定版通道（写入 settings.json）', 'Stable release (updates settings.json)');
    if (channel === 'next') return t('预览版（仅安装该版本，不改动默认通道）', 'Preview build (install without changing default channel)');
    return t('预发布版本（仅安装该版本，不改动默认通道）', 'Pre-release build (install without changing default channel)');
  }
  if (isGrokNative(item)) {
    if (channel === 'stable') return t('稳定版通道（写入 config.toml 并更新）', 'Stable channel (updates config.toml)');
    if (channel === 'alpha') return t('Alpha 预览通道（写入 config.toml 并更新）', 'Alpha preview channel (updates config.toml)');
    return t('切换到 {channel} 通道并更新', 'Switch to {channel} channel and update', { channel });
  }
  if (item.owner === 'standalone_versioned') {
    if (channel === 'latest') return t('最新正式版（下载并切换到新版本目录）', 'Latest release (download & switch version dir)');
    if (channel === 'stable') return t('稳定版（下载并切换到新版本目录）', 'Stable release (download & switch version dir)');
    return t('{channel} 预览版（下载并切换到新版本目录）', '{channel} pre-release (download & switch version dir)', { channel });
  }
  if (item.owner === 'npm_prefix') {
    if (channel === 'latest') return t('最新正式版（安装到新发行目录并切换）', 'Latest release (install new release dir & switch)');
    if (channel === 'stable') return t('稳定版（安装到新发行目录并切换）', 'Stable release (install new release dir & switch)');
    return t('{channel} 通道版本（安装到新发行目录并切换）', '{channel} channel (install new release dir & switch)', { channel });
  }
  if (PACKAGE_OWNERS.has(item.owner)) {
    const manager = packageManagerName(item.owner);
    if (channel === 'latest') return t('最新正式版（通过 {manager} 按 latest 安装）', 'Latest release (install @latest via {manager})', { manager });
    if (channel === 'stable') return t('稳定版（通过 {manager} 按 stable 安装）', 'Stable release (install @stable via {manager})', { manager });
    return t('预发布通道（通过 {manager} 按 {channel} 安装）', 'Pre-release channel (install @{channel} via {manager})', { manager, channel });
  }
  if (channel === 'stable') return t('切换到稳定版通道并更新', 'Switch to stable channel and update');
  if (channel === 'latest') return t('切换到最新版通道并更新', 'Switch to latest channel and update');
  return t('按 {channel} 通道更新', 'Update via {channel} channel', { channel });
}

function versionPinMenuDescription(item: ExtendedAgentUpdateInstallation): string {
  if (isClaudeNative(item)) return t('输入版本号直接通过 claude install 安装', 'Install a specific version via claude install');
  if (isGrokNative(item)) return t('输入版本号直接通过 grok update 安装', 'Install a specific version via grok update');
  if (item.owner === 'standalone_versioned') return t('下载指定版本并切换到新版本目录', 'Download and switch to a new version directory');
  if (item.owner === 'npm_prefix') return t('安装指定版本到新发行目录并切换', 'Install into a new release directory and switch');
  if (PACKAGE_OWNERS.has(item.owner)) {
    return t('通过 {manager} 安装指定版本', 'Install a specific version via {manager}', { manager: packageManagerName(item.owner) });
  }
  return t('输入版本号安装指定版本', 'Enter a version number to install');
}

function versionPinDialogDescription(item: ExtendedAgentUpdateInstallation): string {
  if (isClaudeNative(item)) {
    return t(
      '将在所选节点执行 claude install <版本>，不会修改默认更新通道。',
      'Runs claude install <version> on the selected node without changing the default channel.',
    );
  }
  if (isGrokNative(item)) {
    return t(
      '将在所选节点执行 grok update --version <版本>。',
      'Runs grok update --version <version> on the selected node.',
    );
  }
  if (item.owner === 'standalone_versioned') {
    return t(
      '将在所选节点下载指定版本的 {provider} 到新的独立版本目录，校验通过后自动切换档案路径。',
      'Downloads the specified {provider} version into a new standalone version directory and switches profile paths after verification.',
      { provider: item.provider_label },
    );
  }
  if (item.owner === 'npm_prefix') {
    return t(
      '将在所选节点将指定版本安装到新的发行目录，校验通过后自动切换 current 指向。',
      'Installs the specified version into a new release directory and switches the current pointer after verification.',
    );
  }
  if (PACKAGE_OWNERS.has(item.owner)) {
    const manager = packageManagerName(item.owner);
    const pkg = item.package_name ?? item.provider_label;
    return t(
      '将在所选节点通过 {manager} 安装 {pkg}@<版本>。',
      'Installs {pkg}@<version> on the selected node via {manager}.',
      { manager, pkg },
    );
  }
  return t(
    '将在所选节点安装指定版本的 {provider}。',
    'Installs the specified {provider} version on the selected node.',
    { provider: item.provider_label },
  );
}

function ChannelVersionMenu({ item, busy }: { item: ExtendedAgentUpdateInstallation; busy: boolean }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [versionInput, setVersionInput] = useState('');
  const [versionError, setVersionError] = useState<string | null>(null);
  const ch = item.channel_versions ?? null;
  const { channels, supportsVersionPin } = resolveChannelCapabilities(item);
  const activeChannel = activeChannelFor(item);
  const key = item.installation_key;

  const writesConfig = isClaudeNative(item) || isGrokNative(item);
  const sections: MenuSection[] = [];
  if (channels.length > 0) {
    sections.push({
      id: 'channels',
      label: writesConfig ? t('切换更新通道', 'Switch update channel') : t('按通道安装', 'Install from channel'),
      items: channels.map((channel) => ({
        id: channel,
        label: channel,
        meta: ch?.[channel] ? `v${ch[channel]}` : undefined,
        description: channelItemDescription(item, channel),
        checked: activeChannel === channel,
        onSelect: () => void startAgentUpdate({ installation_keys: [key], skip_busy: false, target_channel: channel }),
      })),
    });
  }
  if (supportsVersionPin) {
    const defaultVersion = item.latest_version
      ?? (activeChannel ? ch?.[activeChannel] : null)
      ?? ch?.latest
      ?? ch?.stable
      ?? ch?.next
      ?? ch?.beta
      ?? ch?.alpha
      ?? item.current_version
      ?? '';
    sections.push({
      id: 'version',
      label: t('指定版本', 'Specific version'),
      items: [
        {
          id: 'exact',
          label: t('安装指定版本…', 'Install specific version…'),
          description: versionPinMenuDescription(item),
          onSelect: () => {
            setVersionInput(defaultVersion);
            setVersionError(null);
            setDialogOpen(true);
          },
        },
      ],
    });
  }

  const channelSummary = KNOWN_CHANNELS
    .filter((c) => !!ch?.[c])
    .map((c) => `${c} v${ch![c]}`)
    .join(' · ');
  const exampleVersion = ch?.alpha ?? ch?.next ?? ch?.latest ?? ch?.stable ?? item.current_version ?? '2.0.28';

  const submitVersion = () => {
    const trimmed = versionInput.trim().replace(/^v/i, '');
    if (!SEMVER_RE.test(trimmed)) {
      setVersionError(t(
        '请输入标准版本号或预发布号，例如 0.181.0-alpha.15、2.0.28。',
        'Enter a valid semver or pre-release version, e.g. 0.181.0-alpha.15, 2.0.28.',
      ));
      return;
    }
    setDialogOpen(false);
    void startAgentUpdate({ installation_keys: [key], skip_busy: false, target_version: trimmed });
  };

  const buttonTitle = channels.length > 0 && supportsVersionPin
    ? t('切换 {provider} 更新通道或安装指定版本', 'Switch {provider} update channel or install a specific version', { provider: item.provider_label })
    : channels.length > 0
      ? t('切换 {provider} 更新通道', 'Switch {provider} update channel', { provider: item.provider_label })
      : t('安装指定版本 {provider}', 'Install specific {provider} version', { provider: item.provider_label });

  return (
    <>
      <MenuButton
        label={t('通道与版本', 'Channel & version')}
        title={buttonTitle}
        sections={sections}
        disabled={busy}
        align="end"
        className="agent-updates-channel-btn"
      />
      {supportsVersionPin && (
        <Dialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          title={t('安装指定版本 {provider}', 'Install specific {provider} version', { provider: item.provider_label })}
          description={versionPinDialogDescription(item)}
          onSubmit={submitVersion}
          footer={(
            <>
              <Button variant="quiet" onClick={() => setDialogOpen(false)}>
                {t('取消', 'Cancel')}
              </Button>
              <Button variant="primary" type="submit">
                {t('开始安装', 'Install')}
              </Button>
            </>
          )}
        >
          <div className="agent-updates-version-dialog-body">
            <Field
              label={t('目标版本号', 'Target version')}
              hint={channelSummary
                ? t('可用通道：{summary}', 'Available channels: {summary}', { summary: channelSummary })
                : t('支持标准版本号或预发布号，例如 0.181.0-alpha.15、2.0.28、0.9.2', 'Supports standard or pre-release versions, e.g. 0.181.0-alpha.15, 2.0.28, 0.9.2')}
              error={versionError}
            >
              <input
                className="input mono"
                value={versionInput}
                placeholder={exampleVersion}
                autoFocus
                onChange={(e) => {
                  setVersionInput(e.target.value);
                  if (versionError) setVersionError(null);
                }}
              />
            </Field>
          </div>
        </Dialog>
      )}
    </>
  );
}

function InstallationRow({ item: rawItem, busyLabel }: { item: AgentUpdateInstallationItem; busyLabel?: string }) {
  const item = asExtended(rawItem);
  const path = item.display_path ?? item.resolved_path;
  const status = installationStatus(rawItem);
  const action = updateAction(rawItem);
  const note = installationNote(rawItem);
  const key = item.installation_key;
  const checkLabel = status === 'uncertain' ? t('复测版本', 'Recheck version')
    : status === 'unchecked' ? t('检查', 'Check')
      : item.capability === 'managed_externally' ? t('重新扫描', 'Rescan') : t('重新检查', 'Check again');
  const isGitSource = item.check_mode === 'git_source';
  const labels = {
    check: checkLabel,
    update: t('更新', 'Update'),
    onDemand: t('检查并更新', 'Check & update'),
    reinstall: isGitSource ? t('重新构建', 'Rebuild') : t('重新安装', 'Reinstall'),
  };
  const { channels, supportsVersionPin } = resolveChannelCapabilities(item);
  const showChannelMenu = item.capability === 'auto_update'
    && status !== 'offline'
    && (channels.length > 0 || supportsVersionPin);
  const isDirtyGit = isGitSource && item.source_dirty === true;
  const localCommit = isGitSource ? shortCommit(item.source_commit) : null;
  const remoteCommit = isGitSource ? shortCommit(item.source_remote_commit) : null;
  const hasCommitChange = status === 'ok' && isGitSource && item.update_available === true
    && !!localCommit && !!remoteCommit && localCommit !== remoteCommit;
  const hasSemverArrow = status === 'ok' && item.update_available === true && !!item.latest_version
    && (!hasCommitChange || item.latest_version !== item.current_version);
  return (
    <div className="agent-updates-row" data-status={status} data-dirty={isDirtyGit ? 'true' : undefined}>
      <div className="agent-updates-row-main">
        <div className="agent-updates-row-title">
          <ProviderMark provider={item.provider} size={18} />
          <strong>{item.provider_label}</strong>
          {statusBadge(rawItem)}
          <span className="agent-updates-owner">{ownerLabel(rawItem)}</span>
          {item.dist_tag ? (
            <span className="agent-updates-channel mono">
              {t('{channel} 通道', '{channel} channel', { channel: item.dist_tag })}
            </span>
          ) : isGitSource && item.source_branch ? (
            <span className="agent-updates-channel mono" title={t('Git 分支', 'Git branch')}>
              {item.source_branch}
            </span>
          ) : null}
        </div>
        <div className="agent-updates-row-info">
          <span className="agent-updates-version mono">
            {status === 'broken' ? (
              <span className="agent-updates-version-broken">{t('无法读取版本', 'Version unreadable')}</span>
            ) : item.current_version ? (
              <span>
                {(status === 'error' || status === 'offline' || status === 'uncertain') && t('上次记录 ', 'Last known ')}
                v{item.current_version}
              </span>
            ) : localCommit ? (
              <span>{localCommit}</span>
            ) : t('版本未知', 'Unknown version')}
            {hasSemverArrow && (
              <>
                <span className="agent-updates-arrow" aria-hidden="true">→</span>
                <strong>v{item.latest_version}</strong>
              </>
            )}
            {hasCommitChange && (
              item.current_version ? (
                <span className="agent-updates-commit mono">
                  <span>{localCommit}</span>
                  <span className="agent-updates-arrow" aria-hidden="true">→</span>
                  <strong>{remoteCommit}</strong>
                </span>
              ) : (
                <>
                  <span className="agent-updates-arrow" aria-hidden="true">→</span>
                  <strong>{remoteCommit}</strong>
                </>
              )
            )}
            {!hasCommitChange && status !== 'broken' && isGitSource && item.current_version && localCommit && (
              <span className="agent-updates-commit mono">{localCommit}</span>
            )}
          </span>
          <span className="agent-updates-sep" aria-hidden="true">·</span>
          <span className="agent-updates-profiles">{item.profiles.map((p) => p.name).join(' / ')}</span>
        </div>
        {path && <div className="agent-updates-path mono" title={path}>{path}</div>}
        {note && <p className="agent-updates-note">{note}</p>}
      </div>
      <div className="agent-updates-row-actions">
        {showChannelMenu && <ChannelVersionMenu item={item} busy={!!busyLabel} />}
        <Button
          small
          variant={action === 'update' || action === 'reinstall' ? 'primary' : 'quiet'}
          icon={action === 'update' ? 'arrowDown' : 'refresh'}
          busy={!!busyLabel}
          title={busyLabel}
          onClick={() => action === 'check'
            ? void checkAgentUpdates({ installation_key: key, force: true })
            : void startAgentUpdate({ installation_keys: [key], skip_busy: false, reinstall: action === 'reinstall' })}
        >
          {busyLabel ?? labels[action]}
        </Button>
      </div>
    </div>
  );
}

function NodeGroup({ items, busy, checking }: {
  items: AgentUpdateInstallationItem[];
  busy: Map<string, string>;
  checking: boolean;
}) {
  const nodeId = items[0].node_id;
  const local = nodeId === 'local';
  const name = local ? t('本机', 'This computer') : items[0].node_name || nodeId;
  const lastCheckedAt = items.map((item) => item.checked_at).filter((v): v is string => !!v).sort().at(-1);
  const hasBusyItem = items.some((item) => busy.has(item.installation_key));
  const idleKeys = items.filter((rawItem) => {
    const item = asExtended(rawItem);
    const action = updateAction(rawItem);
    if (busy.has(item.installation_key)) return false;
    if (item.check_mode === 'git_source' && item.source_dirty === true) return false;
    if (action === 'update') return true;
    if (action === 'onDemand') {
      const confirmedUpToDate = item.last_update_result?.status === 'up_to_date'
        && item.last_update_result.to_version === item.current_version;
      return !confirmedUpToDate;
    }
    return false;
  }).map((item) => item.installation_key);
  return (
    <section className="agent-updates-node-group" aria-label={name}>
      <div className="agent-updates-node-head">
        <div className="agent-updates-node-info">
          <strong>{name}</strong>
          {lastCheckedAt && (
            <span className="agent-updates-meta" title={lastCheckedAt}>
              {t('上次检查：', 'Last checked: ')}{ago(lastCheckedAt)}
            </span>
          )}
        </div>
        <div className="agent-updates-toolbar">
          <Button small variant="quiet" icon="refresh" busy={checking} disabled={hasBusyItem}
            title={hasBusyItem ? t('该节点有正在检查或更新的项目。', 'A check or update is in progress on this node.') : undefined}
            onClick={() => void checkAgentUpdates({ node_id: nodeId, force: true })}>
            {checking ? t('检查中', 'Checking') : local ? t('检查本机', 'Check this computer') : t('检查该节点', 'Check this node')}
          </Button>
          {idleKeys.length > 0 && (
            <Button small variant="primary" icon="arrowDown"
              onClick={() => void startAgentUpdate({ installation_keys: idleKeys, skip_busy: true })}>
              {local ? t('更新本机全部空闲项', 'Update all idle on this computer') : t('更新该节点空闲项', 'Update idle on this node')} ({idleKeys.length})
            </Button>
          )}
        </div>
      </div>
      {items.map((item) => (
        <InstallationRow key={item.installation_key} item={item} busyLabel={busy.get(item.installation_key)} />
      ))}
    </section>
  );
}

function JobPanel({ job, busy, installations }: {
  job: AgentUpdateJobState;
  busy: Map<string, string>;
  installations: AgentUpdateInstallationItem[];
}) {
  const titles = {
    running: t('正在执行 Agent 更新', 'Updating Agents'),
    completed: t('最近一次 Agent 更新已完成', 'Latest Agent update finished'),
    cancelled: t('最近一次 Agent 更新已取消', 'Latest Agent update cancelled'),
    uncertain: t('Agent 更新结果核对', 'Agent update verification'),
    failed: t('最近一次 Agent 更新包含异常或阻塞项', 'Latest Agent update had issues'),
  };
  return (
    <div className="agent-updates-job" role="status" aria-live="polite">
      <div className="agent-updates-job-head">
        <strong>{titles[job.state]}</strong>
        {job.state === 'running' && job.items.some((item) => item.status === 'queued') && (
          <Button small variant="quiet" onClick={() => void cancelAgentUpdateJob(job.id)}>
            {t('取消排队', 'Cancel queued updates')}
          </Button>
        )}
      </div>
      <div className="agent-updates-job-items">
        {job.items.map((item) => {
          const key = item.installation_key;
          const installation = installations.find((entry) => entry.installation_key === key);
          // Rechecks update the installation's result for the same run, not the historical job.
          const result = installation?.last_update_result;
          const confirmedVersion = item.status === 'uncertain' && result && result.finished_at === item.finished_at
            && (result.status === 'updated' || result.status === 'up_to_date') ? result.to_version : null;
          const badge = jobItemStatusLabel(item.status);
          const node = item.node_id === 'local' ? t('本机', 'This computer') : item.node_name || installation?.node_name || item.node_id;
          return (
            <div key={key} className="agent-updates-job-item">
              <div className="agent-updates-job-item-head">
                <ProviderMark provider={item.provider} size={15} />
                <strong>{node} · {item.provider_label}</strong>
                {confirmedVersion ? (
                  <Pill tone="ended">{t('已复测', 'Rechecked')} v{confirmedVersion}</Pill>
                ) : (
                  <Pill tone={badge.tone}>{badge.label}</Pill>
                )}
                {!confirmedVersion && item.message && (
                  <span className="agent-updates-job-msg">{localizeResultMessage(item.message)}</span>
                )}
                {item.status === 'uncertain' && installation && !confirmedVersion && (
                  <Button small variant="quiet" icon="refresh" busy={busy.has(key)} title={busy.get(key)}
                    onClick={() => void checkAgentUpdates({ installation_key: key, force: true })}>
                    {busy.get(key) ?? t('重新检查确认版本', 'Recheck to confirm version')}
                  </Button>
                )}
              </div>
              {item.blockers.length > 0 && (
                <ul className="agent-updates-job-blockers">
                  {item.blockers.map((blocker, idx) => (
                    <li key={idx}>
                      {blocker.message}
                      {blocker.detail ? <span className="mono"> ({blocker.detail})</span> : null}
                    </li>
                  ))}
                </ul>
              )}
              {item.log.trim().length > 0 && (
                <details className="agent-updates-log">
                  <summary>{t('查看输出日志', 'View output log')}</summary>
                  <pre className="mono">{item.log}</pre>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AgentUpdatesSection() {
  useLocale();
  const { inventory, activeJob, loading, checkingNodes, checkingKeys, startingKeys, error } = useAgentUpdates(true);
  const installations = inventory?.installations ?? [];
  const jobs = [...(inventory?.active_jobs ?? (inventory?.active_job ? [inventory.active_job] : []))];
  if (activeJob && !jobs.some((job) => job.id === activeJob.id)) jobs.push(activeJob);

  const groups = new Map<string, AgentUpdateInstallationItem[]>();
  const busy = new Map<string, string>();
  for (const item of installations) {
    const key = item.installation_key;
    const group = groups.get(item.node_id);
    if (group) group.push(item);
    else groups.set(item.node_id, [item]);
    if (checkingNodes.has(item.node_id) || checkingKeys.has(key)) busy.set(key, t('检查中', 'Checking'));
    if (startingKeys.has(key) || item.updating) busy.set(key, t('更新中', 'Updating'));
  }
  for (const job of jobs) {
    if (job.state !== 'running') continue;
    for (const item of job.items) {
      if (!item.finished_at) busy.set(item.installation_key, jobItemStatusLabel(item.status).label);
    }
  }

  return (
    <section className="app-updates-card agent-updates-card" aria-labelledby="agent-updates-title">
      <div className="agent-updates-head">
        <div>
          <h3 id="agent-updates-title" className="agent-updates-title">
            {t('Agent 运行时更新', 'Agent CLI updates')}
          </h3>
          <p className="agent-updates-lede">
            {t(
              '检查本机与远端的 Agent 版本。批量更新只作用于所选节点，并跳过使用中的安装项。',
              'Check local and remote Agent versions. Bulk updates apply only to the selected node and skip busy installations.',
            )}
          </p>
        </div>
        {groups.size > 1 && (
          <Button small variant="quiet" icon="refresh" disabled={busy.size > 0}
            title={busy.size ? t('检查或更新正在进行，仍可单独检查空闲节点。', 'A check or update is in progress. You can still check idle nodes separately.') : undefined}
            onClick={() => void checkAgentUpdates({ force: true })}>
            {t('检查全部', 'Check all')}
          </Button>
        )}
      </div>
      <ErrorNote error={error} onRetry={() => void loadAgentUpdatesInventory()} />
      {loading && !inventory ? (
        <Loading />
      ) : inventory && !installations.length ? (
        <p className="agent-updates-empty">
          {t('尚未配置任何 Agent 档案。添加 Agent 后即可在此集中管理更新。', 'No Agent profiles configured yet.')}
        </p>
      ) : (
        [...groups].map(([nodeId, items]) => (
          <NodeGroup key={nodeId} items={items} busy={busy} checking={checkingNodes.has(nodeId)} />
        ))
      )}
      {jobs.map((job) => <JobPanel key={job.id} job={job} busy={busy} installations={installations} />)}
    </section>
  );
}
