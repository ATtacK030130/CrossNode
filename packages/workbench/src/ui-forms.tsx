import { useLocale, t } from './lib-i18n.ts';
import { useRef, useState, type ReactNode } from 'react';
import { Icon } from './ui-icons.tsx';

/** Multi-select as pill chips. Values are kept in the caller's order of selection. */
export function ChipSet<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled,
}: {
  options: Array<{ id: T; label: ReactNode; title?: string; disabled?: boolean }>;
  value: T[];
  onChange: (next: T[]) => void;
  label: string;
  disabled?: boolean;
}) {
  useLocale();
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map((option) => {
        const on = value.includes(option.id);
        return (
          <button
            key={option.id}
            type="button"
            className="chip"
            aria-pressed={on}
            title={option.title}
            disabled={disabled || option.disabled}
            onClick={() => onChange(on ? value.filter((v) => v !== option.id) : [...value, option.id])}
          >
            {on ? <Icon name="check" size={13} /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Single choice as a segmented pill control. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Array<[T, ReactNode]>;
  value: T;
  onChange: (next: T) => void;
  label: string;
}) {
  useLocale();
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Steps({ items, current }: { items: string[]; current: number }) {
  useLocale();
  return (
    <div className="steps" aria-label={t("步骤", "Step")}>
      {items.map((item, index) => (
        <span key={item} className="row" style={{ gap: 6 }}>
          {index ? <span className="bar" aria-hidden="true" /> : null}
          <span
            className="st"
            data-on={index === current ? '1' : '0'}
            data-done={index < current ? '1' : '0'}
            aria-current={index === current ? 'step' : undefined}
          >
            <i>{index < current ? '✓' : index + 1}</i>
            {item}
          </span>
        </span>
      ))}
    </div>
  );
}

/** Click-or-drop file picker. Reading happens locally; nothing is uploaded until the caller submits. */
export function FileDrop({
  accept,
  multiple,
  directory,
  onFiles,
  children,
}: {
  accept?: string;
  multiple?: boolean;
  directory?: boolean;
  onFiles: (files: File[]) => void;
  children: ReactNode;
}) {
  useLocale();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className="drop"
      role="button"
      tabIndex={0}
      style={over ? { borderColor: 'var(--ink-2)', color: 'var(--ink)' } : undefined}
      onClick={() => input.current?.click()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          input.current?.click();
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onFiles([...event.dataTransfer.files]);
      }}
    >
      {children}
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        {...(directory ? { webkitdirectory: '' } : {})}
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
    </div>
  );
}

/** Canonical padded base64 of raw bytes, as the backend validates it. */
export async function fileBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Lines → trimmed non-empty entries. */
export function lines(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function isAbsolutePath(value: string) {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value);
}
