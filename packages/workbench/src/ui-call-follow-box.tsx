import { useEffect, useRef, useState, type RefObject } from 'react';
import { acceptsAttachmentDrag, isSplitDragTransfer, readAttachmentTransfer } from './lib-attachment-drop.ts';
import { attachmentLimitsForProvider, type AttachmentCapabilities, type AttachmentLimits } from './lib-chat-attachments.ts';
import type { createComposerKeys } from './lib-composer-keys.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { CallSeatMenu, permissionText, type CallSeatMenuPatch } from './ui-call-seat-menu.tsx';
import type { CallSeatDraft } from './ui-agent-call.tsx';
import { useChatAttachments } from './ui-chat-attachments.tsx';
import { Button } from './ui-kit.tsx';
import { SeatPocket } from './ui-seat-pocket.tsx';

/** Files dropped anywhere on the collaborator panel are for that collaborator. */
function usePanelDrop(anchor: RefObject<HTMLElement | null>, receive: (transfer: DataTransfer) => boolean, enabled: boolean) {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(receive);
  latest.current = receive;
  useEffect(() => {
    const panel = anchor.current?.closest<HTMLElement>('.call-panel');
    if (!panel || !enabled) return;
    const accepts = (event: DragEvent) =>
      !!event.dataTransfer && !isSplitDragTransfer(event.dataTransfer) && acceptsAttachmentDrag(event.dataTransfer);
    const over = (event: DragEvent) => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'copy';
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node) || !panel.contains(event.relatedTarget)) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      setDragging(false);
      if (!accepts(event) || !latest.current(event.dataTransfer!)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    panel.addEventListener('dragover', over);
    panel.addEventListener('dragleave', leave);
    panel.addEventListener('drop', drop);
    return () => {
      setDragging(false);
      panel.removeEventListener('dragover', over);
      panel.removeEventListener('dragleave', leave);
      panel.removeEventListener('drop', drop);
    };
  }, [anchor, enabled]);
  return dragging;
}

/** The collaborator panel's message box: the agent's face holds its settings and files, as in the composer's capsules. */
export function CallFollowBox({ projectId, draftKey, profile, seat, changed, text, onText, keys, blocked, placeholder, running, sending, busy, onUpdate, onSubmit }: {
  projectId: string;
  draftKey: string;
  profile: { id: string; name: string; provider: string };
  /** The settings the next follow-up runs with; null when this collaborator cannot be asked again. */
  seat: CallSeatDraft | null;
  /** Those settings differ from the last call's. */
  changed: boolean;
  text: string;
  onText: (value: string) => void;
  keys: ReturnType<typeof createComposerKeys>;
  /** Why nothing can be sent at all. */
  blocked?: string;
  placeholder: string;
  running: boolean;
  sending: boolean;
  busy: boolean;
  onUpdate: (patch: CallSeatMenuPatch) => void;
  onSubmit: (attachmentIds: string[]) => Promise<boolean>;
}) {
  useLocale();
  const limits = attachmentLimitsForProvider(
    profile.provider,
    (seat?.profile as { attachment_limits?: Partial<AttachmentLimits> } | undefined)?.attachment_limits,
    (seat?.profile as { attachment_capabilities?: AttachmentCapabilities } | undefined)?.attachment_capabilities,
  );
  const attachments = useChatAttachments(projectId, limits, 'call-follow:' + draftKey);
  const form = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const token = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const name = profile.name;
  const receive = (transfer: DataTransfer) => {
    const incoming = readAttachmentTransfer(transfer);
    if (!incoming.handled) return false;
    if (incoming.error) attachments.reportError(incoming.error);
    else attachments.add(incoming.files);
    input.current?.focus();
    return true;
  };
  const dragging = usePanelDrop(form, receive, !blocked);
  const waiting = attachments.items.length > 0 && !attachments.ready;
  const canSend = (!!text.trim() || attachments.items.length > 0) && !waiting && !blocked && !busy && !sending;
  const send = async () => {
    if (!canSend) return;
    // Anything added while this is on its way belongs to the next message.
    const sent = attachments.items.map((item) => item.key);
    if (await onSubmit(attachments.ids)) attachments.removeMany(sent);
  };
  const settings = seat && [seat.model ?? seat.profile.model, seat.effort, permissionText(seat.permissionMode)].filter(Boolean).join(' · ');
  return (
    <>
      <form ref={form} className="call-panel-follow" data-provider={profile.provider} data-disabled={blocked ? '1' : undefined}
        onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <input
          ref={picker}
          className="chat-attachment-input"
          type="file"
          multiple
          aria-label={tr('给 {0} 选择附件', 'Choose attachments for {0}', { 0: name })}
          disabled={!!blocked}
          onChange={(event) => {
            attachments.add(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
            input.current?.focus();
          }}
        />
        <SeatPocket
          profile={profile}
          tokenRef={token}
          attachments={attachments}
          disabled={!!blocked || sending}
          notes={seat && seat.permissionMode !== 'full_access' ? [permissionText(seat.permissionMode)] : []}
          locked={!!seat && seat.permissionMode !== 'full_access'}
          settingsOpen={menuOpen}
          onSettings={setMenuOpen}
          onPick={() => picker.current?.click()}
        />
        <textarea
          ref={input}
          className="call-panel-input"
          rows={1}
          value={text}
          disabled={!!blocked}
          placeholder={placeholder}
          aria-label={running ? tr('向 {0} 插话', 'Message {0}', { 0: name }) : tr('继续追问 {0}', 'Follow up with {0}', { 0: name })}
          onChange={(event) => onText(event.target.value)}
          onPaste={(event) => { if (receive(event.clipboardData)) event.preventDefault(); }}
          onCompositionStart={() => keys.compositionStart()}
          onCompositionEnd={() => keys.compositionEnd()}
          onKeyUp={(event) => keys.keyUp(event)}
          onKeyDown={(event) => {
            const next = keys.keyDown({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, repeat: event.repeat,
              isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode });
            if (next === 'native') return;
            event.preventDefault();
            if (next === 'send') void send();
          }}
        />
        <Button type="submit" className="call-panel-send" small variant="primary" icon="send" iconOnly busy={sending} disabled={!canSend}
          title={waiting ? tr('附件传完才能发送', 'Waiting for attachments') : undefined}>
          {running ? tr('发送插话', 'Send message') : tr('发送追问', 'Send follow-up')}
        </Button>
        {menuOpen && seat ? <CallSeatMenu seat={{ ...seat, reusesContext: undefined }} anchor={token} onUpdate={onUpdate} onClose={() => setMenuOpen(false)} /> : null}
      </form>
      {settings && !blocked ? (
        <div className="call-panel-settings">
          <span title={settings}>{changed ? tr('下次追问使用：', 'Next follow-up uses: ') : tr('沿用上次设置：', 'Same settings as last time: ')}{settings}</span>
          <button type="button" className="call-panel-link" onClick={() => setMenuOpen(true)}>{tr('改设置', 'Change')}</button>
        </div>
      ) : null}
      {dragging ? (
        <div className="call-panel-drop" aria-hidden="true"><span>{tr('松开，添加到给 {0} 的消息', 'Drop to add to your message for {0}', { 0: name })}</span></div>
      ) : null}
    </>
  );
}
