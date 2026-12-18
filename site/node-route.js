import { Icon } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { nodeOf, t } from './i18n.js';

// Persimmon is win-local (this PC), plum is linux-us (the SSH host).
export function NodeChip({ node }) {
  return (
    <span className="node-chip" data-node={node}>
      <span className="node-dot" />
      {node}
    </span>
  );
}

// Tool calls in the 42-second film: [start, 0 = main chat / 1 = second agent, tool].
const calls = [
  [0.1, 0, 'files_read'],
  [0.9, 0, 'changes_apply'],
  [1.85, 0, 'changes_apply'],
  [4.2, 0, 'browser_snapshot'],
  [8.05, 0, 'changes_apply'],
  [9.05, 0, 'commands_exec'],
  [15.1, 1, 'files_read'],
  [15.95, 1, 'changes_apply'],
  [17.45, 1, 'commands_exec'],
  [22.9, 0, 'swarm_post'],
  [24.3, 1, 'git_diff'],
  [26.15, 0, 'swarm_post'],
  [30.35, 0, 'commands_exec'],
  [32.6, 0, 'commands_exec'],
  [37.55, 0, 'browser_open'],
];
const flash = 1.15;

function End({ member, node, side }) {
  return (
    <span className="route-end" data-side={side}>
      <ProviderMark provider={member.id} size={16} />
      <b>{member.label}</b>
      <span className="route-at">@</span>
      <NodeChip node={node} />
    </span>
  );
}

function Wire({ from, home, side, call }) {
  const cross = from !== home;
  return (
    <span
      className="route-wire"
      data-side={side}
      data-from={from}
      data-to={home}
      data-cross={cross}
      data-live={!!call}
    >
      <span className="route-line">
        {call && <i key={call[0]} className="route-beam" />}
      </span>
      <span className="route-label">
        {call ? (
          <code key={call[0]}>{call[2]}</code>
        ) : (
          <>
            MCP
            <small>{cross ? t('跨节点', 'cross-node') : t('同节点', 'same node')}</small>
          </>
        )}
      </span>
    </span>
  );
}

// Two agents on two machines, one project between them. Click the project to
// move it to the other node; the wires re-colour and swap which side crosses.
export function RouteStrip({ main, peer, home, at, flip }) {
  const call = at === null ? null : calls.findLast(([start]) => at >= start && at < start + flash);
  const left = nodeOf(main.id),
    right = nodeOf(peer.id);
  const other = home === 'win-local' ? 'linux-us' : 'win-local';
  return (
    <div className="route-strip" role="group" aria-label={t('跨节点路由', 'Cross-node route')}>
      <End member={main} node={left} side="main" />
      <Wire from={left} home={home} side="main" call={call?.[1] === 0 ? call : null} />
      <button
        className="route-home"
        data-node={home}
        onClick={flip}
        title={t('把 field-notes 移到 {0}', 'Move field-notes to {0}', [other])}
        aria-label={t(
          'field-notes 在 {0}，点击移到 {1}',
          'field-notes is on {0}. Move it to {1}',
          [home, other],
        )}
      >
        <Icon name="folderOpen" size={14} />
        <b>field-notes</b>
        <span className="route-at">@</span>
        <NodeChip key={home} node={home} />
        <span className="route-swap" aria-hidden="true">
          ⇄
        </span>
      </button>
      <Wire from={right} home={home} side="peer" call={call?.[1] === 1 ? call : null} />
      <End member={peer} node={right} side="peer" />
    </div>
  );
}
