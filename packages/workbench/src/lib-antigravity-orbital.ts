/**
 * The orbital cloud of Antigravity's effort module: particles on the shape of an atomic orbital,
 * drawn on a canvas as the short dashes of Antigravity's particle fields. The sectoral harmonics
 * sin^l θ · cos lφ make one family that reads at a glance (sphere, two, four, six, eight petals)
 * and the sign of each lobe takes one of two inks.
 *
 * Motion answers input: particles reorganise on a change (a ring is absorbed going up, a photon
 * leaves going down), then the cloud comes to rest within about a second and nothing runs. It only
 * floats while the pointer is on it, so an open panel left alone costs nothing.
 */

export type CloudTarget = {
  l: number;
  size: number;
  /** An explicit level: crisp. Following the default it is unobserved, ghostly and unsettled. */
  observed: boolean;
  /** The default is unknown: every orbital at once, faintly. */
  superposed: boolean;
};

/** Inks are #rrggbb. */
export type CloudInk = { a: string; b: string; core: string; additive: boolean };

/** Where an emitted photon heads, in CSS pixels of the canvas. */
export type Photon = { color: string; x: number; y: number };

const TAU = Math.PI * 2;
/** Reach of each family: more energy, further from the nucleus. */
const REACH = [0.6, 0.86, 0.96, 1.03, 1.08];
/** Where the first petal points at rest, chosen so each silhouette reads at once. */
const PHASE = [0, Math.PI / 7, Math.PI / 4, 0, Math.PI / 8];
/** Petals narrow as they multiply, so six and eight still stand apart (visual exponents). */
const NARROW = [0, 0.7, 1.05, 1.75, 2.2];
const TILT = 0.84;
const FOCAL = 3.8;
/** How long a change keeps the cloud floating; with the fade after it, about 1.1 s in all. */
const AWAKE_MS = 700;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Cloud = { pos: Float32Array; sign: Int8Array };
const clouds = new Map<string, Cloud>();

function sample(l: number, count: number): Cloud {
  const key = `${l}:${count}`;
  const cached = clouds.get(key);
  if (cached) return cached;
  const random = seeded(131 + l * 977 + count);
  const points: Array<[number, number, number, number]> = [];
  while (points.length < count) {
    const cosT = 2 * random() - 1;
    const sinT = Math.sqrt(1 - cosT * cosT);
    const phi = TAU * random();
    let shape = 1;
    let sign = 1;
    if (l === 0) {
      sign = random() < 0.76 ? 1 : -1;
    } else {
      const wave = Math.cos(l * (phi - PHASE[l]!));
      shape = Math.pow(sinT, 1.5) * Math.pow(Math.abs(wave), NARROW[l]!);
      if (random() > shape * shape) continue;
      sign = wave >= 0 ? 1 : -1;
    }
    // Most particles sit on the surface so the petals read; some fill the volume.
    const depth =
      random() < 0.76
        ? 0.86 + 0.14 * random()
        : l > 1
          ? 0.45 + 0.4 * random()
          : 0.22 + 0.62 * random();
    const r = REACH[l]! * shape * depth;
    points.push([r * sinT * Math.cos(phi), r * sinT * Math.sin(phi), r * cosT, sign]);
  }
  // Ordered by azimuth: a particle's partner in another orbital is nearby, so changes open like petals.
  points.sort(
    (a, b) =>
      Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]) ||
      Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]),
  );
  const cloud = { pos: new Float32Array(count * 3), sign: new Int8Array(count) };
  points.forEach(([x, y, z, s], i) => {
    cloud.pos.set([x, y, z], i * 3);
    cloud.sign[i] = s;
  });
  clouds.set(key, cloud);
  return cloud;
}

/** s, p, d and f at once. */
function superposition(count: number): Cloud {
  const cloud = { pos: new Float32Array(count * 3), sign: new Int8Array(count) };
  for (let i = 0; i < count; i++) {
    const from = sample(i % 4, count);
    cloud.pos.set(from.pos.subarray(i * 3, i * 3 + 3), i * 3);
    cloud.sign[i] = from.sign[i]!;
  }
  return cloud;
}

const rgb = (hex: string): string => {
  const v = parseInt(hex.replace('#', ''), 16);
  return Number.isFinite(v) ? `${(v >> 16) & 255},${(v >> 8) & 255},${v & 255}` : '128,128,128';
};

export type OrbitalAngles = { spin: number; tiltBy: number };

