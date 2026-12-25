import { t as tr, useLocale } from './lib-i18n.ts';
import type { CallSeatDraft } from './ui-agent-call.tsx';
import { AgentFace } from './ui-pixel-mascot.tsx';

/** Stands in for the called agents' capsules while their code loads, at the same size, so the
 * composer does not change shape when the real ones take over. */
export function CallTargetsPlaceholder({ seats }: { seats: CallSeatDraft[] }) {
  useLocale();
  return (
    <div className="call-targets" aria-busy="true">
      {seats.map((seat) => (
        <div key={seat.key} className="call-seg" data-provider={seat.profile.provider}>
          <span className="pk-token">
            <span className="pk-disc">
              <span className="pk-face"><AgentFace profile={seat.profile} size={22} /></span>
            </span>
          </span>
          <span className="call-target-input" style={{ whiteSpace: 'pre-wrap', overflow: 'hidden', ...(seat.text ? {} : { color: 'var(--ink-3)' }) }}>
            {seat.text || tr('发给 {0} 的内容…', 'For {0}…', { 0: seat.profile.name })}
          </span>
        </div>
      ))}
    </div>
  );
}
