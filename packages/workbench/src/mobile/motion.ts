export const reduced = () =>
  document.documentElement.classList.contains('sim-reduced-motion') ||
  matchMedia('(prefers-reduced-motion: reduce)').matches;
export const standalone = () =>
  matchMedia('(display-mode: standalone)').matches ||
  !!(navigator as Navigator & { standalone?: boolean }).standalone;
export const project = (v: number, d = 0.998) => ((v / 1000) * d) / (1 - d);
export const rubberband = (x: number, dim: number, c = 0.55) => (x * dim * c) / (dim + c * Math.abs(x));

export function velocityTracker() {
  const samples: { pos: number; t: number }[] = [];
  return {
    push(pos: number, t: number) {
      samples.push({ pos, t });
      if (samples.length > 5) samples.shift();
    },
    velocity(t: number) {
      const last = samples.at(-1);
      if (!last || t - last.t > 80) return 0;
      const first = samples.find((sample) => last.t - sample.t < 100)!;
      return last.t > first.t ? ((last.pos - first.pos) * 1000) / (last.t - first.t) : 0;
    },
  };
}

type Options = { velocity?: number; damping?: number; done?: () => void; fade?: number };
/** Sub-stepped semi-implicit Euler. Retarget without resetting position or momentum. */
export function spring(
  zeta: number,
  response: number,
  paint: (value: number) => void,
  initial = 0,
  precision = 0.001,
) {
  const omega = (2 * Math.PI) / response,
    k = omega * omega;
  let x = initial,
    v = 0,
    goal = x,
    c = 2 * zeta * omega,
    frame = 0,
    last = 0;
  let done: (() => void) | undefined;
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    done = undefined;
  }
  function finish() {
    const callback = done;
    stop();
    x = goal;
    v = 0;
    paint(x);
    callback?.();
  }
  function tick(now: number) {
    const dt = Math.min(0.034, Math.max(0.001, (now - last) / 1000));
    last = now;
    for (let i = 0, h = dt / 6; i < 6; i++) {
      v += (-k * (x - goal) - c * v) * h;
      x += h * v;
    }
    if (Math.abs(v) < precision * 25 && Math.abs(x - goal) < precision) return finish();
    paint(x);
    frame = requestAnimationFrame(tick);
  }
  return {
    get value() {
      return x;
    },
    get velocity() {
      return v;
    },
    get moving() {
      return frame !== 0;
    },
    stop,
    set(value: number) {
      stop();
      x = goal = value;
      v = 0;
      paint(x);
    },
    to(target: number, options: Options = {}) {
      stop();
      goal = target;
      done = options.done;
      const simple = reduced();
      c = 2 * omega * (simple ? 1 : (options.damping ?? zeta));
      v = options.velocity ?? v;
      last = performance.now();
      if (simple) {
        const duration = options.fade;
        if (!duration) return finish();
        const start = x;
        function fade(now: number) {
          const fraction = Math.min(1, (now - last) / duration!);
          if (fraction >= 1) return finish();
          x = start + (goal - start) * fraction;
          paint(x);
          frame = requestAnimationFrame(fade);
        }
        frame = requestAnimationFrame(fade);
      } else frame = requestAnimationFrame(tick);
    },
  };
}
