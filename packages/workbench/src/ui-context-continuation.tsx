import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { continuationNotice, type ContinuationKind } from './lib-context-continuation.ts';
import { Button, Notice } from './ui-kit.tsx';

/** One line on whether the chat can go on, and one button for the way out. Only `unavailable` blocks sending. */
export function ContextContinuation({ kind, selected, onChange }: {
  kind: ContinuationKind;
  /** The next message starts a new context. */
  selected: boolean;
  onChange: (value: boolean) => void;
}) {
  useChatLocale();
  const { text, hint, tone } = continuationNotice(kind, selected);
  const required = kind === 'unavailable' && !selected;
  return (
    <Notice
      tone={tone}
      title={<span aria-live="polite">{text}</span>}
      hint={hint}
      action={
        <Button small variant={required ? 'primary' : 'quiet'} onClick={() => onChange(!selected)}>
          {selected ? tr('撤销', 'Undo')
            : required ? tr('用新上下文继续', 'Continue in a new context')
              : tr('改用新上下文', 'Use a new context')}
        </Button>
      }
    />
  );
}
