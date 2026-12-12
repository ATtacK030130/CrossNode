import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import './styles-daily-avatar.css';

const USER_IDLE_MS = 30_000;
const POINTER_THROTTLE_MS = 1000;

interface AvatarEnvironmentState {
  pageVisible: boolean;
  windowFocused: boolean;
  userActive: boolean;
  reduced: boolean;
  pixelRatio: number;
}

const avatarEnvListeners = new Set<() => void>();
let avatarEnvCleanup: (() => void) | null = null;
let avatarEnvState: AvatarEnvironmentState | null = null;

function readInitialAvatarEnv(): AvatarEnvironmentState {
  return {
    pageVisible: !document.hidden,
    windowFocused: true,
    userActive: true,
    reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    pixelRatio: window.devicePixelRatio || 1,
  };
}

function getAvatarEnvSnapshot(): AvatarEnvironmentState {
  if (!avatarEnvState) avatarEnvState = readInitialAvatarEnv();
  return avatarEnvState;
}

function updateAvatarEnv(patch: Partial<AvatarEnvironmentState>) {
  const current = getAvatarEnvSnapshot();
  const next: AvatarEnvironmentState = { ...current, ...patch };
  if (
    next.pageVisible === current.pageVisible &&
    next.windowFocused === current.windowFocused &&
    next.userActive === current.userActive &&
    next.reduced === current.reduced &&
    next.pixelRatio === current.pixelRatio
  ) {
    return;
  }
  avatarEnvState = next;
  for (const listener of avatarEnvListeners) listener();
}

function startAvatarEnvTracking(): () => void {
  avatarEnvState = readInitialAvatarEnv();
  let idleTimer: number | undefined;
  let lastPointerMark = 0;

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const scheduleIdleTimer = () => {
    clearIdleTimer();
    const state = getAvatarEnvSnapshot();
    if (!state.pageVisible || !state.windowFocused) return;
    idleTimer = window.setTimeout(() => {
      idleTimer = undefined;
      updateAvatarEnv({ userActive: false });
    }, USER_IDLE_MS);
  };

  const markUserActive = (ensureFocused = false) => {
    updateAvatarEnv(ensureFocused ? { windowFocused: true, userActive: true } : { userActive: true });
    scheduleIdleTimer();
  };

  const onPointerMove = () => {
    const now = Date.now();
    const state = getAvatarEnvSnapshot();
    if (state.userActive && now - lastPointerMark < POINTER_THROTTLE_MS) return;
    lastPointerMark = now;
    markUserActive(false);
  };

  const onDirectInput = () => {
    lastPointerMark = Date.now();
    markUserActive(true);
  };

  const onBlur = () => {
    clearIdleTimer();
    updateAvatarEnv({ windowFocused: false });
  };

  const onFocus = () => {
    lastPointerMark = Date.now();
    markUserActive(true);
  };

  const onVisibilityChange = () => {
    const visible = !document.hidden;
    if (visible) {
      lastPointerMark = Date.now();
      updateAvatarEnv({ pageVisible: true, userActive: true });
      scheduleIdleTimer();
    } else {
      clearIdleTimer();
      updateAvatarEnv({ pageVisible: false });
    }
  };

  let density = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  const updateDensity = () => {
    updateAvatarEnv({ pixelRatio: window.devicePixelRatio || 1 });
    density.removeEventListener('change', updateDensity);
    density = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    density.addEventListener('change', updateDensity);
  };

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const updateMotion = () => updateAvatarEnv({ reduced: motion.matches });

  density.addEventListener('change', updateDensity);
  window.addEventListener('resize', updateDensity);
  motion.addEventListener('change', updateMotion);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onDirectInput, { passive: true });
  window.addEventListener('keydown', onDirectInput, { passive: true });
  window.addEventListener('wheel', onDirectInput, { passive: true });
  window.addEventListener('touchstart', onDirectInput, { passive: true });
  scheduleIdleTimer();

  return () => {
    clearIdleTimer();
    density.removeEventListener('change', updateDensity);
    window.removeEventListener('resize', updateDensity);
    motion.removeEventListener('change', updateMotion);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerdown', onDirectInput);
    window.removeEventListener('keydown', onDirectInput);
    window.removeEventListener('wheel', onDirectInput);
    window.removeEventListener('touchstart', onDirectInput);
    avatarEnvState = null;
  };
}

function subscribeAvatarEnv(listener: () => void): () => void {
  if (avatarEnvListeners.size === 0) {
    avatarEnvCleanup = startAvatarEnvTracking();
  }
  avatarEnvListeners.add(listener);
  return () => {
    avatarEnvListeners.delete(listener);
    if (avatarEnvListeners.size === 0) {
      avatarEnvCleanup?.();
      avatarEnvCleanup = null;
    }
  };
}

