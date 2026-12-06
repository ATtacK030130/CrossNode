import {useNow} from './lib-hooks.ts';
import {useLocale} from './lib-i18n.ts';
import {startupActivityElapsed,type ActivityView} from './lib-agent-activity.ts';
import {responseDuration} from './lib-conversation-timing.ts';
import {Pill} from './ui-kit.tsx';

/** A stage clock starts only from a recorded backend timestamp; end receipts stay fixed. */
export function AgentActivityPill({activity}:{activity:ActivityView}){
  useLocale();
  const now=useNow(1000,!!activity.started_at&&activity.elapsed_ms===undefined);
  const elapsed=startupActivityElapsed(activity,now);
  return <Pill tone={activity.tone} title={activity.detail}><span className="agent-activity-label" key={activity.label}>{activity.label}</span>{elapsed===null?null:<span className="mono" role="timer" aria-live="off"> · {responseDuration(elapsed)}</span>}</Pill>;
}
