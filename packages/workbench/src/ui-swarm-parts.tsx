import type { CSSProperties, ReactNode } from 'react';
import { t as tr } from './lib-i18n.ts';
import {
  memberStateLabel,
  memberTone,
  runtimeStateLabel,
  swarmMemberPresence,
  type SwarmMember,
} from './lib-swarm.ts';
import { Avatar } from './ui-avatar.tsx';
import { Icon } from './ui-icons.tsx';
import './styles-overview.css';
import './styles-swarm.css';

// What the Swarm panel, a member's chat and a member's status card write the same way.

export function memberRoleLabel(member: SwarmMember): string {
  if (member.role === 'coordinator') return tr('主控', 'Coordinator');
  if (member.depth === 2) return tr('助手', 'Helper');
  return tr('成员', 'Worker');
}

/** A member's portrait, ringed by its state. */
export function MemberFigure({
  member,
  swarmStatus,
  size,
  calmStandby = false,
}: {
  member: SwarmMember;
  swarmStatus: string;
  size: number;
  calmStandby?: boolean;
}) {
  return (
    <span
      className="swarm-figure"
      data-tone={memberTone(member, { calmStandby })}
      style={{ '--swarm-fig': size + 'px' } as CSSProperties}
    >
      <Avatar
        seedId={member.agent_profile_id}
        provider={member.provider}
        size={size}
        framing="portrait"
        surface={size <= 58 ? 'board' : undefined}
        animated
        label={member.name}
        state={swarmMemberPresence(member, swarmStatus, calmStandby)}
        waitingForUser={member.member_state === 'waiting_for_user' && !calmStandby}
      />
    </span>
  );
}

export function StateLine({
  member,
  calmStandby = false,
}: {
  member: SwarmMember;
  calmStandby?: boolean;
}) {
  const title = calmStandby
    ? tr('本轮已完成，随时可继续发送新指令', 'Round complete — ready for your next instruction')
    : `${member.member_state} · ${member.runtime_state}`;
  return (
    <span className="swarm-state" data-tone={memberTone(member, { calmStandby })} title={title}>
      <i aria-hidden="true" />
      {memberStateLabel(member.member_state, { calmStandby })}
      {member.runtime_state === 'reconnecting' ? (
        <em>{runtimeStateLabel('reconnecting')}</em>
      ) : null}
    </span>
  );
}

/** Who a member is, on one line: name, role, then its state. */
export function MemberName({
  member,
  calmStandby = false,
  tag,
  state,
}: {
  member: SwarmMember;
  calmStandby?: boolean;
  /** Follows the role. */
  tag?: ReactNode;
  /** Stands in for the live state, for members that are gone. */
  state?: ReactNode;
}) {
  return (
    <span className="swarm-member-name">
      <b>@{member.name}</b>
      <small>{memberRoleLabel(member)}</small>
      {tag}
      {state ?? <StateLine member={member} calmStandby={calmStandby} />}
    </span>
  );
}

/** A section title as the Overview pane writes it. With `onToggle` the title folds its section. */
export function SectionHead({
  title,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  /** How many there are, or which one it is ("#2"). */
  count?: number | string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  const label = (
    <>
      <span className="overview-section-title">{title}</span>
      {count !== undefined ? <span className="overview-section-count">{count}</span> : null}
    </>
  );
  return (
    <div className="overview-section-head">
      <h3 className="swarm-section-title">
        {onToggle ? (
          <button
            type="button"
            className="overview-section-toggle swarm-tier-toggle"
            aria-expanded={open}
            onClick={onToggle}
          >
            {label}
            <Icon
              name="chev"
              size={12}
              className="overview-chev"
              data-open={open ? 'true' : undefined}
            />
          </button>
        ) : (
          label
        )}
      </h3>
      {children}
    </div>
  );
}