export interface PortraitSource {
  src: string;
  poster: string;
  width: number;
}

export interface DailyAvatarPack {
  character: string;
  full: PortraitSource;
  compact: readonly PortraitSource[];
  /** Some card surfaces use a pre-rendered compact source above 64 CSS pixels. */
  compactAbove64?: boolean;
}

export function selectPortraitSource(pack: DailyAvatarPack, cssWidth: number, pixelRatio: number): PortraitSource {
  if ((!pack.compactAbove64 && cssWidth > 64) || pack.compact.length === 0) return pack.full;
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  // Small H.264 portraits use 4:2:0 chroma subsampling. Keep two source
  // pixels for each physical display pixel so hair, eyes and thin outlines
  // are not reconstructed from a same-size 40px stream.
  const pixels = Math.ceil(Math.max(1, cssWidth) * ratio * 2 - 0.01);
  return pack.compact.find((source) => source.width >= pixels) ?? pack.compact[pack.compact.length - 1];
}

/**
 * A preframed daily clip chosen for the actual CSS size and current display density.
 * With onLoopEnd the clip plays once per call so the caller can switch packs; an unchanged
 * pack restarts in place.
 */
export function DailyAvatar({ pack, size, label, onLoopEnd }: { pack: DailyAvatarPack; size: number; label: string; onLoopEnd?: () => void }) {
  const container = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const playbackTime = useRef(0);
  const [cssWidth, setCssWidth] = useState(size);
  const [visible, setVisible] = useState(false);
  const [activated, setActivated] = useState(false);
  const env = useSyncExternalStore(subscribeAvatarEnv, getAvatarEnvSnapshot, getAvatarEnvSnapshot);
  const { pageVisible, windowFocused, userActive, reduced, pixelRatio } = env;
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const selected = selectPortraitSource(pack, cssWidth, pixelRatio);
  const canActivate = visible && pageVisible && windowFocused && !reduced;
  const playing = canActivate && userActive && failedSource !== selected.src;

  const attachVideo = useCallback((node: HTMLVideoElement | null) => {
    if (!node && video.current) {
      if (video.current.hasAttribute('src')) playbackTime.current = video.current.currentTime;
      video.current.pause();
      video.current.removeAttribute('src');
      video.current.load();
    }
    video.current = node;
  }, []);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const intersection = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
    });
    const resize = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setCssWidth(entry.contentRect.width);
    });
    intersection.observe(element);
    resize.observe(element);
    return () => { intersection.disconnect(); resize.disconnect(); };
  }, []);

  useEffect(() => {
    if (canActivate) { setActivated(true); return; }
    // Brief scrolling or brief focus loss keeps the decoder warm; offscreen,
    // hidden, or unfocused portraits release their source/buffers and resume
    // at the same position when revisited.
    if (!activated) return;
    const timer = window.setTimeout(() => {
      const element = video.current;
      if (element?.hasAttribute('src')) {
        playbackTime.current = element.currentTime;
        element.pause(); element.removeAttribute('src'); element.load();
      }
      setActivated(false);
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [canActivate, activated]);

  useEffect(() => {
    if (playing) void video.current?.play().catch(() => {});
    else video.current?.pause();
  }, [playing, selected.src, activated]);

  return <span ref={container} className="character-video character-daily-avatar"
    data-character={pack.character} data-compact={selected !== pack.full} data-source-pixels={selected.width}
    style={{ width: size, height: size }} role="img" aria-label={label}>
    {reduced || failedSource === selected.src ? <img src={selected.poster} alt="" draggable={false} decoding="async"
      onError={(event) => { if (event.currentTarget.getAttribute('src') !== pack.full.poster) event.currentTarget.src = pack.full.poster; }} /> :
      <video key={selected.src} ref={attachVideo} src={activated ? selected.src : undefined}
        poster={selected.poster} muted loop={!onLoopEnd} playsInline preload="metadata" aria-hidden="true"
        // Decorative portrait: never expose the browser's native video menu / PiP.
        disablePictureInPicture onContextMenu={(event) => event.preventDefault()}
        onEnded={(event) => {
          const element = event.currentTarget;
          onLoopEnd?.();
          element.currentTime = 0;
          if (playing) void element.play().catch(() => {});
        }}
        onLoadedMetadata={(event) => {
          const element = event.currentTarget;
          if (playbackTime.current > 0 && Number.isFinite(element.duration) && element.duration > 0)
            element.currentTime = playbackTime.current % element.duration;
        }}
        onCanPlay={() => { if (playing) void video.current?.play().catch(() => {}); }}
        onError={() => setFailedSource(selected.src)} />}
  </span>;
}
