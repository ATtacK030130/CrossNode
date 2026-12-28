import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
} from 'react';
import { getLocale, t as tr } from './lib-i18n.ts';
import { isCoordinatorCalmStandby, type PartitionedSwarmMembers } from './lib-swarm-core.ts';
import { exchangesOf, groupSwarmBatches, type SwarmBatch, type SwarmExchange } from './lib-swarm-graph.ts';
import { memberStateLabel, memberTone, swarmMemberPresence, type SwarmMember, type SwarmSnapshot } from './lib-swarm.ts';
import { Avatar } from './ui-avatar.tsx';
import { Icon } from './ui-icons.tsx';
import { MemberFigure, memberRoleLabel, StateLine } from './ui-swarm-parts.tsx';
import './styles-swarm-graph.css';

type SeatState = 'bad' | 'attention' | 'working' | 'queued' | 'idle' | 'off';
/** Most pressing first. */
const SEAT_STATES: readonly SeatState[] = ['bad', 'attention', 'working', 'queued', 'idle', 'off'];

/** The tone of a member's dot, with those still in the queue told apart from those at work. */
function seatState(member: SwarmMember, calmStandby = false): SeatState {
  const tone = memberTone(member, { calmStandby });
  if (tone === 'live') return member.member_state === 'queued' ? 'queued' : 'working';
  return tone === 'ready' ? 'idle' : tone;
}

function stateWord(state: SeatState): string {
  switch (state) {
    case 'bad': return tr('失败', 'failed');
    case 'attention': return tr('需处理', 'need you');
    case 'working': return tr('工作中', 'working');
    case 'queued': return tr('排队中', 'queued');
    case 'idle': return tr('等待中', 'waiting');
    case 'off': return tr('已移除', 'removed');
  }
}

function countStates(members: readonly SwarmMember[]) {
  const states = members.map((member) => seatState(member));
  return SEAT_STATES.map((state) => ({ state, count: states.filter((own) => own === state).length })).filter(({ count }) => count > 0);
}

type Filter = 'all' | 'working' | 'queued' | 'idle' | 'trouble';
const matches = (filter: Filter, state: SeatState) =>
  filter === 'all' || filter === state || (filter === 'trouble' && (state === 'bad' || state === 'attention'));

/** What a member of the tree needs beside its neighbours. */
const TREE_NODE = 72;
/** The coordinator's line down the left side of the map (.swarm-batch). */
const TRUNK = 36;
/** Members a batch can have at most (SWARM_MAX_SPAWN_BATCH). */
const BATCH_SIZE = 8;
const within = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * The team at a glance. While everybody fits side by side it is a small tree; past that every batch
 * takes one row, so a hundred members still fit the panel and nothing scrolls sideways.
 * A line between two members stands for the messages they sent each other.
 */
