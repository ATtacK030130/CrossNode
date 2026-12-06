/** Independently drawn from the public Nexus effort-slider demo; no vendor source or assets. */
export type GalaxyFrame = {
  width: number;
  x: number;
  energy: number;
  velocity: number;
  maximum: number;
  stops: number;
  recommended: number;
  focused: boolean;
  pressed: boolean;
  reduced: boolean;
  fast: boolean;
};

export const GALAXY_INSET = 20;
const TAU = Math.PI * 2;
const COLORS = ['#67d4eb', '#9693ff', '#d485ff', '#e695f4'];
export function effortColor(energy: number): string {
  return COLORS[Math.min(3, Math.max(0, Math.round(energy * 3)))]!;
}
function random(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

type Star = { r: number; a: number; scatter: number; size: number; light: number; color: number; phase: number };
type Pixel = { x: number; y: number; size: number; speed: number; color: number; phase: number; layer: number };
type Burst = { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; color: number };
const PIXELS = ['#9562f8', '#d480ff', '#ff96eb', '#73d8fb', '#ede5ff', '#ffffff'];

/** Owns only drawing; pointer, state persistence and keyboard behavior stay in the component. */
export function createGalaxyPainter(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  const rand = random(0x3a71c9);
  const stars: Star[] = Array.from({ length: 2600 }, () => ({
    r: Math.pow(rand(), 0.78), a: rand() < 0.5 ? 0 : Math.PI,
    scatter: (rand() + rand() + rand() - 1.5),
    size: 0.12 + Math.pow(rand(), 5) * 0.72,
    light: 0.18 + rand() * 0.8, color: rand(), phase: rand() * TAU,
  }));
  const pixels: Pixel[] = Array.from({ length: 830 }, () => ({
    x: rand(), y: rand(), size: 0.6 + rand() * 2.5, speed: 0.05 + rand() * 0.12,
    color: Math.floor(rand() * PIXELS.length), phase: rand() * TAU, layer: Math.floor(rand() * 3),
  }));
  const quietStars = pixels.slice(0, 55);
  const bursts: Burst[] = [];
  const rings: { x: number; age: number; color: string }[] = [];
  let lastX = 0;
  let flash = 0;
  let started = false;
  let lastMax = false;
  let lastStop = -1;
  let time = 0;
  let width = 0;
  let dpr = 0;

  const glow = (x: number, y: number, radius: number, color: string, alpha: number) => {
    if (!ctx || alpha <= 0) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, color); g.addColorStop(1, 'transparent');
    ctx.globalAlpha = alpha; ctx.fillStyle = g; ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
  };

  const drawGalaxy = (x: number, y: number, energy: number, velocity: number, focused: boolean, pressed: boolean) => {
    if (!ctx) return;
    const radius = 24 + energy * 13;
    const squeeze = Math.min(0.22, Math.abs(velocity) / 5500);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale((pressed ? 1.05 : 1) * (1 + squeeze), (pressed ? 1.05 : 1) * (1 - squeeze * 1.3));
    ctx.rotate(-0.39);
    if (focused) {
      ctx.strokeStyle = '#f2efff'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.ellipse(0, 0, radius + 6, (radius + 6) * 0.61, 0, 0, TAU); ctx.stroke();
    }
    ctx.scale(1, 0.49);
    ctx.globalCompositeOperation = 'lighter';
    const hue = energy < 0.2 ? 'rgba(67,202,244,0.55)' : energy < 0.58 ? 'rgba(103,95,255,0.65)' : 'rgba(226,72,255,0.65)';
    glow(0, 0, radius * 1.2, hue, 0.36 + energy * 0.18);
    const twist = 7.5;
    for (const p of stars) {
      const r = p.r * radius;
      const a = p.a + p.r * twist + p.scatter * (0.5 + p.r * 0.65) + time * 0.045;
      const spread = p.scatter * (1.4 + p.r * 3.3);
      const px = Math.cos(a) * r + spread;
      const py = Math.sin(a) * r + Math.sin(p.phase) * spread;
      const twinkle = 0.78 + Math.sin(time * 1.1 + p.phase) * 0.22;
      const alpha = p.light * (1 - p.r * 0.73) * twinkle * (0.6 + energy * 0.65);
      const size = p.size * (0.75 + energy * 0.4);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.r < 0.13 ? '#fff1dc' : p.color > 0.92 ? '#ffc8f5' : p.color > 0.65 ? '#b1c9ff' : '#f4f1ff';
      ctx.fillRect(px, py, size * 1.5, size * 1.3);
    }
    ctx.globalAlpha = 1;
    // A warm compact bulge, then the overexposed white centre of the tilted disk.
    glow(0, 0, 10 + energy * 4, 'rgba(255,207,238,0.8)', 0.85);
    glow(0, 0, 5 + energy * 3, '#fff5e9', 1);
    ctx.fillStyle = '#fffaf5';
    ctx.beginPath(); ctx.ellipse(0, 0, 3.5 + energy * 2.5, 2.3 + energy * 1.5, -0.2, 0, TAU); ctx.fill();
    // Bright knots and the narrow diffraction cross are rendered independently of the arms.
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4 + time * 0.045;
      const r = (0.28 + (i % 3) * 0.16) * radius;
      const px = Math.cos(a) * r, py = Math.sin(a) * r;
      glow(px, py, 2.2, i % 2 ? '#cc9dff' : '#ffc1ed', 0.22 + energy * 0.3);
    }
    ctx.globalAlpha = 0.55 + energy * 0.35;
    const spike = 13 + energy * 11;
    ctx.strokeStyle = '#e4e4ff'; ctx.lineWidth = 0.4;
    ctx.beginPath(); ctx.moveTo(-spike, 0); ctx.lineTo(spike, 0); ctx.moveTo(0, -spike * 0.8); ctx.lineTo(0, spike * 0.8); ctx.stroke();
    ctx.restore();
  };

  return {
    draw(frame: GalaxyFrame, dt: number) {
      if (!ctx) return;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2.5);
      if (width !== frame.width || dpr !== pixelRatio) {
        width = frame.width; dpr = pixelRatio;
        canvas.width = Math.round((width + 64) * dpr); canvas.height = Math.round(148 * dpr);
        canvas.style.width = width + 64 + 'px'; canvas.style.height = '148px';
      }
      if (!frame.reduced) time += dt;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width + 64, 148);
      ctx.translate(32, 46);
      const y = 28, x = frame.x, energy = frame.energy, max = frame.maximum;
      const near = Math.round(Math.max(0, Math.min(1, (x - 20) / Math.max(1, width - 40))) * (frame.stops - 1));
      if (started && near !== lastStop && !frame.reduced) rings.push({ x, age: 0, color: effortColor(energy) });
      if (max > 0.5 && !lastMax && started && !frame.reduced) {
        flash = 1;
        for (let i = 0; i < 65; i++) {
          const a = rand() * TAU, speed = 25 + rand() * 150;
          bursts.push({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed * 0.6, age: 0, life: 0.35 + rand() * 0.65, size: 0.7 + rand() * 2, color: Math.floor(rand() * 6) });
        }
      }
      started = true; lastMax = max > 0.5; lastStop = near;

      // Rail and its inner top highlight.
      ctx.fillStyle = 'rgba(255,255,255,0.045)';
      ctx.beginPath(); ctx.roundRect(0, y - 15, width, 30, 15); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.09)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.save(); ctx.clip();
      const end = Math.max(0.1, Math.min(width, x));
      const fill = ctx.createLinearGradient(0, 0, end, 0);
      fill.addColorStop(0, 'rgba(60,80,125,0.12)');
      fill.addColorStop(0.6, energy < 0.2 ? 'rgba(51,146,184,0.22)' : 'rgba(82,81,164,0.43)');
      fill.addColorStop(1, energy < 0.2 ? 'rgba(60,210,226,0.55)' : energy < 0.55 ? 'rgba(134,124,255,0.63)' : 'rgba(206,92,235,0.7)');
      ctx.globalAlpha = 1 - max * 0.88; ctx.fillStyle = fill; ctx.fillRect(0, y - 15, end, 30);
      const shine = ctx.createLinearGradient(0, y - 15, 0, y + 5);
      shine.addColorStop(0, 'rgba(255,255,255,0.13)'); shine.addColorStop(1, 'transparent');
      ctx.fillStyle = shine; ctx.fillRect(0, y - 15, end, 30); ctx.globalAlpha = 1;
      if (max < 1) {
        for (const p of quietStars) {
          const px = ((p.x + time * p.speed * (frame.fast ? 0.6 : 0.1)) % 1) * width;
          if (px > x - 4) continue;
          ctx.globalAlpha = (1 - max) * (0.1 + p.y * 0.35) * (0.65 + Math.sin(time * 2 + p.phase) * 0.35);
          ctx.fillStyle = '#d9d7ff'; const size = p.size * 0.4; ctx.fillRect(px, y - 12 + p.y * 24, size, size);
        }
        const sheenX = ((time * (frame.fast ? 95 : 28)) % (width + 140)) - 70;
        const sheen = ctx.createLinearGradient(sheenX - 50, 0, sheenX + 50, 0);
        sheen.addColorStop(0, 'transparent'); sheen.addColorStop(0.5, 'rgba(234,236,255,0.1)'); sheen.addColorStop(1, 'transparent');
        ctx.globalAlpha = 1 - max; ctx.fillStyle = sheen; ctx.fillRect(0, y - 15, end, 30);
      }
      if (max > 0.001) {
        for (const p of pixels) {
          const travel = (p.x + time * p.speed * (0.55 + p.layer * 0.4)) % 1;
          const px = x - travel * Math.max(x, 1);
          const py = y - 13 + p.y * 26;
          const size = p.size * (0.6 + p.layer * 0.28);
          ctx.globalAlpha = max * (0.12 + Math.pow(1 - travel, 1.4) * 0.88) * (0.55 + Math.sin(time * 3 + p.phase) * 0.25);
          ctx.fillStyle = PIXELS[p.color]!; ctx.fillRect(px, py, size, size);
        }
      }
      ctx.restore(); ctx.globalAlpha = 1;
      // All stops remain legible over the animated fill. Recommended is a short vertical detent.
      for (let i = 0; i < frame.stops; i++) {
        const sx = 20 + (i / Math.max(1, frame.stops - 1)) * (width - 40);
        ctx.fillStyle = sx < x + 2 ? 'rgba(241,238,255,0.8)' : 'rgba(156,153,211,0.55)';
        ctx.beginPath();
        if (i === frame.recommended) ctx.roundRect(sx - 1, y - 6, 2, 12, 1);
        else ctx.arc(sx, y, 1.8, 0, TAU);
        ctx.fill();
      }
      // Dotted rays spread beyond the rail only at the maximum stop.
      if (max > 0.001) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        for (let ray = 0; ray < 17; ray++) {
          const a = ray * TAU / 17 + 0.06;
          for (let k = 0; k < 13; k++) {
            const distance = 12 + ((k * 5.2 + time * (16 + ray % 4 * 4)) % 66);
            const alpha = max * Math.pow(1 - distance / 80, 1.5) * 0.58;
            ctx.globalAlpha = alpha; ctx.fillStyle = PIXELS[ray % 6]!;
            const size = 0.9 + (1 - distance / 80) * 1.3;
            ctx.fillRect(x + Math.cos(a) * distance, y + Math.sin(a) * distance * 0.83, size, size);
          }
        }
        ctx.restore();
      }
      if (Math.abs(frame.velocity) > 650 && !frame.reduced) {
        const tail = Math.min(105, Math.abs(frame.velocity) * 0.045);
        const side = -Math.sign(frame.velocity);
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 38; i++) {
          const p = pixels[i]!;
          ctx.globalAlpha = (1 - p.x) * Math.min(0.5, Math.abs(frame.velocity) / 5000);
          ctx.fillStyle = PIXELS[p.color]!; ctx.fillRect(x + side * p.x * tail, y + (p.y - 0.5) * 13, p.size * 0.65, 0.8);
        }
        ctx.restore();
      }
      for (let i = rings.length - 1; i >= 0; i--) {
        const ring = rings[i]!; ring.age += dt;
        if (ring.age > 0.45) { rings.splice(i, 1); continue; }
        ctx.strokeStyle = ring.color; ctx.globalAlpha = (1 - ring.age / 0.45) * 0.45; ctx.lineWidth = 0.8;
        ctx.beginPath(); ctx.ellipse(ring.x, y, 7 + ring.age * 54, 5 + ring.age * 25, -0.39, 0, TAU); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      drawGalaxy(x, y, energy, frame.velocity, frame.focused, frame.pressed);
      for (let i = bursts.length - 1; i >= 0; i--) {
        const p = bursts[i]!; p.age += dt;
        if (p.age > p.life) { bursts.splice(i, 1); continue; }
        p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= Math.exp(-dt * 2); p.vy *= Math.exp(-dt * 2);
        ctx.globalAlpha = 1 - p.age / p.life; ctx.fillStyle = PIXELS[p.color]!; ctx.fillRect(p.x, p.y, p.size, p.size);
      }
      ctx.globalAlpha = 1;
      if (flash > 0.001 && !frame.reduced) { glow(x, y, 90, '#e3caff', flash * 0.55); flash *= Math.exp(-dt * 8); }
      lastX = x;
    },
    reset() { started = false; rings.length = 0; bursts.length = 0; flash = 0; lastStop = -1; lastX = 0; },
  };
}