export type OrbitalProjectionFrame = {
  cx: number;
  cy: number;
  R: number;
  spin: number;
  tiltBy: number;
};

/** Apply pointer drag delta (in CSS pixels) to the orbital's spin and clamped tilt offset. */
export function applyOrbitalDrag(angles: OrbitalAngles, dx: number, dy: number): OrbitalAngles {
  return {
    spin: angles.spin + dx * 0.012,
    tiltBy: clamp(angles.tiltBy - dy * 0.008, -0.75, 0.55),
  };
}

function createOrbitalProjector({ cx, cy, R, spin, tiltBy }: OrbitalProjectionFrame) {
  const tilt = TILT + tiltBy;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const ca = Math.cos(spin);
  const sa = Math.sin(spin);
  return {
    ct,
    project(x: number, y: number, z: number) {
      const rx = x * ca - y * sa;
      const ry = x * sa + y * ca;
      const up = ry * ct + z * st;
      const toward = z * ct - ry * st;
      const s = FOCAL / (FOCAL - toward);
      return { x: cx + rx * R * s, y: cy - up * R * s, s, toward, rx, ry };
    },
  };
}

/** Project a 3D orbital point to canvas CSS coordinates for a given camera frame. */
export function projectOrbitalPoint(
  x: number,
  y: number,
  z: number,
  frame: OrbitalProjectionFrame,
) {
  return createOrbitalProjector(frame).project(x, y, z);
}

export type OrbitalCloudOptions = {
  count?: number;
  /** No animation at all (reduced motion). */
  still?: boolean;
  /** Float, sway and circle while awake (after a change, or under the pointer). */
  ambient?: boolean;
  /** Stretches the motion; 1 is the shipped pace. */
  tempo?: number;
  /** Size of the cloud relative to the stage default. */
  zoom?: number;
};

