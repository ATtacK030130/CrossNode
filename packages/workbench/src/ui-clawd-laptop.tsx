import animationData from './assets/claude/clawd-laptop.json' with { type: 'json' };
import { ComposerMascot } from './ui-composer-mascot.tsx';

const whole: [number, number] = [animationData.ip, animationData.op];

/** The crab on an empty Claude conversation's composer; a click replays its only animation. */
export function ClawdLaptop() {
  return <ComposerMascot animationData={animationData} arrival={whole} click={whole} mirrored />;
}
