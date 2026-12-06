import animationData from './assets/deepseek/whale-composer.json' with { type: 'json' };
import { ComposerMascot } from './ui-composer-mascot.tsx';

const segment = (name: string): [number, number] => {
  const marker = animationData.markers.find((item) => item.cm === name)!;
  return [marker.tm, marker.tm + marker.dr];
};
const arrival = segment('arrival');
const click = segment('click');

/** The whale plush surfaces out of an empty DeepSeek conversation's composer; a click makes it blow a spout. */
export function DeepseekWhale() {
  return <ComposerMascot animationData={animationData} arrival={arrival} click={click} />;
}
