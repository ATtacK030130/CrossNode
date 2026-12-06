import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useId } from 'react';
import { Notice } from './ui-kit.tsx';

export function ContextContinuation({
  selected,
  resultUnknown,
  retryableConfiguration = false,
  onChange,
}: {
  selected: boolean;
  resultUnknown: boolean;
  retryableConfiguration?: boolean;
  onChange: (value: boolean) => void;
}) {
  useChatLocale();
  const descriptionId = useId();
  return (
    <Notice
      tone={selected ? 'muted' : retryableConfiguration ? 'wait' : 'unknown'}
      title={selected ? tr("已选择新上下文，可继续发送", "New context selected. You can send a message.") :
        resultUnknown ? tr("上一条消息的结果未确认", "Previous message outcome unconfirmed") : retryableConfiguration ? tr("配置已更新，可先重试续接", "Settings updated. Try resuming first.") : tr("上一段上下文无法继续", "Previous context cannot be resumed")}
    >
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
