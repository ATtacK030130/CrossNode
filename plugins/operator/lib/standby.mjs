const FINISHED_WORKSTREAM_STATUSES = /* @__PURE__ */ new Set(["verified", "landed", "completed"]);
const TERMINAL_WORKSTREAM_STATUSES = /* @__PURE__ */ new Set([
  ...FINISHED_WORKSTREAM_STATUSES,
  "cancelled"
]);
const ACTIVE_MEMBER_STATES = /* @__PURE__ */ new Set(["spawning", "queued", "working"]);
const PROBLEM_MEMBER_STATES = /* @__PURE__ */ new Set(["failed", "unknown"]);
function hasUndeliveredWake(member) {
  return typeof member.pending_wake_seq === "number" && typeof member.delivered_seq === "number" && member.pending_wake_seq > member.delivered_seq;
}
function countSwarmAttentionItems(snapshot) {
  const budgetOut = snapshot.budget?.exhausted || snapshot.swarm.attention_reason === "EPOCH_WAKE_BUDGET_EXHAUSTED";
  return snapshot.members.filter((m) => PROBLEM_MEMBER_STATES.has(m.member_state)).length + (snapshot.landings?.filter((l) => l.status === "held_for_user" || l.status === "conflict").length ?? 0) + (snapshot.active_loop_edges?.filter((e) => e.paused).length ?? 0) + (budgetOut ? 1 : 0);
}
function isSwarmSettled(snapshot) {
  if (snapshot.swarm.status !== "active" || countSwarmAttentionItems(snapshot)) return false;
  let hasMember = false;
  for (const member of snapshot.members) {
    if (member.member_state === "killed") continue;
    hasMember = true;
    if (ACTIVE_MEMBER_STATES.has(member.member_state) || member.member_state === "killing" || member.runtime_state === "active" || member.runtime_state === "reconnecting" || hasUndeliveredWake(member)) {
      return false;
    }
  }
  return hasMember;
}
function isSwarmRoundStandby(snapshot) {
  if (!snapshot || !isSwarmSettled(snapshot)) return false;
  const workstreams = snapshot.swarm.overview?.workstreams ?? [];
  return workstreams.length > 0 ? workstreams.every((ws) => TERMINAL_WORKSTREAM_STATUSES.has(ws.status)) : snapshot.members.some((m) => m.role === "coordinator" && m.member_state === "waiting_for_user");
}
export {
  FINISHED_WORKSTREAM_STATUSES,
  TERMINAL_WORKSTREAM_STATUSES,
  countSwarmAttentionItems,
  isSwarmRoundStandby,
  isSwarmSettled
};
