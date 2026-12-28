import { useLocale, t } from './lib-i18n.ts';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { toApiError, type ApiError } from './lib-api.ts';
import { useReducedMotion } from './lib-hooks.ts';
import { errorHint, localizeBackendErrorMessage, type Tone } from './lib-labels.ts';
import { toast, toasts, useStore } from './lib-store.ts';
import { Glyph, Icon, type IconName } from './ui-icons.tsx';
import { Pebble } from './ui-avatar.tsx';
import { Tip } from './ui-tip.tsx';
import type { PresenceState } from './lib-types.ts';
import { errorPresentation } from './lib-failure-presentation.ts';
export { Select, type SelectProps } from './ui-select.tsx';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'danger' | 'quiet' | 'plum';
  small?: boolean;
  busy?: boolean;
  icon?: IconName;
  iconOnly?: boolean;
};

export function Button({
  variant,
  small,
  busy,
  icon,
  iconOnly,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  useLocale();
  const cls = ['btn', variant, small && 'sm', iconOnly && 'icon', className]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      type={type}
      className={cls}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? (
        <span className="dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ) : icon ? (
        <Icon name={icon} size={small ? 15 : 17} />
      ) : null}
      {iconOnly ? <span className="sr">{children}</span> : children}
    </button>
  );
}

