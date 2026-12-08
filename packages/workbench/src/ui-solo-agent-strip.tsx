import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useNow } from './lib-hooks.ts';
import { compactDuration, responseElapsed, responseTimingIsLive, type ConversationResponseTiming } from './lib-conversation-timing.ts';
import { formatDisplayModel } from './lib-model-display.ts';
import type { Appearance, PresenceState } from './lib-types.ts';
import type { Tone } from './lib-labels.ts';
import { Avatar } from './ui-avatar.tsx';
import type { ReactNode } from 'react';
import './styles-team-strip.css';

export interface SoloAgentStripProps {
  profileId: string;
  provider?: string;
  name: string;
  model?: string | null;
  state: PresenceState;
  activityLabel: string;
  timing?: ConversationResponseTiming;
  activityPhase?: string;
  activityTone: Tone;
  activityDetail?: string;
  appearance?: Appearance | null;
  account?: ReactNode;
  /** Conversation whose thumbs-up celebrations this character plays. */
  celebrationScope?: string;
  /** True while waiting for the user to answer a pending question. */
  waitingForUser?: boolean;
  /** Timestamp of the last conversation activity for detecting long-idle poses. */
  idleSince?: string | null;
}

const LONG_IDLE_THRESHOLD_MS = 10 * 60 * 1000;

/** The same character surface as a team, with activity supplied by the recorded turn. */
export function SoloAgentStrip({ profileId, provider, name, model, state, activityLabel, activityPhase, activityTone, appearance, timing, account, celebrationScope, waitingForUser = false, idleSince }: SoloAgentStripProps) {
  useChatLocale();
  const isCalmIdle = (state === 'standby' || state === 'completed') && !waitingForUser;
  const idleNow = useNow(60000, isCalmIdle && !!idleSince);
  const idleSinceMs = idleSince ? Date.parse(idleSince) : Number.NaN;
  const longIdle = state === 'stale' || (isCalmIdle && Number.isFinite(idleSinceMs) && idleNow - idleSinceMs >= LONG_IDLE_THRESHOLD_MS);
  const displayModel = formatDisplayModel(model, provider);
  return <section className="team-strip solo-agent-strip" aria-label={tr("当前 Agent 状态", "Current agent status")}>
    <div className="ts-track"><div className="ts-members">
      <div className={'ts-seat solo-agent-seat' + (account ? ' solo-account-seat' : '')} data-state={state}>
        <span className="ts-avatar"><span className="ts-figure"><Avatar seedId={profileId} provider={provider} size={74} framing="portrait" animated label={name} state={state} activityPhase={activityPhase} appearance={appearance} celebrationScope={celebrationScope} waitingForUser={waitingForUser} longIdle={longIdle} /></span></span>
        <span className="ts-seat-copy">
          <span className="ts-name"><b>{name}</b></span>
          {displayModel ? <span className="solo-agent-model">{displayModel}</span> : null}
          <span className="ts-state" data-tone={activityTone} role="status"><i key={activityTone} aria-hidden="true" /><span key={activityLabel} className="ts-state-text">{activityLabel}</span>{timing ? <ActivityTiming timing={timing}/> : null}</span>
        </span>
        {account}
      </div>
    </div></div>
  </section>;
}

/** Tick only this text; the conversation and avatar do not subscribe to the clock.
 * The clock is one unbreakable, fixed-width unit so a long reply never folds it. */
function ActivityTiming({ timing }: { timing: ConversationResponseTiming }) {
  const now = useNow(1000, responseTimingIsLive(timing));
  const elapsed = responseElapsed(timing, now);
  return elapsed === null ? null : <span className="ts-state-timing">· {compactDuration(elapsed)}</span>;
}