export function SwarmGraph({ data, tiers, exchanges, selected, onSelect, onMenu }: {
  data: SwarmSnapshot;
  tiers: PartitionedSwarmMembers<SwarmMember>;
  exchanges: readonly SwarmExchange[];
  selected: string | null;
  onSelect: (memberName: string | null) => void;
  onMenu: (event: MouseEvent<HTMLElement>, member: SwarmMember) => void;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const width = useWidth(canvas);
  const [filter, setFilter] = useState<Filter>('all');
  const [pastOpen, setPastOpen] = useState(false);
  const [batchName, setBatchName] = useState<string | null>(null);
  useEffect(() => { setFilter('all'); setPastOpen(false); setBatchName(null); }, [data.swarm.id]);
  useEffect(() => { if (selected) setBatchName(null); }, [selected]);

  const lead = data.members.find((member) => member.depth === 0);
  const { now, past } = useMemo(() => splitBatches(data.members, tiers.standby), [data.members, tiers.standby]);
  const crew = now.flatMap((batch) => batch.members);
  const widest = Math.max(...[1, 2].map((depth) => crew.filter((member) => member.depth === depth).length));
  const small = widest * TREE_NODE <= width;

  // The coordinator has to do with everyone, so its messages get a line only once they are stopped.
  const withLead = (pair: SwarmExchange) => pair.a === lead?.name || pair.b === lead?.name;
  const pairs = exchanges.filter((pair) => pair.a !== pair.b && (pair.paused || !withLead(pair)));
  const batch = small || selected ? undefined : [...now, ...past].find((candidate) => candidate.name !== null && candidate.name === batchName);
  const focus = new Set(batch ? batch.members.map((member) => member.name) : selected && selected !== lead?.name ? [selected] : []);
  const peers = exchangesOf(focus, pairs);
  // The arcs of the tree hang below its last row.
  const deepest = Math.max(...crew.map((member) => member.depth));
  const lastRow = new Set(crew.filter((member) => member.depth === deepest).map((member) => member.name));
  const lines = pairs.filter((pair) => (small ? lastRow.has(pair.a) && lastRow.has(pair.b)
    : focus.size ? focus.has(pair.a) || focus.has(pair.b) : pair.paused));
  const paused = exchanges.filter((pair) => pair.paused);
  const stuck = new Set(paused.flatMap((pair) => [pair.a, pair.b]));
  // Both sides of a paused pair want a look, whatever their own state.
  const shown = (id: Filter, member: SwarmMember) => matches(id, seatState(member)) || (id === 'trouble' && stuck.has(member.name));

  const named = now.every((batch) => batch.name === null);
  const seat = named && crew.length <= 24 ? 40 : within(36, Math.floor((width - TRUNK - 108) / BATCH_SIZE), 46);
  const label = within(88, width - TRUNK - BATCH_SIZE * seat, 132);
  // A member picked from the list of messages may sit in the fold.
  const pickedPast = past.some((candidate) => candidate.members.some((member) => member.name === selected));
  const showPast = pastOpen || pickedPast;
  const anchors = useAnchors(canvas, lines.flatMap((pair) => [pair.a, pair.b]), [small, width, seat, showPast, crew.length].join());

  const pick = (member: SwarmMember) => {
    const calmStandby = isCoordinatorCalmStandby(member, data);
    const state = seatState(member, calmStandby);
    const dim = !small && member !== lead &&
      (!shown(filter, member) || (peers.size > 0 && !focus.has(member.name) && !peers.has(member.name)));
    const on = focus.size ? focus.has(member.name) || peers.has(member.name) : stuck.has(member.name);
    return {
      type: 'button' as const,
      'data-member': member.name,
      'data-state': state,
      'data-dim': dim ? 'true' : undefined,
      'data-on': on && !dim ? 'true' : undefined,
      'aria-pressed': selected === member.name,
      title: [`@${member.name}`, memberStateLabel(member.member_state, { calmStandby }), data.member_summaries[member.name]?.brief_excerpt?.trim()]
        .filter(Boolean).join(' · '),
      onClick: (event: MouseEvent<HTMLElement>) => {
        event.stopPropagation();
        setBatchName(null);
        onSelect(selected === member.name ? null : member.name);
      },
      onContextMenu: (event: MouseEvent<HTMLElement>) => onMenu(event, member),
    };
  };

  const renderSeat = (member: SwarmMember, ownName: boolean) => {
    const peer = peers.get(member.name);
    return (
      <button key={member.name} className="swarm-seat" {...pick(member)}>
        <span className="swarm-seat-face">
          <Avatar
            seedId={member.agent_profile_id}
            provider={member.provider}
            size={seat - 6}
            framing="portrait"
            still
            label={member.name}
            state={swarmMemberPresence(member, data.swarm.status)}
            waitingForUser={member.member_state === 'waiting_for_user'}
          />
          {peer ? (
            <span className="swarm-seat-mark" data-paused={peer.paused ? 'true' : undefined}>{peer.count}</span>
          ) : !focus.size && stuck.has(member.name) ? (
            <span className="swarm-seat-mark" data-paused="true"><Icon name="pause" size={10} /></span>
          ) : null}
        </span>
        {ownName ? (
          <span className="swarm-seat-copy">
            <b>{member.name}</b>
            <StateLine member={member} />
          </span>
        ) : null}
      </button>
    );
  };

  const renderBatch = (batch: SwarmBatch<SwarmMember>, tier?: 'standby') => (batch.name === null ? (
    <div key="*" className="swarm-batch swarm-batch-named" data-tier={tier} data-batch="*">
      {batch.members.map((member) => renderSeat(member, true))}
    </div>
  ) : (
    <div key={batch.name} className="swarm-batch" data-tier={tier} data-batch={batch.name} role="group" aria-label={batch.name}>
      <button
        type="button"
        className="swarm-batch-label"
        aria-pressed={batchName === batch.name && !selected}
        title={tr(`看 ${batch.name} 这一组和谁有来往`, `See who ${batch.name} exchanged messages with`)}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(null);
          setBatchName(batchName === batch.name && !selected ? null : batch.name);
        }}
      >
        <b>{batch.name}</b>
        <small>
          {countStates(batch.members).slice(0, label < (getLocale() === 'en' ? 128 : 104) ? 1 : 2).map(({ state, count }, i) => (
            <Fragment key={state}>{i ? ' · ' : null}<span data-state={state}>{count} {stateWord(state)}</span></Fragment>
          ))}
        </small>
      </button>
      <span className="swarm-batch-seats">{batch.members.map((member) => renderSeat(member, false))}</span>
    </div>
  ));

  const arcs = small ? lines.flatMap((pair) => {
    const a = anchors.get(pair.a);
    const b = anchors.get(pair.b);
    return a && b ? [{ pair, ...arcBelow(a, b) }] : [];
  }) : [];
  const chips: Array<[Filter, string]> = [
    ['all', tr('全部', 'All')],
    ['working', tr('工作中', 'Working')],
    ['queued', tr('排队中', 'Queued')],
    ['idle', tr('等待中', 'Waiting')],
    ['trouble', tr('需处理', 'Attention')],
  ];
  const pastCount = past.reduce((sum, batch) => sum + batch.members.length, 0);

  return (
    <>
      {small || !width ? null : (
        <div className="overview-subagent-tabs swarm-map-filter" role="group" aria-label={tr('按状态筛选', 'Filter by state')}>
          {chips.map(([id, text]) => {
            const own = crew.filter((member) => shown(id, member)).map((member) => seatState(member));
            if (!own.length && id !== filter) return null;
            return (
              <button
                key={id}
                type="button"
                className="overview-subagent-tab"
                data-selected={filter === id ? 'true' : undefined}
                aria-pressed={filter === id}
                onClick={() => setFilter(filter === id ? 'all' : id)}
              >
                {id === 'all' ? null : <i className="swarm-key" data-state={id !== 'trouble' ? id : own.includes('bad') ? 'bad' : 'attention'} aria-hidden="true" />}
                {text}
                <span className="overview-subagent-tab-count">{own.length}</span>
              </button>
            );
          })}
        </div>
      )}
      <div
        ref={canvas}
        className="swarm-crew"
        style={{ '--swarm-seat': seat + 'px', '--swarm-label': label + 'px' } as CSSProperties}
        onClick={() => { setBatchName(null); onSelect(null); }}
      >
        {!width ? null : small ? (
          <CrewTree
            data={data}
            members={lead ? [lead, ...crew] : crew}
            pick={pick}
            stopped={new Set(paused.filter((pair) => pair.a === pair.b || withLead(pair)).flatMap((pair) => [pair.a, pair.b]))}
            below={arcs.length ? Math.max(...arcs.map((arc) => arc.depth)) + 16 : 0}
          />
        ) : (
          <>
            {lead ? (
              <button className="swarm-lead" {...pick(lead)}>
                <MemberFigure member={lead} swarmStatus={data.swarm.status} size={40} calmStandby={isCoordinatorCalmStandby(lead, data)} />
                <span className="swarm-seat-copy">
                  <span><b>@{lead.name}</b> <small>{memberRoleLabel(lead)}</small></span>
                  <StateLine member={lead} calmStandby={isCoordinatorCalmStandby(lead, data)} />
                </span>
              </button>
            ) : null}
            <div className="swarm-batches">{now.map((batch) => renderBatch(batch))}</div>
          </>
        )}
        {pastCount && width ? (
          <div className="swarm-past">
            <button
              type="button"
              className="overview-quiet-link"
              aria-expanded={showPast}
              onClick={(event) => {
                event.stopPropagation();
                setPastOpen(!showPast);
                if (pickedPast) onSelect(null);
              }}
            >
              {tr(`往期 ${pastCount}`, `Standby ${pastCount}`)}
              <Icon name="chev" size={12} className="overview-chev" data-open={showPast ? 'true' : undefined} />
            </button>
            {showPast ? past.map((batch) => renderBatch(batch, 'standby')) : null}
          </div>
        ) : null}
        <svg className="swarm-links" data-quiet={focus.size || small ? undefined : 'true'} aria-hidden="true">
          {small ? arcs.map(({ pair, path, x, y }) => (
            <g key={pair.a + '|' + pair.b} data-paused={pair.paused ? 'true' : undefined} data-dim={focus.size && !focus.has(pair.a) && !focus.has(pair.b) ? 'true' : undefined}>
              <path d={path} />
              <text x={x} y={y}>{pair.paused ? tr('已暂停', 'Paused') : tr(`${pair.count} 次`, `${pair.count}×`)}</text>
            </g>
          )) : lines.map((pair) => {
            const a = anchors.get(pair.a);
            const b = anchors.get(pair.b);
            return a && b ? <path key={pair.a + '|' + pair.b} d={linkPath(a, b, width)} data-paused={pair.paused ? 'true' : undefined} /> : null;
          })}
        </svg>
      </div>
    </>
  );
}

