import animationData from './assets/codex/tibo-composer.json' with { type: 'json' };
import { ComposerMascot } from './ui-composer-mascot.tsx';

const segment = (name: string): [number, number] => {
  const marker = animationData.markers.find((item) => item.cm === name)!;
  return [marker.tm, marker.tm + marker.dr];
};
const arrival = segment('arrival');
const click = segment('click');

/** Scribbled Tibo behind an empty Codex conversation's composer; a click makes him hammer a red button: Reset! */
export function CodexTibo() {
  return <ComposerMascot animationData={animationData} arrival={arrival} click={click} wide />;
}