export function Pill({
  tone,
  children,
  large,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  large?: boolean;
  title?: string;
}) {
  useLocale();
  return (
    <span className={'pill' + (large ? ' lg' : '')} data-tone={tone} title={title}>
      <Glyph tone={tone} />
      {children}
    </span>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  group = false,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  group?: boolean;
}) {
  useLocale();
  const labelId = useId();
  // A label may name one input; wrapping a button group forwards hover and clicks
  // to its first button, even when a different option is selected.
  const Container = group ? 'div' : 'label';
  return (
    <Container className="field" role={group ? 'group' : undefined} aria-labelledby={group ? labelId : undefined}>
      <span id={group ? labelId : undefined}>{label}</span>
      {children}
      {error ? <span className="err">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </Container>
  );
}

export function Notice({
  tone = 'muted',
  title,
  children,
  detail,
  action,
  icon,
  hint,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
  /** Secondary explanation, shown when the icon is hovered or focused. */
  hint?: string;
}) {
  useLocale();
  const mark = (
    <Icon
      name={icon ?? (tone === 'bad' || tone === 'wait' ? 'alert' : tone === 'accepted' ? 'check' : 'info')}
      size={18}
    />
  );
  return (
    <div className="notice" data-tone={tone} role={tone === 'bad' ? 'alert' : undefined}>
      {hint ? (
        <Tip label={hint} side="top" align="start" wide>
          <span className="notice-hint" role="img" aria-label={hint} tabIndex={0}>{mark}</span>
        </Tip>
      ) : mark}
      <div className="body">
        {title ? <b>{title}</b> : null}
        {children ? <div>{children}</div> : null}
        {detail ? <div className="detail">{detail}</div> : null}
      </div>
      {action}
    </div>
  );
}

export function ErrorNote({
  error,
  onRetry,
  onDismiss,
  dismissible = true,
  title,
}: {
  error: ApiError | undefined | null;
  onRetry?: () => void;
  onDismiss?: () => void;
  dismissible?: boolean;
  title?: string;
}) {
  useLocale();
  const [dismissedError, setDismissedError] = useState<ApiError | null>(null);
  if (!error || dismissedError === error) return null;
  const dismiss = onDismiss ?? (dismissible ? () => setDismissedError(error) : undefined);
  const uncertain = error.uncertain;
  const failure = errorPresentation(error, { uncertain, rejected: !uncertain });
  return (
    <Notice
      tone={uncertain ? 'unknown' : 'bad'}
      title={title ?? failure?.label ?? (uncertain ? t("结果未确认", "Outcome unconfirmed") : t("操作未完成", "Action incomplete"))}
      detail={
        <>
          <span className="mono">{error.code}</span> · {localizeBackendErrorMessage(error.code, error.message)}
          {uncertain && error.tracked ? t(" · 原请求编号已保留在「未确认的操作」中", " · Original request saved in Unconfirmed operations") : ''}
        </>
      }
      action={
        onRetry && dismiss ? (
          <div className="row wrap-row">
            <Button small onClick={onRetry} icon="refresh">{t("重新读取", "Refresh")}</Button>
            <Button small variant="quiet" onClick={dismiss}>{t("忽略", "Dismiss")}</Button>
          </div>
        ) : onRetry ? (
          <Button small onClick={onRetry} icon="refresh">{t("重新读取", "Refresh")}</Button>
        ) : dismiss ? (
          <Button small variant="quiet" onClick={dismiss}>{t("忽略", "Dismiss")}</Button>
        ) : undefined
      }
    >
      {failure ? null : errorHint[error.code] ?? (uncertain
        ? t("尚未确认本次操作的结果。", "The operation outcome has not been confirmed.")
        : t("本次操作未完成，具体原因见下方。", "The operation did not complete; see the reason below."))}
    </Notice>
  );
}

export function Empty({
  title,
  children,
  action,
  state = 'standby',
  seedId = 'crossnode',
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  state?: PresenceState;
  seedId?: string;
}) {
  useLocale();
  return (
    <div className="empty">
      <Pebble seedId={seedId} state={state} size={64} />
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

export function Loading({ label = t("读取中", "Loading") }: { label?: string }) {
  useLocale();
  return (
    <div className="stack" aria-busy="true" aria-live="polite">
      <span className="loading-line">{label}…</span>
      <div className="skeleton" />
      <div className="skeleton" style={{ minHeight: 40, opacity: 0.6 }} />
    </div>
  );
}

export type DialogLayout = 'auto' | 'fixed' | 'drawer';
export type DialogHeight = 'sm' | 'md' | 'lg';

const DIALOG_EASE_DURATION = 190;
const DIALOG_EASE = 'cubic-bezier(.2, .8, .2, 1)';

function readDialogHeight(dialog: HTMLDialogElement): number {
  const computed = Number.parseFloat(getComputedStyle(dialog).height);
  return Number.isFinite(computed) && computed > 0 ? computed : dialog.offsetHeight;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  headerActions,
  subHeader,
  children,
  footer,
  wide,
  layout = 'auto',
  height = 'md',
  lockMinHeight = false,
  className,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Controls beside the close button. Kept outside the heading so they do not join the dialog's name. */
  headerActions?: ReactNode;
  subHeader?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  layout?: DialogLayout;
  height?: DialogHeight;
  /** For `layout="auto"`: keeps the highest height reached while open so refreshes or short loading states never collapse and bounce. */
  lockMinHeight?: boolean;
  className?: string;
  onSubmit?: () => void;
}) {
  useLocale();
  const ref = useRef<HTMLDialogElement>(null);
  const bodyContentRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    return () => {
      if (open && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    const content = bodyContentRef.current;
    if (!open || layout !== 'auto' || !dialog) {
      dialog?.style.removeProperty('--dlg-min-h');
      return;
    }
    if (!content || typeof ResizeObserver === 'undefined') return;
    let currentHeight = readDialogHeight(dialog);
    let peak = lockMinHeight ? currentHeight : 0;
    if (lockMinHeight && peak > 0) {
      dialog.style.setProperty('--dlg-min-h', `${Math.ceil(peak)}px`);
    }
    let animation: Animation | null = null;
    let armed = false;
    const raf = requestAnimationFrame(() => {
      if (!dialog.open) return;
      currentHeight = readDialogHeight(dialog);
      if (lockMinHeight && currentHeight > peak) {
        peak = currentHeight;
        dialog.style.setProperty('--dlg-min-h', `${Math.ceil(peak)}px`);
      }
      armed = true;
    });
    const observer = new ResizeObserver(() => {
      if (!dialog.open) return;
      const from = animation ? readDialogHeight(dialog) : currentHeight;
      if (animation) {
        animation.cancel();
        animation = null;
      }
      const natural = readDialogHeight(dialog);
      if (lockMinHeight && natural > peak) {
        peak = natural;
        dialog.style.setProperty('--dlg-min-h', `${Math.ceil(peak)}px`);
      }
      const next = readDialogHeight(dialog);
      currentHeight = next;
      if (!armed || reducedMotion || Math.abs(next - from) < 2 || document.hidden || !dialog.animate) {
        return;
      }
      animation = dialog.animate(
        [{ height: `${from}px` }, { height: `${next}px` }],
        { duration: DIALOG_EASE_DURATION, easing: DIALOG_EASE },
      );
      const active = animation;
      active.onfinish = active.oncancel = () => {
        if (animation === active) animation = null;
      };
    });
    observer.observe(content);
    const onResize = () => {
      if (animation) {
        animation.cancel();
        animation = null;
      }
      if (dialog.open) currentHeight = readDialogHeight(dialog);
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      animation?.cancel();
      dialog.style.removeProperty('--dlg-min-h');
    };
  }, [open, layout, lockMinHeight, reducedMotion]);
  return (
    <dialog
      ref={ref}
      className={[
        'dlg',
        `dlg-${layout}`,
        layout === 'fixed' ? `dlg-h-${height}` : '',
        wide ? 'wide' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => open && onClose()}
    >
      {open ? (
        <form
          method="dialog"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit?.();
          }}
        >
          <header>
            <div className="row">
              <h2 id={titleId} className="grow">
                {title}
              </h2>
              {headerActions}
              <Button variant="quiet" small iconOnly icon="close" onClick={onClose}>{t("关闭", "Close")}</Button>
            </div>
            {description ? <p>{description}</p> : null}
          </header>
          {subHeader ? <div className="dlg-subhead">{subHeader}</div> : null}
          <div className="dlg-body">
            {layout === 'auto' ? (
              <div ref={bodyContentRef} className="dlg-body-content">
                {children}
              </div>
            ) : (
              children
            )}
          </div>
          {footer ? <footer>{footer}</footer> : null}
        </form>
      ) : null}
    </dialog>
  );
}

export interface TabItem {
  id: string;
  label: ReactNode;
  count?: number;
}
export function Tabs({
  items,
  value,
  onChange,
  label,
}: {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
}) {
  useLocale();
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = items.findIndex((item) => item.id === value);
    const next =
      event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const item = items[(next + items.length) % items.length];
    onChange(item.id);
    (event.currentTarget.querySelector('[data-tab="' + item.id + '"]') as HTMLElement | null)?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          data-tab={item.id}
          aria-selected={item.id === value}
          tabIndex={item.id === value ? 0 : -1}
          onClick={() => onChange(item.id)}
        >
          {item.label}
          {item.count !== undefined ? <span className="n">{item.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Meter({
  label,
  value,
  max,
  hot,
  unlimitedLabel,
}: {
  label: string;
  value: number;
  max: number | null;
  hot?: boolean;
  unlimitedLabel?: string;
}) {
  useLocale();
  if (max === null) return <div className="meter"><span className="lbl">{label}<span><b>{value}</b> · {unlimitedLabel ?? t('未设上限', 'No limit set')}</span></span></div>;
  const segmented = max <= 12;
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div
      className={'meter' + (hot || ratio >= 0.85 ? ' hot' : '')}
      role="meter"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
    >
      <span className="lbl">
        {label}
        <span>
          <b>{value}</b> / {max}
        </span>
      </span>
      {segmented ? (
        <span className="bar" aria-hidden="true">
          {Array.from({ length: max }, (_, i) => (
            <i key={i} className={i < value ? 'on' : undefined} />
          ))}
        </span>
      ) : (
        <span className="bar cont" aria-hidden="true">
          <i style={{ width: ratio * 100 + '%' }} />
        </span>
      )}
    </div>
  );
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  useLocale();
  return (
    <span className="mono" title={title}>
      {children}
    </span>
  );
}

export function CopyId({ value }: { value: string }) {
  useLocale();
  const [done, setDone] = useState(false);
  return (
    <span className="row" style={{ gap: 4, display: 'inline-flex' }}>
      <span className="mono">{value}</span>
      <button
        type="button"
        className="btn quiet sm icon"
        style={{ height: 22, width: 22 }}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          });
        }}
        aria-label={t("复制 ", "Copy ") + value}
      >
        <Icon name={done ? 'check' : 'copy'} size={13} />
      </button>
    </span>
  );
}

export function Toasts() {
  useLocale();
  const list = useStore(toasts);
  return (
    <div className="toasts" aria-live="polite" role="status">
      {list.map((t) => (
        <div key={t.id} className="toast" data-tone={t.tone}>
          <i>
            <Icon name={t.tone === 'bad' ? 'alert' : t.tone === 'ok' ? 'check' : 'info'} size={16} />
          </i>
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/** Busy/error bookkeeping for one-or-more user actions. Errors stay visible until cleared. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(
    async <T,>(key: string, work: () => Promise<T>, success?: string): Promise<T | undefined> => {
      setBusy(key);
      setError(null);
      try {
        const result = await work();
        if (success) toast(success, 'ok');
        return result;
      } catch (caught) {
        const failure = toApiError(caught);
        setError(failure);
        if (failure.uncertain) {
          toast(
            failure.tracked
              ? t("结果未确认：已保留原请求，请先核对", "Outcome unconfirmed. Check the original request before retrying.")
              : t("结果未确认：请先核对当前状态", "Outcome unconfirmed. Check current status before retrying."),
            'bad',
          );
        }
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [],
  );
  const clear = useCallback(() => setError(null), []);
  return { busy, error, run, clear };
}
