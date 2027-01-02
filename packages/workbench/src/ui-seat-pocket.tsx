import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { attachmentSize } from './lib-chat-attachments.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import type { useChatAttachments } from './ui-chat-attachments.tsx';
import { Icon } from './ui-icons.tsx';
import { AgentFace } from './ui-pixel-mascot.tsx';
import { StepImageViewer } from './ui-step-image-viewer.tsx';
import './styles-seat-pocket.css';

type Attachments = ReturnType<typeof useChatAttachments>;
type Item = Attachments['items'][number];
type Point = { x: number; y: number };
type Choice = 'settings' | 'files' | 'add';

const OPEN_DELAY = 90;
const CLOSE_DELAY = 240;
const LEAVE = 230;
const FLIGHT = 380;
const STAGGER = 60;
/** From the middle of the choices to the window edge: the outer one, its hover growth and a margin. */
const FAN_ROOM = 71;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const uploading = (item: Item) => item.state === 'queued' || item.state === 'uploading';

/** Where the caret is, near enough for a picture to leave from it. */
function caretPoint(input: HTMLTextAreaElement): Point {
  const box = input.getBoundingClientRect();
  const pen = document.createElement('canvas').getContext('2d');
  if (pen) pen.font = getComputedStyle(input).font;
  const line = input.value.slice(0, input.selectionEnd).split('\n').pop() ?? '';
  const width = pen ? pen.measureText(line).width : 0;
  return { x: Math.min(box.left + width + 8, box.right - 8), y: box.bottom - 12 };
}

/** How far a face rises: about 3px, rounded to whole device pixels so it rests exactly on the pixel grid. */
const liftPx = () => {
  const ratio = devicePixelRatio || 1;
  return -Math.round(3 * ratio) / ratio + 'px';
};

/**
 * A file landing presses the face down a little and lights it up. Further files only keep it pressed, so any
 * number of them is one movement: down once, back once. The spring is critically damped and never swings.
 */
function createKick(token: () => HTMLElement | null) {
  const stiffness = 484, damping = 44, depth = 1.8, hold = 130;
  let offset = 0, speed = 0, last = 0, frame = 0, until = 0;
  const step = (now: number) => {
    const node = token()?.querySelector<HTMLElement>('.pk-disc');
    const halo = token()?.querySelector<HTMLElement>('.pk-halo');
    let left = Math.min(0.034, (now - last) / 1000);
    last = now;
    const goal = now < until ? depth : 0;
    for (; left > 0; left -= 0.004) {
      const dt = Math.min(left, 0.004);
      speed += (stiffness * (goal - offset) - damping * speed) * dt;
      offset += speed * dt;
    }
    const resting = !goal && Math.abs(offset) < 0.02 && Math.abs(speed) < 0.5;
    if (resting) offset = speed = 0;
    if (node) node.style.translate = resting ? '' : `0 ${offset}px`;
    // While hovered the glow is already on; the stylesheet keeps it.
    if (halo) halo.style.opacity = resting || token()?.matches(':hover, [data-lifted]') ? '' : String(Math.min(1, offset / depth));
    frame = resting || !node ? 0 : requestAnimationFrame(step);
  };
  return () => {
    until = performance.now() + hold;
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
  };
}

