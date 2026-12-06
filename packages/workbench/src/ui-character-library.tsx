import { t as agentT, useLocale } from './lib-i18n.ts';
import { useEffect, useRef, useState } from 'react';

type Clip = { id: string; label: string; usage: string; src: string; poster: string };

/** Previews are local UI only. They never emit a real milestone or modify appearances. */
export function CharacterLibrary({ clips, name }: { clips: Clip[]; name?: string }) {
  useLocale();
  const [selected, setSelected] = useState<string | null>(null);
  if (!clips.length) return null;
  return <section className="stack tight" aria-label={agentT("角色动画素材", "Character animation media")}>
    <div className="row"><h3 className="h3 grow">{name ?? agentT("角色", "Character")} · {clips.length}{agentT("段动画", "animation clips")}</h3><span className="muted" style={{ fontSize: 12 }}>{agentT("本机角色素材", "Local character media")}</span></div>
    <div className="character-library">
      {clips.map((clip) => <ClipPreview key={clip.id} clip={clip} active={selected === clip.id} onToggle={() => setSelected(selected === clip.id ? null : clip.id)} onEnd={() => setSelected(null)} />)}
    </div>
  </section>;
}
function ClipPreview({ clip, active, onToggle, onEnd }: { clip: Clip; active: boolean; onToggle: () => void; onEnd: () => void }) {
  useLocale();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (!active) { el.pause(); return; }
    setError(false);
    el.currentTime = 0;
    void el.play().catch(() => setError(true));
    return () => el.pause();
  }, [active]);
  return <button type="button" className="character-library-clip" aria-pressed={active} aria-label={`${active ? agentT("暂停", "Pause") : agentT("预览", "Preview")}${clip.label}`} onClick={onToggle}>
    <span className="character-library-frame"><video ref={video} src={active ? clip.src : undefined} poster={clip.poster} preload="none" muted playsInline loop={!clip.id.startsWith('milestone_level_up')} onEnded={onEnd} onError={() => setError(true)} aria-hidden="true" /></span>
    <b>{clip.label}</b><span>{error ? agentT("无法播放，点击重试", "Cannot play; click to retry") : clip.usage}</span>
  </button>;
}
