import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useId, type ReactNode } from 'react';
import { Notice } from './ui-kit.tsx';

export function ContextContinuation({
  selected,
  resultUnknown,
  retryableConfiguration = false,
  recoveryFallback = false,
  title,
  children,
  onChange,
}: {
  selected: boolean;
  resultUnknown: boolean;
  retryableConfiguration?: boolean;
  recoveryFallback?: boolean;
  /** Replaces the default heading while the original context is still the default choice. */
  title?: string;
  children?: ReactNode;
  onChange: (value: boolean) => void;
}) {
  useChatLocale();
  const descriptionId = useId();
  return (
    <Notice
      tone={selected ? 'muted' : (retryableConfiguration || recoveryFallback) ? 'wait' : 'unknown'}
      title={selected ? tr("已选择新上下文，可继续发送", "New context selected. You can send a message.") : title ? title :
        recoveryFallback ? tr("原上下文暂未恢复，可直接重试或改用新上下文", "Previous context could not be resumed yet. Retry or start a new context.") :
        resultUnknown ? tr("上一条消息的结果未确认", "Previous message outcome unconfirmed") : retryableConfiguration ? tr("配置已更新，可先重试续接", "Settings updated. Try resuming first.") : tr("上一段上下文无法继续", "Previous context cannot be resumed")}
    >
      {children && !selected ? <div>{children}</div> : null}
      <div className="chat-context-choice">
        <label className="check">
          <input type="checkbox" checked={selected}
            aria-describedby={descriptionId}
            onChange={event => onChange(event.target.checked)} />
          <span>{tr("下一条消息使用新上下文", "Start a new context with the next message")}</span>
        </label>
        <p id={descriptionId}>{tr("保留聊天记录，重新开始模型上下文。", "Keep chat history and start a fresh model context.")}</p>
      </div>
    </Notice>
  );
}
