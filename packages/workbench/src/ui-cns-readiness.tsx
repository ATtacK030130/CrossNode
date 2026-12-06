import { t, useLocale } from './lib-i18n.ts';
import { clock } from './lib-format.ts';
import type { NodeRecord } from './lib-types.ts';
import { Pill } from './ui-kit.tsx';

/** SSH reachability and CNS readiness are separate facts. Version identifiers
 * describe different components and must not be compared with each other. */
export function CnsReadiness({
  connected,
  readiness,
  compact = false,
}: {
  connected: boolean;
  readiness?: NodeRecord['runtime_readiness'];
  compact?: boolean;
}) {
  useLocale();
  const state = readiness?.state ?? 'unchecked';
  const phases = {
    checking: t('正在检查 CNS', 'Checking CNS'),
    uploading: t('正在更新 CNS', 'Updating CNS'),
    verifying: t('正在校验 CNS', 'Verifying CNS'),
    connecting: t('正在连接 CNS', 'Connecting CNS'),
  };
  const label = !connected
    ? t('CNS 未连接', 'CNS disconnected')
    : state === 'ready'
      ? t('CNS 可用', 'CNS ready')
      : state === 'failed'
        ? t('CNS 准备失败', 'CNS preparation failed')
        : state === 'checking'
          ? phases[readiness?.phase ?? 'checking']
          : t('CNS 待检查', 'CNS not checked');
  const versions =
    readiness?.desired_version || readiness?.installed_version || readiness?.running_version;
  return (
    <div className="stack tight">
      <div role="status" aria-live="polite">
        <Pill
          tone={
            !connected
              ? 'muted'
              : state === 'ready'
                ? 'ended'
                : state === 'failed'
                  ? 'bad'
                  : state === 'checking'
                    ? 'wait'
                    : 'muted'
          }
        >
          {label}
        </Pill>
      </div>
      {compact ? null : <>
      {connected && state === 'failed' && readiness?.error?.message ? (
        <span className="muted wrap">{readiness.error.message}</span>
      ) : null}
      {readiness?.checked_at ? (
        <span className="muted" style={{ fontSize: 11.5 }}>
          {t('上次验证：', 'Last verified: ')}
          {clock(readiness.checked_at)}
        </span>
      ) : null}
      {versions ? (
        <details style={{ fontSize: 11.5 }}>
          <summary>{t('CNS 版本详情', 'CNS version details')}</summary>
          <dl className="kv" style={{ marginTop: 8 }}>
            {readiness?.desired_version ? (
              <>
                <dt>{t('目标组件包', 'Required bundle')}</dt>
                <dd className="mono wrap">{readiness.desired_version}</dd>
              </>
            ) : null}
            {readiness?.installed_version ? (
              <>
                <dt>{t('已验证组件包', 'Verified bundle')}</dt>
                <dd className="mono wrap">{readiness.installed_version}</dd>
              </>
            ) : null}
            {readiness?.running_version ? (
              <>
                <dt>{connected && state === 'ready'
                  ? t('已连接控制服务', 'Connected controller')
                  : t('上次连接的控制服务', 'Last connected controller')}</dt>
                <dd className="mono wrap">{readiness.running_version}</dd>
              </>
            ) : null}
            {readiness?.service_epoch ? (
              <>
                <dt>{t('服务实例', 'Service instance')}</dt>
                <dd className="mono wrap">{readiness.service_epoch}</dd>
              </>
            ) : null}
            {readiness?.bundle_directory ? (
              <>
                <dt>{t('组件目录', 'Bundle directory')}</dt>
                <dd className="mono wrap">{readiness.bundle_directory}</dd>
              </>
            ) : null}
          </dl>
        </details>
      ) : null}
      </>}
    </div>
  );
}
