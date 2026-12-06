import { t as tr } from './lib-i18n.ts';
/** Durable lifecycle timestamps; receiving text alone never marks a reply complete. */
export type ConversationResponseTiming = {
  status: string;
  accepted_at?: string | null;
  response_completed_at?: string | null;
  finished_at?: string | null;
  cleanup_pending?: boolean;
};

const active = new Set(["accepted", "preparing", "running", "cancelling"]);

function timestamp(value: string | null | undefined) {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function responseTimingIsLive(timing: ConversationResponseTiming) {
  return (
    active.has(timing.status) &&
    !timing.cleanup_pending &&
    !timing.response_completed_at &&
    !timing.finished_at &&
    timestamp(timing.accepted_at) !== null
  );
}

export function responseDuration(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours
    ? tr("{0} 小时 {1} 分 {2} 秒", "{0}h {1}m {2}s", {0: hours, 1: minutes % 60, 2: seconds % 60})
    : minutes
      ? tr("{0} 分 {1} 秒", "{0}m {1}s", {0: minutes, 1: seconds % 60})
      : tr("{0} 秒", "{0}s", {0: seconds});
}

/** Fixed-width status-strip clock: 35s, 12m 05s, 1h 20m 05s. Units stay English in every locale. */
export function compactDuration(milliseconds: number) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours ? `${hours}h ${pad(minutes)}m ${pad(seconds)}s`
    : total >= 60 ? `${minutes}m ${pad(seconds)}s` : `${seconds}s`;
}

/** Elapsed reply time from durable lifecycle timestamps; null when they cannot be trusted. */
export function responseElapsed(timing: ConversationResponseTiming, now = Date.now()): number | null {
  const start = timestamp(timing.accepted_at);
  const stop = responseTimingIsLive(timing) ? now : timestamp(timing.response_completed_at ?? timing.finished_at);
  return start === null || stop === null || !Number.isFinite(stop) || stop < start ? null : stop - start;
}

/** Unknown or invalid lifecycle data stays unknown across refreshes. */
export function responseTiming(timing: ConversationResponseTiming, now = Date.now()) {
  const start = timestamp(timing.accepted_at);
  const end = timestamp(timing.response_completed_at ?? timing.finished_at);
  const live = responseTimingIsLive(timing);
  const stop = live ? now : end;
  if (
    start === null ||
    stop === null ||
    !Number.isFinite(stop) ||
    stop < start
  )
    return {
      label: tr("用时未知", "Duration unknown"),
      title: tr("没有可靠的回复起止时间，未估算用时。", "Reliable start and end times are unavailable. No duration is estimated."),
    };
  return {
    label: `${live ? tr("已用", "Elapsed") : tr("用时", "Duration")} ${responseDuration(stop - start)}`,
    title: live
      ? tr("从消息受理至今的经过时间，包含排队和交互等待。", "Time since the message was accepted, including queuing and interaction waits.")
      : tr("从消息受理到回复结束的经过时间，包含排队和交互等待。", "Time from message acceptance to reply completion, including queuing and interaction waits."),
  };
}
