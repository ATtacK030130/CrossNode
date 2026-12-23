import { useEffect, useRef, useState, type RefObject } from 'react';

/** False while a chip is first shown (a conversation was opened), true from then on. */
export function useShown(): RefObject<boolean> {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
  }, []);
  return shown;
}

/**
 * `data-still` for one animated part of a chip: parts that arrive with the chip just stand there,
 * and only parts that replace others later (a new level was picked) play their entrance. Decided
 * once per part, at mount: re-timing a finished CSS animation would play it again.
 */
export function useStill(shown: RefObject<boolean>): '' | undefined {
  const [still] = useState(() => !shown.current);
  return still ? '' : undefined;
}