/**
 * The batches of this round, and those of earlier ones. A batch stays together: it is past only once
 * nobody in it belongs to this round any more.
 */
function splitBatches(members: readonly SwarmMember[], standby: readonly SwarmMember[]) {
  const old = new Set(standby.map((member) => member.name));
  const now: SwarmBatch<SwarmMember>[] = [];
  const past: SwarmBatch<SwarmMember>[] = [];
  for (const batch of groupSwarmBatches(members.filter((member) => member.depth !== 0 && member.member_state !== 'killed'))) {
    if (batch.name !== null) {
      (batch.members.every((member) => old.has(member.name)) ? past : now).push(batch);
      continue;
    }
    const left = batch.members.filter((member) => !old.has(member.name));
    const gone = batch.members.filter((member) => old.has(member.name));
    if (left.length) now.push({ name: null, members: left });
    if (gone.length) past.push({ name: null, members: gone });
  }
  return { now, past };
}

/** Coordinator on top, workers below, helpers (older Swarms) under their worker. */
function CrewTree({ data, members, pick, stopped, below }: {
  data: SwarmSnapshot;
  members: readonly SwarmMember[];
  pick: (member: SwarmMember) => object;
  /** Members the loop breaker keeps from waking the coordinator, or themselves. */
  stopped: ReadonlySet<string>;
  /** Room for the arcs under the last row. */
  below: number;
}) {
  const levels = [0, 1, 2].map((depth) => members.filter((member) => member.depth === depth));
  const hasHelpers = levels[2]!.length > 0;
  const hasWorkers = levels[1]!.length > 0;
  const rowY = hasHelpers ? [15, 50, 84] : hasWorkers ? [24, 72, 92] : [46, 75, 92];
  const height = hasHelpers ? 440 : hasWorkers ? 320 : 220;
  // Each level divides the full width evenly; a member sits in the middle of its share.
  const pos = new Map<string, { x: number; y: number; share: number }>();
  levels.forEach((row, depth) => {
    const ordered = depth === 2
      ? [...row].sort((a, b) => (pos.get(a.spawned_by ?? '')?.x ?? 50) - (pos.get(b.spawned_by ?? '')?.x ?? 50))
      : row;
    ordered.forEach((member, i) => {
      pos.set(member.name, { x: ((i + 0.5) * 100) / ordered.length, y: rowY[depth]!, share: 100 / ordered.length });
    });
  });
  const sizes = [58, 48, 38];
  // A node is its portrait plus 54px of padding, gaps and two 18px text lines (.swarm-node).
  const reach = (depth: number) => (((sizes[depth] ?? 38) + 54) / 2 / height) * 100;
  return (
    <div className="swarm-graph" style={{ height: height + 'px', marginBottom: below + 'px' }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {members.map((member) => {
          const parent = members.find((candidate) => candidate.name === member.spawned_by);
          const from = parent && pos.get(parent.name);
          const to = pos.get(member.name);
          if (!parent || !from || !to) return null;
          const top = from.y + reach(parent.depth);
          const bottom = to.y - reach(member.depth);
          const middle = (top + bottom) / 2;
          return (
            <path
              key={member.name}
              d={`M ${from.x} ${top} C ${from.x} ${middle}, ${to.x} ${middle}, ${to.x} ${bottom}`}
              data-state={seatState(member)}
              data-paused={stopped.has(member.name) ? 'true' : undefined}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </svg>
      {members.map((member) => {
        const place = pos.get(member.name)!;
        const calmStandby = isCoordinatorCalmStandby(member, data);
        return (
          <button
            key={member.name}
            className="swarm-node"
            {...pick(member)}
            style={{ left: place.x + '%', top: place.y + '%', maxWidth: `min(116px, ${place.share}%)` }}
          >
            <MemberFigure member={member} swarmStatus={data.swarm.status} size={sizes[member.depth] ?? 38} calmStandby={calmStandby} />
            <b>@{member.name}</b>
            <StateLine member={member} calmStandby={calmStandby} />
          </button>
        );
      })}
    </div>
  );
}

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** The middle and radius of a portrait, and how far its button reaches with the text beside or below. */
interface Anchor { x: number; y: number; r: number; right: number; bottom: number }

/** Where the named members sit on the canvas, kept up with its size. */
function useAnchors(root: RefObject<HTMLElement | null>, names: readonly string[], layout: string): ReadonlyMap<string, Anchor> {
  const [anchors, setAnchors] = useState<ReadonlyMap<string, Anchor>>(new Map());
  const wanted = [...new Set(names)].join('|');
  useLayoutEffect(() => {
    const canvas = root.current;
    if (!canvas) return;
    const measure = () => {
      const origin = canvas.getBoundingClientRect();
      const next = new Map<string, Anchor>();
      for (const name of wanted ? wanted.split('|') : []) {
        const node = canvas.querySelector<HTMLElement>(`[data-member="${CSS.escape(name)}"]`);
        const face = node?.querySelector<HTMLElement>('.swarm-figure, .swarm-seat-face');
        if (!node || !face) continue;
        const box = face.getBoundingClientRect();
        const whole = node.getBoundingClientRect();
        next.set(name, {
          x: box.left + box.width / 2 - origin.left,
          y: box.top + box.height / 2 - origin.top,
          r: box.width / 2,
          right: whole.right - origin.left,
          bottom: whole.bottom - origin.top,
        });
      }
      setAnchors(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [root, wanted, layout]);
  return anchors;
}

/** From the edge of one portrait to the edge of the other. */
function linkPath(a: Anchor, b: Anchor, width: number): string {
  const [top, low] = a.y <= b.y ? [a, b] : [b, a];
  const dx = low.x - top.x;
  const dy = low.y - top.y;
  const length = Math.hypot(dx, dy) || 1;
  const out = top.r + 3;
  const lift = top.r + 14 + Math.min(12, length / 16);
  if (dy < top.r) {
    // In one row: over the heads of those in between.
    return `M ${top.x} ${top.y - out} C ${top.x} ${top.y - lift}, ${low.x} ${low.y - lift}, ${low.x} ${low.y - out}`;
  }
  if (Math.abs(dx) < top.r) {
    // In one column: around them, on the side without names.
    const side = top.right > top.x + out || top.x + lift > width ? -1 : 1;
    return `M ${top.x + side * out} ${top.y} C ${top.x + side * lift} ${top.y}, ${low.x + side * lift} ${low.y}, ${low.x + side * out} ${low.y}`;
  }
  // Anywhere else a slight arc, bent upwards so the lines of one member open like a fan.
  const bow = (Math.sign(dx) * Math.min(32, length / 7)) / length;
  const mid = { x: (top.x + low.x) / 2 + dy * bow, y: (top.y + low.y) / 2 - dx * bow };
  const edge = (from: Anchor) => {
    const reach = out / Math.hypot(mid.x - from.x, mid.y - from.y);
    return `${from.x + (mid.x - from.x) * reach} ${from.y + (mid.y - from.y) * reach}`;
  };
  return `M ${edge(top)} Q ${mid.x} ${mid.y}, ${edge(low)}`;
}

/** Under the row of the tree, deeper the further apart the two are. */
function arcBelow(a: Anchor, b: Anchor) {
  const dip = 26 + Math.abs(a.x - b.x) / 9;
  const top = Math.max(a.bottom, b.bottom) - 2;
  const depth = dip * 0.75;
  return {
    path: `M ${a.x} ${top} C ${a.x} ${top + dip}, ${b.x} ${top + dip}, ${b.x} ${top}`,
    x: (a.x + b.x) / 2,
    y: top + depth + 4,
    depth,
  };
}
