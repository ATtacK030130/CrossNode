import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import codexToDsh1x from './assets/team-interactions/office/codex-to-dsh-1x.mp4';
import codexToDsh2x from './assets/team-interactions/office/codex-to-dsh-2x.mp4';
import dshToCodex1x from './assets/team-interactions/office/dsh-to-codex-1x.mp4';
import dshToCodex2x from './assets/team-interactions/office/dsh-to-codex-2x.mp4';
import type { TeamInteraction } from './lib-team-interaction.ts';

/** Playback completion, rather than a wall-clock timeout, owns the first full pass. */
export function TeamInteractionVideo({ interaction, complete, visible, moving, fromAvatar, toAvatar, onFinish }: {
  interaction: TeamInteraction;
  complete: boolean;
  visible: boolean;
  moving: boolean;
  fromAvatar: ReactNode;
  toAvatar: ReactNode;
  onFinish: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const passed = useRef(false);
  const finish = useRef(onFinish);
  finish.current = onFinish;
  const [merged, setMerged] = useState(!moving);
  // Select once for this interaction; a display change must not restart its first pass.
  const [dense] = useState(() => window.devicePixelRatio > 1.25);
  const source = interaction.direction === 'codex-to-dsh'
    ? dense ? codexToDsh2x : codexToDsh1x
    : dense ? dshToCodex2x : dshToCodex1x;
  useEffect(() => {
    if (merged) return;
    const timer = window.setTimeout(() => setMerged(true), 240);
    return () => window.clearTimeout(timer);
  }, [merged]);
  useEffect(() => {
    if (complete && passed.current) finish.current();
  }, [complete]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (!visible || !merged) { element.pause(); return; }
    void element.play().catch(error => { if (error?.name !== 'AbortError') finish.current(); });
    return () => element.pause();
  }, [visible, merged]);
  return <span className="ts-interaction-capsule" data-merged={merged} data-direction={interaction.direction}>
    <span className="ts-interaction-fill" />
    <span className="ts-interaction-portraits" aria-hidden="true">
      <span>{toAvatar}</span><span>{fromAvatar}</span>
    </span>
    <video ref={video} className="ts-interaction-video" muted playsInline preload="auto"
      src={source}
      aria-hidden="true" disablePictureInPicture
      onError={() => finish.current()}
      onEnded={event => {
        passed.current = true;
        if (complete) { finish.current(); return; }
        const element = event.currentTarget;
        element.currentTime = 0;
        if (visible) void element.play().catch(error => { if (error?.name !== 'AbortError') finish.current(); });
      }} />
  </span>;
}
