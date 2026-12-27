import { t as agentT, useLocale } from './lib-i18n.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { AnimationMedia, AnimationSlot } from '../../teams/src/animation-contracts.ts';
import type { PresenceState } from './lib-types.ts';
import { animationClipFor, animationPlaybackRange, animationSlotFor, animationSlotLabel, resolveAnimationFrame, sameOriginAnimationUrl, type AnimationBuiltinProvider, type PlayableAnimationPack } from './lib-animation-player.ts';
import './styles-imported-character.css';

export interface ImportedCharacterProps {
  pack: PlayableAnimationPack;
  media: readonly AnimationMedia[];
  state: PresenceState;
  activityPhase?: string;
  daily?: boolean;
  milestone?: boolean;
  /** An explicit slot is for isolated previews, never a business-state update. */
  slot?: AnimationSlot;
  size: number;
  label: string;
  playing?: boolean;
  /** Only a user's explicit preview play action may bypass reduced motion. */
  allowReducedMotion?: boolean;
  replayKey?: string | number;
  onActionEnd?: () => void;
  renderBuiltin?: (provider: AnimationBuiltinProvider, slot: AnimationSlot, moving: boolean) => ReactNode;
}

/** A new semantic state mounts a fresh entry; a catalogue refresh cannot reroll its variant. */
export function ImportedCharacter(props: ImportedCharacterProps) {
  useLocale();
  const slot = props.slot ?? animationSlotFor(props);
  const entry = JSON.stringify([props.pack.id ?? 'preview', props.pack.revision ?? 0, slot, animationClipFor(props.pack, slot), props.replayKey ?? null]);
  return <CharacterEntry key={entry} {...props} slot={slot} />;
}

