/** Prefer the current owner-selected scope over the team's creation snapshot. */
export function teamMemberModes(team: {
  definition: {members: ReadonlyArray<{id: string; scope: {modes: readonly string[]}}>};
  permissions?: {members?: ReadonlyArray<{member_id: string; modes?: readonly string[]}>} | null;
}, memberId: string | undefined): readonly string[] {
  return team.permissions?.members?.find(member => member.member_id === memberId)?.modes
    ?? team.definition.members.find(member => member.id === memberId)?.scope.modes ?? [];
}