/** One file flies into the face along a single curve, shrinking as it lands. */
function fly(item: Item, from: Point, to: Point, delay: number) {
  const node = document.createElement('div');
  node.className = 'pk-fly';
  if (item.preview) node.append(Object.assign(new Image(), { src: item.preview, alt: '' }));
  else node.textContent = (item.file.name.split('.').pop() || 'file').slice(0, 4).toUpperCase();
  document.body.append(node);
  const bend = { x: from.x + (to.x - from.x) * 0.35, y: Math.min(from.y, to.y) - 64 };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const steps = 24;
  node.animate(
    Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      const p = smooth(t);
      const mix = (a: number, b: number, c: number) => (1 - p) ** 2 * a + 2 * p * (1 - p) * b + p * p * c;
      const appear = smooth(Math.min(1, t / 0.28));
      const x = mix(from.x, bend.x, to.x);
      const y = mix(from.y, bend.y, to.y);
      return {
        transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${(0.6 + 0.4 * appear) * (1 - 0.74 * p)})`,
        opacity: appear * (1 - smooth(Math.max(0, (t - 0.82) / 0.18))),
      };
    }),
    { duration: FLIGHT, delay, easing: 'linear', fill: 'both' },
  );
  setTimeout(() => node.remove(), delay + FLIGHT);
}

/** Closes a floating layer on an outside press or Escape. */
function useDismiss(open: boolean, inside: () => (Element | null | undefined)[], close: () => void) {
  const latest = useRef({ inside, close });
  latest.current = { inside, close };
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => {
      if (!latest.current.inside().some((node) => node?.contains(event.target as Node))) latest.current.close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      latest.current.close();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);
}

/**
 * A called agent's face, and everything that belongs to it. Hovering lifts the face and opens three
 * choices around it: settings, the files already inside, and adding more. Files given to the box it
 * stands in (a capsule or the collaborator panel) fly into the face and are counted there.
 */
export function SeatPocket({ profile, tokenRef, attachments, disabled, showName, notes, locked, settingsOpen, onSettings, onPick }: {
  profile: { id: string; name: string; provider: string };
  tokenRef: RefObject<HTMLButtonElement | null>;
  attachments: Attachments;
  disabled?: boolean;
  /** Two agents of one provider share a face, so they keep their names. */
  showName?: boolean;
  /** What differs from the defaults, e.g. "Resume" or "Read only". */
  notes: string[];
  /** Marks an agent that works with less than full access. */
  locked: boolean;
  settingsOpen: boolean;
  onSettings: (open: boolean) => void;
  onPick: () => void;
}) {
  useLocale();
  const name = profile.name;
  const [orbit, setOrbit] = useState<null | 'hover' | 'pinned' | 'leaving'>(null);
  const [filesOpen, setFilesOpen] = useState<false | 'pointer' | 'keyboard'>(false);
  const [flying, setFlying] = useState(0);
  const timer = useRef(0);
  const origin = useRef<(Point & { at: number }) | null>(null);
  const known = useRef(new Set(attachments.items.map((item) => item.key)));
  const orbitNode = useRef<HTMLDivElement>(null);
  const kick = useRef<(() => void) | null>(null);
  kick.current ??= createKick(() => tokenRef.current);
  const badge = useRef('');

  const hold = () => clearTimeout(timer.current);
  const later = useCallback((run: () => void, delay: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(run, delay);
  }, []);
  const leave = useCallback(() => {
    setOrbit((now) => (now ? 'leaving' : null));
    later(() => setOrbit((now) => (now === 'leaving' ? null : now)), LEAVE);
  }, [later]);
  const leaveSoon = () => {
    if (orbit === 'hover') later(leave, CLOSE_DELAY);
    else if (!orbit) hold();
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Remember where a paste, a drop or a picked file came from; the new items appear right after.
  useEffect(() => {
    const owner = tokenRef.current?.closest('.call-seg, .call-panel');
    if (!owner) return;
    const note = (point: Point) => { origin.current = { ...point, at: performance.now() }; };
    const drop = (event: Event) => note({ x: (event as DragEvent).clientX, y: (event as DragEvent).clientY });
    const paste = (event: Event) => { if (event.target instanceof HTMLTextAreaElement) note(caretPoint(event.target)); };
    const change = (event: Event) => {
      const box = tokenRef.current?.getBoundingClientRect();
      if (!box || !(event.target instanceof HTMLInputElement) || event.target.type !== 'file') return;
      note({ x: box.left + box.width / 2 + 40, y: box.top - 34 });
    };
    owner.addEventListener('drop', drop, true);
    owner.addEventListener('paste', paste, true);
    owner.addEventListener('change', change, true);
    return () => {
      owner.removeEventListener('drop', drop, true);
      owner.removeEventListener('paste', paste, true);
      owner.removeEventListener('change', change, true);
    };
  }, [tokenRef]);

  useLayoutEffect(() => {
    const fresh = attachments.items.filter((item) => !known.current.has(item.key));
    known.current = new Set(attachments.items.map((item) => item.key));
    const from = origin.current;
    const face = tokenRef.current;
    if (!fresh.length || !face || !from || performance.now() - from.at > 1000) return;
    origin.current = null;
    if (calm()) return;
    const box = face.getBoundingClientRect();
    const to = { x: box.left + 15, y: box.top + box.height / 2 };
    // However many arrive, the whole thing stays short: the later ones land together.
    setFlying((count) => count + fresh.length);
    fresh.forEach((item, index) => {
      const delay = Math.min(index, 4) * STAGGER;
      if (index < 5) fly(item, from, to, delay);
      setTimeout(() => {
        setFlying((count) => Math.max(0, count - 1));
        kick.current?.();
      }, delay + FLIGHT);
    });
  }, [attachments.items, tokenRef]);

  // The pointer can rest on the face while the person types; the choices then get out of the way.
  useEffect(() => {
    if (orbit !== 'hover') return;
    const typing = (event: KeyboardEvent) => { if (!orbitNode.current?.contains(event.target as Node)) leave(); };
    document.addEventListener('keydown', typing, true);
    return () => document.removeEventListener('keydown', typing, true);
  }, [orbit, leave]);
  const inOrbit = () => !!orbitNode.current?.contains(document.activeElement);
  useDismiss(orbit === 'pinned', () => [orbitNode.current, tokenRef.current], () => {
    if (inOrbit()) tokenRef.current?.focus();
    leave();
  });

  const total = attachments.items.length;
  const landed = Math.max(0, total - flying);
  const failed = attachments.items.filter((item) => item.state === 'failed').length;
  const busy = !flying && attachments.items.some(uploading);
  const choose = (choice: Choice) => {
    // The choice pressed from the keyboard is about to go; the face it belongs to takes the focus back.
    const keyboard = inOrbit();
    if (keyboard) tokenRef.current?.focus();
    leave();
    setFilesOpen(choice === 'files' && (keyboard ? 'keyboard' : 'pointer'));
    onSettings(choice === 'settings');
    if (choice === 'add') onPick();
  };
  const open = orbit === 'hover' || orbit === 'pinned';
  // The badge fades with its last text instead of vanishing.
  if (failed || landed) badge.current = failed ? '!' : String(landed);
  return (
    <>
      <button
        ref={tokenRef}
        type="button"
        className="pk-token"
        style={{ '--lift': liftPx() } as CSSProperties}
        data-lifted={open || settingsOpen || filesOpen ? '1' : undefined}
        data-named={showName ? '1' : undefined}
        aria-haspopup="menu"
        aria-expanded={open || settingsOpen || !!filesOpen}
        aria-label={[name, ...notes, total ? tr('{0} 个文件', '{0} files', { 0: total }) : ''].filter(Boolean).join(' · ')}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse' || event.buttons || settingsOpen || filesOpen) return;
          if (open) hold();
          else if (orbit === 'leaving') { hold(); setOrbit('hover'); }
          else later(() => setOrbit('hover'), OPEN_DELAY);
        }}
        onPointerLeave={leaveSoon}
        onClick={(event) => {
          hold();
          if (settingsOpen || filesOpen) { onSettings(false); setFilesOpen(false); return; }
          if (orbit === 'pinned') { leave(); return; }
          setOrbit('pinned');
          if (event.detail === 0) requestAnimationFrame(() => orbitNode.current?.querySelector<HTMLElement>('.pk-choice')?.focus());
        }}
      >
        <span className="pk-halo" aria-hidden="true" />
        <span className="pk-disc">
          <span className="pk-face"><AgentFace profile={profile} size={22} /></span>
          {busy ? <span className="pk-busy" aria-hidden="true" /> : null}
          {locked ? <span className="pk-lock" aria-hidden="true"><Icon name="lock" size={9} strokeWidth={2.2} /></span> : null}
          <span className="pk-count" data-shown={failed || (landed && !open) ? '1' : undefined} data-failed={failed ? '1' : undefined} aria-hidden="true">{badge.current}</span>
          {showName ? <span className="pk-name">{name}</span> : null}
        </span>
      </button>
      {attachments.error || failed ? (
        <p className="pk-note" role={attachments.error ? 'alert' : 'status'}>
          {attachments.error || tr('{0} 个文件没传上去，暂时不能发送', '{0} not uploaded, so this cannot be sent yet', { 0: failed })}
          {failed && !filesOpen ? (
            <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => choose('files')}>{tr('查看', 'Show')}</button>
          ) : null}
        </p>
      ) : null}
      {orbit ? (
        <Orbit node={orbitNode} anchor={tokenRef} title={[name, ...notes].join(' · ')} total={total} failed={failed} leaving={orbit === 'leaving'}
          onEnter={hold} onLeave={leaveSoon} onChoose={choose} />
      ) : null}
      {filesOpen ? (
        <PocketFiles anchor={tokenRef} name={name} value={attachments} disabled={disabled} takeFocus={filesOpen === 'keyboard'} onClose={() => setFilesOpen(false)} />
      ) : null}
    </>
  );
}

/** Follows its anchor, which moves as the capsules around it grow. */
function useAnchorBox(anchor: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState<{ left: number; top: number; x: number } | null>(null);
  const place = useCallback(() => {
    const rect = anchor.current?.getBoundingClientRect();
    if (!rect) return;
    setBox((now) => (now && now.left === rect.left && now.top === rect.top ? now : { left: rect.left, top: rect.top, x: rect.left + 15 }));
  }, [anchor]);
  useLayoutEffect(place);
  useEffect(() => {
    addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [place]);
  return box;
}

function Orbit({ node, anchor, title, total, failed, leaving, onEnter, onLeave, onChoose }: {
  node: RefObject<HTMLDivElement | null>;
  anchor: RefObject<HTMLButtonElement | null>;
  title: string;
  total: number;
  failed: number;
  leaving: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onChoose: (choice: Choice) => void;
}) {
  const box = useAnchorBox(anchor);
  const [hot, setHot] = useState<Choice | null>(null);
  // The choices travel out from under the pointer, so they only react once they have arrived.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 180);
    return () => clearTimeout(timer);
  }, []);
  const label = useRef<HTMLSpanElement>(null);
  // Beside a window edge the whole fan moves inwards, and up a little so it still clears the face.
  const x = box ? Math.max(FAN_ROOM, Math.min(innerWidth - FAN_ROOM, box.x)) : 0;
  const raise = box ? Math.abs(x - box.x) * 0.22 : 0;
  const text: Record<Choice, string> = {
    settings: tr('模型、强度和权限', 'Model, effort and permission'),
    files: failed
      ? tr('{0} 个文件没传上去', '{0} not uploaded', { 0: failed })
      : total ? tr('已放入 {0} 个文件', '{0} files inside', { 0: total }) : tr('还没有文件', 'No files yet'),
    add: tr('添加图片或文件', 'Add images or files'),
  };
  // The label is centred over the face unless the window edge is too close.
  useLayoutEffect(() => {
    if (!label.current || !box) return;
    const half = (label.current.firstElementChild as HTMLElement).offsetWidth / 2;
    label.current.style.width = half * 2 + 'px';
    label.current.style.left = Math.max(8 + half - x, Math.min(0, innerWidth - 8 - half - x)) + 'px';
  });
  if (!box) return null;
  const choice = (id: Choice, icon: 'system' | 'image' | 'plus', x: number, y: number, order: number) => (
    <button
      type="button"
      role="menuitem"
      className="pk-choice"
      data-choice={id}
      aria-label={text[id]}
      style={{ '--x': x + 'px', '--y': y + 'px', '--d': order * 32 + 'ms' } as CSSProperties}
      onPointerEnter={() => setHot(id)}
      onPointerLeave={() => setHot(null)}
      onFocus={() => setHot(id)}
      onBlur={() => setHot(null)}
      onClick={() => onChoose(id)}
    >
      <Icon name={icon} size={17} strokeWidth={1.5} />
      {id === 'files' && total ? <span className="pk-count" data-failed={failed ? '1' : undefined}>{failed ? '!' : total}</span> : null}
    </button>
  );
  return createPortal(
    <div
      ref={node}
      className="pk-orbit"
      role="menu"
      aria-label={title}
      data-open={leaving ? undefined : '1'}
      data-ready={ready ? '1' : undefined}
      style={{ left: x, top: box.top + 15 - raise }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>('.pk-choice')];
        all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
      }}
    >
      <span className="pk-reach" />
      <span ref={label} className="pk-label"><span key={hot ?? 'title'}>{hot ? text[hot] : title}</span></span>
      {choice('settings', 'system', -43, -34, 0)}
      {choice('files', 'image', 0, -56, 1)}
      {choice('add', 'plus', 43, -34, 2)}
    </div>,
    document.body,
  );
}

/** The files already given to this agent. */
function PocketFiles({ anchor, name, value, disabled, takeFocus, onClose }: {
  anchor: RefObject<HTMLButtonElement | null>;
  name: string;
  value: Attachments;
  disabled?: boolean;
  /** Opened from the keyboard: the list takes the focus and hands it back to the face. */
  takeFocus: boolean;
  onClose: () => void;
}) {
  const box = useAnchorBox(anchor);
  const node = useRef<HTMLDivElement>(null);
  const viewerId = useId();
  const [viewing, setViewing] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const images = value.items.filter((item) => item.preview);
  const files = value.items.filter((item) => !item.preview);
  const index = images.findIndex((item) => item.key === viewing);
  const shown = index >= 0 ? images[index] : null;
  const placed = !!box;
  useEffect(() => { if (placed && takeFocus) node.current?.focus(); }, [placed, takeFocus]);
  useDismiss(!shown, () => [node.current, anchor.current], () => {
    if (node.current?.contains(document.activeElement)) anchor.current?.focus();
    onClose();
  });
  const actions = (item: Item) => (
    <>
      {item.state === 'failed' ? (
        <button type="button" className="pk-retry" disabled={disabled} aria-label={tr('重新上传 ', 'Retry ') + item.file.name} onClick={() => value.retry(item.key)}>
          <Icon name="refresh" size={13} />{tr('重试', 'Retry')}
        </button>
      ) : null}
      <button type="button" className="pk-remove" disabled={disabled} aria-label={tr('移除 ', 'Remove ') + item.file.name}
        onClick={() => {
          // The pressed button goes with its file; keep the keyboard inside the list.
          if (node.current?.contains(document.activeElement)) node.current.focus();
          value.remove(item.key);
        }}>
        <Icon name="close" size={11} strokeWidth={2.2} />
      </button>
    </>
  );
  if (!box) return null;
  const title = tr('给 {0} 的文件', 'Files for {0}', { 0: name });
  return createPortal(
    <div
      ref={node}
      className="pk-files"
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      style={{ left: Math.max(8, Math.min(box.left - 6, innerWidth - 308)), bottom: innerHeight - box.top + 8, maxHeight: Math.min(380, box.top - 20) }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="pk-files-head"><b>{title}</b><span>{value.items.length || ''}</span></div>
      {!value.items.length ? <p className="pk-hint">{tr('还没有文件。粘贴或拖进来就会收在这里。', 'No files yet. Paste or drop them here.')}</p> : null}
      {images.length ? (
        <ul className="pk-grid">
          {images.map((item) => (
            <li key={item.key} data-state={item.state} title={item.error ? item.file.name + '\n' + item.error : item.file.name}>
              <button type="button" className="pk-thumb" aria-haspopup="dialog" aria-label={tr('预览图片：', 'Preview image: ') + item.file.name}
                onClick={(event) => { opener.current = event.currentTarget; setViewing(item.key); }}>
                <img src={item.preview} alt="" draggable={false} />
              </button>
              {uploading(item) ? <span className="pk-cover"><span className="pk-ring" /></span> : null}
              {actions(item)}
            </li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <ul className="pk-list">
          {files.map((item) => (
            <li key={item.key} data-state={item.state} title={item.error ? item.file.name + '\n' + item.error : item.file.name}>
              <span className="pk-glyph">{uploading(item) ? <span className="pk-ring" /> : <Icon name="file" size={16} />}</span>
              <span className="pk-file">
                <span>{item.file.name}</span>
                <small>{item.state === 'failed' ? tr('没传上去', 'Not uploaded') : uploading(item) ? tr('正在上传…', 'Uploading…') : attachmentSize(item.artifact?.bytes ?? item.file.size)}</small>
              </span>
              {actions(item)}
            </li>
          ))}
        </ul>
      ) : null}
      {value.items.some((item) => item.file.type.startsWith('video/')) ? (
        <p className="pk-hint">{tr('视频作为文件发送；是否能读取内容取决于 Agent 的工具。', "Video is sent as a file. Whether it can be read depends on the agent's tools.")}</p>
      ) : null}
      {shown?.preview ? (
        <StepImageViewer
          id={viewerId}
          src={shown.preview}
          name={shown.file.name}
          subtitle={tr('待发送附件', 'Pending attachment')}
          downloadUrl={shown.preview.startsWith('/api/v1/attachments/') ? shown.preview + '&download=1' : shown.preview}
          downloadName={shown.file.name}
          pendingFile={shown.file}
          index={index}
          total={images.length}
          onIndexChange={(next) => setViewing(images[next]?.key ?? null)}
          onClose={() => setViewing(null)}
          returnFocus={opener.current}
        />
      ) : null}
    </div>,
    document.body,
  );
}