export function createOrbitalCloud(canvas: HTMLCanvasElement, options: OrbitalCloudOptions = {}) {
  const { count = 1150, still = false, ambient = true, zoom = 1 } = options;
  let tempo = options.tempo ?? 1;
  const ctx = canvas.getContext('2d');
  const random = seeded(4);
  const delay = Float32Array.from({ length: count }, () => random());
  const phase = Float32Array.from({ length: count }, () => random() * TAU);
  const pos = new Float32Array(count * 3);
  const sign = new Int8Array(count);
  const from = new Float32Array(count * 3);
  const fromSign = new Int8Array(count);
  let goal: Cloud = sample(0, count);
  pos.set(goal.pos);
  sign.set(goal.sign);

  let target: CloudTarget = { l: 0, size: 1, observed: true, superposed: false };
  let ink: CloudInk = { a: '#3186ff', b: '#9b72cb', core: '#ffffff', additive: false };
  let shown = false;
  let W = 0;
  let H = 0;
  let scale = 1;
  let observed = 1;
  let size = 1;
  let spin = 0;
  /** How far the cloud still is from its resting angle. */
  let astray = 0;
  /** Seconds of ambient motion so far: it stands still while the cloud rests, so waking never jumps. */
  let clock = 0;
  /** 1 floating, 0 at rest. */
  let vigor = 1;
  let awakeUntil = 0;
  /** When the pointer last moved over the field. */
  let nudged = -1000;
  let boost = 0;
  let tiltBy = 0;
  let orbit = 0;
  let busyRunning = false;
  let held = false;
  const pointer = { x: 0, y: 0, on: false, strength: 0 };

  let morph: { start: number; dur: number; dir: number; from: number } | null = null;
  let ring: { start: number; dur: number } | null = null;
  let photon: ({ start: number; dur: number } & Photon) | null = null;
  let settle: { start: number; dur: number } | null = null;
  let queue: CloudTarget[] = [];
  let queueAt = 0;
  let nextPulse = 0;

  let frame = 0;
  let last = 0;
  let drawn = 0;
  let dead = false;

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    W = w;
    H = h;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    scale = dpr;
    paint(performance.now());
  };

  /** Moves every particle toward `goal`, from wherever it is now. */
  const startMorph = (next: CloudTarget, now: number, dur: number) => {
    from.set(pos);
    fromSign.set(sign);
    goal = next.superposed ? superposition(count) : sample(next.l, count);
    morph = { start: now, dur: dur * tempo, dir: next.l >= target.l ? 1 : -1, from: target.l };
  };

  /** Reasons to float: something just changed, or the pointer is on the cloud. */
  const awake = (now: number) => held || pointer.on || now < awakeUntil;
  const repelling = () => pointer.on && !held;
  const stir = (now: number) => {
    awakeUntil = now + AWAKE_MS * tempo;
  };

  const step = (now: number, dt: number) => {
    if (queue.length && now >= queueAt) {
      const next = queue.shift()!;
      startMorph(next, now, 520);
      ring = { start: now, dur: 520 * tempo };
      boost += 1.6;
      target = next;
      queueAt = now + 560 * tempo;
      stir(now);
    }
    const stirred = awake(now);
    vigor += ((stirred ? 1 : 0) - vigor) * (1 - Math.exp(-dt * 10));
    clock += dt * vigor;
    if (morph) {
      const t = (now - morph.start) / morph.dur;
      let done = true;
      for (let i = 0; i < count; i++) {
        const p = clamp((t - delay[i]! * 0.3) / 0.7, 0, 1);
        if (p < 1) done = false;
        const e = ease(p);
        const k = i * 3;
        const x = lerp(from[k]!, goal.pos[k]!, e);
        const y = lerp(from[k + 1]!, goal.pos[k + 1]!, e);
        const z = lerp(from[k + 2]!, goal.pos[k + 2]!, e);
        // Electrons are swirled up into the new shape rather than sliding straight to it.
        const arc = Math.sin(Math.PI * e);
        const swirl = arc * 0.8 * morph.dir;
        const push = 1 + arc * (morph.dir > 0 ? 0.16 : -0.12);
        const c = Math.cos(swirl);
        const s = Math.sin(swirl);
        pos[k] = (x * c - y * s) * push;
        pos[k + 1] = (x * s + y * c) * push;
        pos[k + 2] = z * push;
        sign[i] = e < 0.5 ? fromSign[i]! : goal.sign[i]!;
      }
      if (done) {
        pos.set(goal.pos);
        sign.set(goal.sign);
        morph = null;
      }
    }
    const follow = 1 - Math.exp((-dt * 11) / tempo);
    observed += ((target.observed && !target.superposed ? 1 : 0) - observed) * follow;
    size += (target.size - size) * follow;
    // Once nothing asks for motion, what is left of a turn is finished briskly.
    boost *= Math.exp(-dt * (stirred ? 2.6 : 7));
    if (!held) {
      spin += boost * dt;
      if (busyRunning && stirred) {
        spin += 0.62 * dt;
        astray = 0;
      } else {
        // It sways about the angle where its petals read; a turn comes back to the nearest
        // identical orientation rather than unwinding.
        const period = TAU / Math.max(1, target.l);
        const rest = ambient ? Math.sin(clock / 2.3) * 0.3 : 0;
        const home = rest + Math.round((spin - rest) / period) * period;
        const pace = Math.abs(boost) > 0.7 ? 0.5 : stirred ? 2.4 : 6;
        spin += (home - spin) * (1 - Math.exp(-dt * pace));
        // A swaying cloud always trails its own sway; only one coming to rest is astray.
        astray = ambient && stirred ? 0 : home - spin;
      }
    }
    orbit += (busyRunning ? 4.2 : 1.9) * (morph ? 2.4 : 1) * dt * vigor;
    if (!held) tiltBy *= Math.exp(-dt * 4);
    // A hand turning the cloud is not also pushing it: the field makes way only for a free pointer,
    // or the spot where the drag began would stay hollow while the cloud turns through it.
    pointer.strength +=
      ((repelling() ? 1 : 0) - pointer.strength) * (1 - Math.exp(-dt * (held ? 24 : 10)));
    if (ring && now - ring.start >= ring.dur) ring = null;
    if (photon && now - photon.start >= photon.dur) photon = null;
    if (settle && now - settle.start >= settle.dur) settle = null;
    if (busyRunning && stirred && now >= nextPulse) {
      ring = { start: now, dur: 900 };
      nextPulse = now + 1700;
    }
  };

  /** Anything moving beyond the gentle float. */
  const lively = (now: number) =>
    !!(morph || ring || photon || settle || queue.length || held) ||
    now - nudged < 120 ||
    Math.abs((repelling() ? 1 : 0) - pointer.strength) > 0.02 ||
    Math.abs(boost) > 0.04 ||
    Math.abs(astray) > 0.01 ||
    Math.abs(tiltBy) > 0.01 ||
    Math.abs((target.observed && !target.superposed ? 1 : 0) - observed) > 0.01 ||
    Math.abs(target.size - size) > 0.005;

  const loop = (now: number) => {
    frame = 0;
    if (dead) return;
    const dt = clamp((now - last) / 1000, 0, 0.05);
    const busy = lively(now);
    // The gentle float needs only half the frames.
    if (busy || now - drawn >= 30) {
      last = now;
      step(now, dt);
      paint(now);
    }
    // At rest the last frame stays on screen and no frame is asked for until something happens.
    if (busy || awake(now) || vigor > 0.01) frame = requestAnimationFrame(loop);
  };
  const wake = () => {
    if (still || dead || frame) return;
    last = performance.now();
    frame = requestAnimationFrame(loop);
  };

  function paint(now: number) {
    if (!ctx || !W || !H) return;
    drawn = now;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // Everything ambient follows the cloud's own clock, which holds still at rest.
    const t = clock;
    const float = ambient && !still ? Math.sin(t * 1.35) * 2.5 : 0;
    // Slightly right of and above centre: clear of the wordmark and the spectrum.
    const cx = W * (zoom > 1 ? 0.5 : 0.515);
    const cy = H * (zoom > 1 ? 0.52 : 0.495) + float;
    let breathe = 1;
    if (settle) {
      const k = clamp((now - settle.start) / settle.dur, 0, 1);
      breathe = 1 - Math.sin(Math.PI * k) * 0.13;
    }
    const R = Math.min(W * 0.252, H * 0.475) * zoom * size * breathe;
    const { ct, project } = createOrbitalProjector({ cx, cy, R, spin, tiltBy });
    const inks = [rgb(ink.a), rgb(ink.b)];
    const core = rgb(ink.core);
    ctx.globalCompositeOperation = ink.additive ? 'lighter' : 'source-over';

    // A soft volume behind each lobe; old and new cross-fade while the cloud reorganises.
    const halos = (l: number, weight: number) => {
      if (weight <= 0.02) return;
      const lobes = l === 0 ? 1 : l * 2;
      for (let i = 0; i < lobes; i++) {
        const phi = PHASE[l]! + (l ? (i * Math.PI) / l : 0);
        const reach = l === 0 ? 0 : REACH[l]! * 0.58;
        const p = project(Math.cos(phi) * reach, Math.sin(phi) * reach, 0);
        const radius = R * REACH[l]! * (l === 0 ? 1.05 : Math.max(0.24, 0.5 - l * 0.065)) * p.s;
        const alpha =
          ((ink.additive ? 0.3 : 0.17) * weight * (0.65 + 0.35 * observed)) / (l > 2 ? 1.6 : 1);
        const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
        glow.addColorStop(0, `rgba(${inks[i % 2]},${alpha})`);
        glow.addColorStop(1, `rgba(${inks[i % 2]},0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, TAU);
        ctx.fill();
      }
    };
    if (!target.superposed) {
      if (morph) {
        const k = clamp((now - morph.start) / morph.dur, 0, 1);
        halos(morph.from, 1 - k);
        halos(target.l, k);
      } else halos(target.l, 1);
    }

    // The absorbed quantum: a ring leaving the nucleus in the orbital plane.
    if (ring) {
      const k = clamp((now - ring.start) / ring.dur, 0, 1);
      const radius = 0.16 + 1.12 * easeOut(k);
      ctx.strokeStyle = `rgba(${inks[0]},${Math.pow(1 - k, 1.6) * 0.85})`;
      ctx.lineWidth = 2.2 - 1.4 * k;
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * TAU;
        const p = project(Math.cos(a) * radius, Math.sin(a) * radius, 0);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      }
      ctx.stroke();
    }

    // Particles, batched by ink and depth. Small clouds are drawn with a finer pen.
    const grain = zoom > 1 ? 0.66 : 1;
    const paths = Array.from({ length: 8 }, () => new Path2D());
    const loose = 1 - observed;
    // Unobserved, the dashes shorten towards dots and tremble, but the shape stays legible.
    const stretch = 0.42 + 0.58 * observed;
    const reachOfPointer = 54;
    for (let i = 0; i < count; i++) {
      const k = i * 3;
      const p = project(pos[k]!, pos[k + 1]!, pos[k + 2]!);
      let x = p.x;
      let y = p.y;
      if (loose > 0.02 && !still) {
        x += Math.sin(t * 5.2 + phase[i]!) * 1.4 * loose;
        y += Math.cos(t * 4.3 + phase[i]! * 1.7) * 1.4 * loose;
      }
      // Antigravity: the field moves out of the pointer's way.
      if (pointer.strength > 0.02) {
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        const d = Math.hypot(dx, dy);
        if (d < reachOfPointer) {
          const f = (Math.pow(1 - d / reachOfPointer, 2) * 22 * pointer.strength) / (d || 1);
          x += dx * f;
          y += dy * f;
        }
      }
      // Each dash lies along the direction the cloud turns.
      let tx = -p.ry;
      let ty = -p.rx * ct;
      const norm = Math.hypot(tx, ty) || 1;
      const shimmer = still ? 1 : 0.82 + 0.36 * Math.sin(t * 2.1 + phase[i]!);
      const half = (0.3 + 1.6 * stretch * shimmer) * p.s * grain;
      tx = (tx / norm) * half;
      ty = (ty / norm) * half;
      const depth = Math.min(3, Math.max(0, Math.floor(((p.toward + 1) / 2) * 4)));
      const path = paths[(sign[i]! > 0 ? 0 : 4) + depth]!;
      path.moveTo(x - tx, y - ty);
      path.lineTo(x + tx, y + ty);
    }
    ctx.lineCap = 'round';
    const dim = (0.74 + 0.26 * observed) * (target.superposed ? 0.82 : 1);
    for (let n = 0; n < 8; n++) {
      const depth = n % 4;
      ctx.strokeStyle = `rgb(${inks[n < 4 ? 0 : 1]})`;
      const alpha = [0.4, 0.62, 0.85, 1][depth]! * dim;
      const width = [1.15, 1.5, 1.9, 2.35][depth]! * grain;
      // On dark scenes the particles glow, like gas in a tube.
      if (ink.additive) {
        ctx.globalAlpha = alpha * 0.14 * observed;
        ctx.lineWidth = width * 3.4;
        ctx.stroke(paths[n]!);
      }
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.stroke(paths[n]!);
    }
    ctx.globalAlpha = 1;

    // One electron walking the rose of the orbital, with its trail.
    if (observed > 0.4 && !still && ambient) {
      const l = target.l;
      const at = (u: number) => {
        if (l === 0) return project(Math.cos(u) * 0.6, Math.sin(u) * 0.6, Math.sin(u * 2) * 0.14);
        const r = REACH[l]! * 0.9 * Math.pow(Math.abs(Math.cos(l * (u - PHASE[l]!))), 0.6);
        return project(Math.cos(u) * r, Math.sin(u) * r, 0);
      };
      const spacing = 0.052 / Math.max(1, l * 0.7);
      for (let j = 18; j >= 0; j--) {
        const p = at(orbit - j * spacing);
        const k = 1 - j / 19;
        ctx.fillStyle = `rgba(${j ? inks[0] : core},${k * k * observed})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, (0.6 + 2 * k) * p.s, 0, TAU);
        ctx.fill();
      }
    }

    // Nucleus: a Gemini sparkle in a small glow.
    const nucleus = ctx.createRadialGradient(cx, cy, 0, cx, cy, 17 * Math.min(1, zoom));
    nucleus.addColorStop(0, `rgba(${core},0.95)`);
    nucleus.addColorStop(0.28, `rgba(${core},0.4)`);
    nucleus.addColorStop(1, `rgba(${core},0)`);
    ctx.fillStyle = nucleus;
    ctx.beginPath();
    ctx.arc(cx, cy, 17, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    const star =
      (zoom > 1 ? 4.5 : 7.5) *
      (ring ? 1 + Math.sin((Math.PI * (now - ring.start)) / ring.dur) * 0.55 : 1);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(still ? 0 : Math.sin(t * 0.5) * 0.2 + boost * 0.5);
    ctx.fillStyle = `rgb(${core})`;
    ctx.shadowColor = `rgba(${inks[0]},0.9)`;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(0, -star);
    ctx.quadraticCurveTo(star * 0.12, -star * 0.12, star, 0);
    ctx.quadraticCurveTo(star * 0.12, star * 0.12, 0, star);
    ctx.quadraticCurveTo(-star * 0.12, star * 0.12, -star, 0);
    ctx.quadraticCurveTo(-star * 0.12, -star * 0.12, 0, -star);
    ctx.fill();
    ctx.restore();

    // The emitted quantum: a wave packet flying to its line in the spectrum.
    if (photon) {
      const k = clamp((now - photon.start) / photon.dur, 0, 1);
      const dx = photon.x - cx;
      const dy = photon.y - cy;
      const length = Math.hypot(dx, dy) || 1;
      const nx = -dy / length;
      const ny = dx / length;
      const packet = new Path2D();
      let pen = false;
      for (let i = 0; i <= 48; i++) {
        const u = i / 48;
        // Light keeps one speed, which also keeps the packet in view all the way.
        const q = k * 1.34 - 0.26 + u * 0.36;
        if (q < 0.06 || q > 1) {
          pen = false;
          continue;
        }
        const wave = Math.sin(u * TAU * 3.2) * 7 * Math.sin(Math.PI * u);
        const x = cx + dx * q + nx * wave;
        const y = cy + dy * q + ny * wave;
        if (pen) packet.lineTo(x, y);
        else packet.moveTo(x, y);
        pen = true;
      }
      // A white-hot core inside its colour, so it shows against a cloud of the same hue.
      ctx.shadowColor = photon.color;
      ctx.shadowBlur = 10;
      ctx.strokeStyle = photon.color;
      ctx.lineWidth = 4.6;
      ctx.stroke(packet);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke(packet);
    }
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  return {
    /**
     * Shows a level. The first call draws the cloud assembling from the nucleus; later ones morph.
     * `photon` is emitted when energy is given up (a step down).
     */
    show(next: CloudTarget, change: { photon?: Photon | null } = {}) {
      const now = performance.now();
      const was = target;
      queue = [];
      if (!shown || still) {
        const first = !shown;
        shown = true;
        stir(now);
        target = next;
        goal = next.superposed ? superposition(count) : sample(next.l, count);
        observed = next.observed && !next.superposed ? 1 : 0;
        size = next.size;
        morph = null;
        if (first && !still) {
          // Assemble from the nucleus.
          for (let i = 0; i < count * 3; i++) pos[i] = goal.pos[i]! * 0.06;
          sign.set(goal.sign);
          from.set(pos);
          fromSign.set(sign);
          morph = { start: now, dur: 640 * tempo, dir: 1, from: next.l };
          boost = 1.8;
          wake();
        } else {
          pos.set(goal.pos);
          sign.set(goal.sign);
          if (still) resize();
          else {
            paint(now);
            wake();
          }
        }
        return;
      }
      stir(now);
      const reshape = next.l !== was.l || next.superposed !== was.superposed;
      if (reshape) {
        startMorph(next, now, 620);
        const up = next.l > was.l;
        ring = up ? { start: now + 60, dur: 520 * tempo } : null;
        photon = !up && change.photon ? { ...change.photon, start: now, dur: 560 * tempo } : null;
        boost += up ? 2.4 : -1.8;
      } else if (next.observed && !was.observed) {
        // Pinning the level in effect: the cloud draws in and settles, observed.
        settle = { start: now, dur: 420 * tempo };
        ring = { start: now, dur: 480 * tempo };
      }
      target = next;
      wake();
    },
    /** Climbs through `path` one orbital at a time: the slow look, on request. */
    replay(path: CloudTarget[]) {
      if (still || !path.length) return;
      const now = performance.now();
      queue = path.slice(1);
      startMorph(path[0]!, now, 420);
      target = path[0]!;
      queueAt = now + 460 * tempo;
      stir(now);
      wake();
    },
    ink(next: CloudInk) {
      ink = next;
      paint(performance.now());
      wake();
    },
    tempo(next: number) {
      tempo = next;
    },
    running(on: boolean) {
      if (busyRunning === (on && !still)) return;
      busyRunning = on && !still;
      stir(performance.now());
      wake();
    },
    pointer(x: number | null, y = 0) {
      pointer.on = x !== null && !still;
      if (x !== null) {
        pointer.x = x;
        pointer.y = y;
        nudged = performance.now();
      }
      wake();
    },
    /** Turn the cloud by hand to look at it from another side. */
    drag(dx: number, dy: number) {
      held = true;
      ({ spin, tiltBy } = applyOrbitalDrag({ spin, tiltBy }, dx, dy));
      if (still) paint(performance.now());
      else wake();
    },
    release(fling = 0) {
      held = false;
      boost += clamp(fling * 0.09, -4, 4);
      stir(performance.now());
      wake();
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
    },
  };
}
export type OrbitalCloud = ReturnType<typeof createOrbitalCloud>;