function CharacterEntry({ pack, media, slot, size, label, playing = true, allowReducedMotion = false, onActionEnd, renderBuiltin }: ImportedCharacterProps & { slot: AnimationSlot }) {
  useLocale();
  const [sample] = useState(Math.random);
  const frame = useMemo(() => resolveAnimationFrame(pack, media, slot, sample), [pack, media, slot, sample]);
  const container = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const savedTime = useRef(0);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    if (!element && video.current) {
      if (video.current.hasAttribute('src')) savedTime.current = video.current.currentTime;
      video.current.pause(); video.current.removeAttribute('src'); video.current.load();
    }
    video.current = element;
  }, []);
  const range = useRef<{ start: number; end: number } | null>(null);
  const finished = useRef(false);
  const onEnd = useRef(onActionEnd);
  onEnd.current = onActionEnd;
  const [cssSize, setCssSize] = useState(size);
  const [visible, setVisible] = useState(false);
  const [visibilityKnown, setVisibilityKnown] = useState(false);
  const [activated, setActivated] = useState(false);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [failure, setFailure] = useState<string | null>(null);
  const [failedCompact, setFailedCompact] = useState(false);
  const [ready, setReady] = useState(false);
  const [ended, setEnded] = useState(false);
  const origin = window.location.origin;
  const fullSource = sameOriginAnimationUrl(frame.media?.url, origin);
  const compactSource = cssSize <= 64 && !failedCompact ? sameOriginAnimationUrl(frame.media?.compact_url, origin) : undefined;
  const source = compactSource ?? fullSource;
  const isVideo = frame.media?.mime_type.startsWith('video/') === true;
  const isStill = frame.media?.mime_type.startsWith('image/') === true && !frame.media.animated;
  const sourceProblem = frame.media && !fullSource ? agentT("素材地址不可用", "Media URL unavailable")
    : frame.media && !isVideo && !isStill ? agentT("请重新导入此动画", "Import this animation again") : null;
  const problem = failure ?? sourceProblem ?? (frame.reason === 'media_unavailable' ? agentT("素材暂不可用", "Media temporarily unavailable") : null);
  const motionAllowed = playing && (!reduced || allowReducedMotion);
  const moving = motionAllowed && pageVisible && visible && !problem;
  const shouldPlay = moving && isVideo && !ended;
  const showVideo = motionAllowed && isVideo && !problem;
  const clip = frame.clip;
  const posters = [...new Set([
    ...(isStill && fullSource ? [fullSource] : []),
    ...frame.posterUrls.map(url => sameOriginAnimationUrl(url, origin)).filter((url): url is string => !!url),
  ])];
  const mediaStyle: CSSProperties = { objectFit: clip?.fit ?? 'contain', objectPosition: `${clip?.position_x ?? 50}% ${clip?.position_y ?? 50}%` };
  const mediaStatus = problem ? 'error' : frame.builtinProvider ? 'builtin' : showVideo ? ended ? 'ended' : ready ? shouldPlay ? 'playing' : 'paused' : 'loading' : 'poster';

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    setEnded(true);
    if (slot === 'milestone') onEnd.current?.();
  }, [slot]);
  const fail = useCallback((message: string) => {
    video.current?.pause();
    setFailure(message);
    if (slot === 'milestone') finish();
  }, [finish, slot]);
  const start = useCallback((element: HTMLVideoElement) => {
    if (finished.current) return;
    void element.play().catch(error => {
      if (video.current !== element || !element.isConnected) return;
      // A pause or source switch commonly aborts play(); that is not corrupt media.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!document.hidden) fail(agentT("暂时无法播放", "Playback temporarily unavailable"));
    });
  }, [fail]);
  const boundary = useCallback((element: HTMLVideoElement, force = false) => {
    const bounds = range.current;
    if (!bounds || finished.current || (!force && element.currentTime < bounds.end - Math.min(0.016, (bounds.end - bounds.start) / 4))) return;
    if (clip?.loop) {
      element.currentTime = bounds.start;
      if (moving) start(element);
    } else {
      element.pause();
      if (element.currentTime > bounds.end) element.currentTime = bounds.end;
      finish();
    }
  }, [clip?.loop, moving, start, finish]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const intersection = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
      setVisibilityKnown(true);
    });
    const resize = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setCssSize(entry.contentRect.width);
    });
    intersection.observe(element);
    resize.observe(element);
    return () => { intersection.disconnect(); resize.disconnect(); };
  }, []);

  useEffect(() => {
    if (visible && pageVisible && motionAllowed && !problem) { setActivated(true); return; }
    if (!activated) return;
    const timer = window.setTimeout(() => {
      const element = video.current;
      if (element?.hasAttribute('src')) {
        savedTime.current = element.currentTime;
        element.pause(); element.removeAttribute('src'); element.load();
      }
      setActivated(false);
      setReady(false);
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [visible, pageVisible, motionAllowed, problem, activated]);

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotion = () => setReduced(preference.matches);
    const updateVisibility = () => setPageVisible(!document.hidden);
    preference.addEventListener('change', updateMotion);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => { preference.removeEventListener('change', updateMotion); document.removeEventListener('visibilitychange', updateVisibility); };
  }, []);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (shouldPlay && activated) start(element);
    else element.pause();
    return () => element.pause();
  }, [shouldPlay, activated, source, start]);

  useEffect(() => { setReady(false); }, [source]);

  useEffect(() => {
    const element = video.current;
    // Whole clips use native looping/ended events. Only a trimmed end point
    // needs a callback on every video frame.
    if (!element || !shouldPlay || !activated || clip?.end_ms == null) return;
    let stopped = false;
    let handle = 0;
    const precise = typeof element.requestVideoFrameCallback === 'function';
    const tick = () => {
      if (stopped) return;
      boundary(element);
      if (!finished.current) handle = precise ? element.requestVideoFrameCallback(tick) : window.requestAnimationFrame(tick);
    };
    handle = precise ? element.requestVideoFrameCallback(tick) : window.requestAnimationFrame(tick);
    return () => {
      stopped = true;
      if (precise) element.cancelVideoFrameCallback(handle); else window.cancelAnimationFrame(handle);
    };
  }, [shouldPlay, activated, source, boundary, clip?.end_ms]);

  useEffect(() => {
    if (!shouldPlay || ready || !activated) return;
    const timer = window.setTimeout(() => fail(agentT("素材加载超时", "Media loading timed out")), 15000);
    return () => window.clearTimeout(timer);
  }, [shouldPlay, ready, activated, fail]);

  const hasFrameMedia = !!frame.media;
  const frameMediaId = frame.media?.id ?? null;
  useEffect(() => {
    void frameMediaId;
    // Milestones are ephemeral: an invisible/reduced-motion surface must never replay later.
    if (slot !== 'milestone') return;
    if (problem || (!hasFrameMedia && !frame.builtinProvider) || !motionAllowed || !pageVisible || (visibilityKnown && !visible)) {
      finish();
      return;
    }
    if (isStill) {
      const timer = window.setTimeout(finish, 1000);
      return () => window.clearTimeout(timer);
    }
  }, [slot, problem, hasFrameMedia, frameMediaId, frame.builtinProvider, motionAllowed, pageVisible, visibilityKnown, visible, isStill, finish]);

  const priorPlaying = useRef(playing);
  useEffect(() => {
    if (allowReducedMotion && playing && !priorPlaying.current) {
      // Explicit preview replay is local only; normal avatars never use this branch.
      finished.current = false;
      setEnded(false);
      setFailure(null);
      if (video.current && range.current) video.current.currentTime = range.current.start;
    }
    priorPlaying.current = playing;
  }, [playing, allowReducedMotion]);

  const slotLabel = animationSlotLabel(slot);
  return <span ref={container} className="imported-character" style={{ width: size, height: size }}
    role="img" aria-label={`${label} · ${slotLabel}${problem ? ` · ${problem}` : ''}`}
    data-character="imported" data-pack-id={pack.id ?? 'preview'} data-pack-revision={pack.revision} data-animation-slot={slot}
    data-media-id={frame.media?.id} data-media-status={mediaStatus} data-moving={moving} data-compact={!!compactSource} data-small={cssSize <= 64}>
    <span className="imported-character-surface">
      {frame.builtinProvider && renderBuiltin ? renderBuiltin(frame.builtinProvider, slot, moving) : <>
        <CharacterPoster key={`poster:${posters.join('|')}`} urls={posters} name={pack.name} style={mediaStyle}
          onUnavailable={!showVideo && !problem ? () => setFailure(agentT("静态图暂不可用", "Poster temporarily unavailable")) : undefined} />
        {showVideo && <video key={`video:${source}`} ref={attachVideo} src={activated ? source : undefined} poster={posters[0]}
          style={mediaStyle} className="imported-character-media" muted playsInline preload="metadata" aria-hidden="true"
          disablePictureInPicture onContextMenu={event => event.preventDefault()}
          loop={!!clip?.loop && clip.start_ms === 0 && clip.end_ms === null} data-loop={clip?.loop} data-ready={ready}
          onLoadedMetadata={event => {
            const element = event.currentTarget;
            const bounds = clip ? animationPlaybackRange(clip, element.duration) : null;
            if (!bounds) { fail(agentT("片段范围超出素材长度", "Clip range exceeds media duration")); return; }
            range.current = bounds;
            element.playbackRate = clip?.speed ?? 1;
            element.currentTime = Math.min(bounds.end, Math.max(bounds.start, savedTime.current));
          }}
          onCanPlay={event => { setReady(true); if (shouldPlay) start(event.currentTarget); }}
          onTimeUpdate={event => boundary(event.currentTarget)} onEnded={event => boundary(event.currentTarget, true)}
          onError={() => {
            if (compactSource && compactSource !== fullSource) { setFailedCompact(true); setReady(false); }
            else fail(agentT("素材解码失败", "Media decoding failed"));
          }} />}
      </>}
    </span>
    {slot !== 'daily' && <span className="imported-character-state" data-state={slot} aria-hidden="true">
      <span className="imported-character-state-symbol">{stateSymbol(slot)}</span><span className="imported-character-state-label">{slotLabel}</span>
    </span>}
    {problem && <span className="imported-character-error" aria-hidden="true" title={problem}><span>!</span><span>{problem}</span></span>}
  </span>;
}

function CharacterPoster({ urls, name, style, onUnavailable }: { urls: string[]; name: string; style: CSSProperties; onUnavailable?: () => void }) {
  useLocale();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (urls.length && attempt >= urls.length) onUnavailable?.(); }, [attempt, urls.length, onUnavailable]);
  const source = urls[attempt];
  return source ? <img className="imported-character-media imported-character-poster" src={source} style={style} alt="" draggable={false} decoding="async" onError={() => setAttempt(value => value + 1)} />
    : <span className="imported-character-placeholder" aria-hidden="true">{name.slice(0, 1) || agentT("角", "Character")}</span>;
}

function stateSymbol(slot: AnimationSlot): string {
  if (['failed', 'disconnected'].includes(slot)) return '×';
  if (['waiting_approval', 'blocked', 'unknown', 'stale'].includes(slot)) return '!';
  if (['paused', 'cancelled', 'cancelling'].includes(slot)) return 'Ⅱ';
  if (slot === 'completed') return '✓';
  if (slot === 'milestone') return '✦';
  if (slot === 'standby') return '·';
  if (['queued', 'waiting_dependency', 'waiting_model'].includes(slot)) return '…';
  return '●';
}
