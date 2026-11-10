"use client";
// The opening background: a field of large pixels in a few tones of one colour that spreads out from the
// middle when the screen opens, then drifts slowly. Anything inside the same parent marked
// data-pixel-clear keeps a ragged clearing of plain background around it, so a name, logo and button can
// sit on it. Canvas 2D; cells stay on a fixed grid, nothing fades.
import { useEffect, useRef } from "react";

const SEED = 12;
const LEVELS = [0.45, 0.52, 0.58, 0.65];
const OPEN_MS = 900;
const OPEN_STEPS = 12;
const FRAME_MS = 1000 / 24;

function hash(x: number, y: number, s: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise(x: number, y: number, s: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x: number, y: number, s: number) => 0.6 * noise(x, y, s) + 0.3 * noise(2 * x, 2 * y, s + 1) + 0.1 * noise(4 * x, 4 * y, s + 2);

type Rect = { l: number; t: number; r: number; b: number };

/** The field value at a point; `morph` blends between two noise fields over time, so shapes keep changing. */
function field(x: number, y: number, morph: number): number {
  const k = Math.floor(morph), t = morph - k;
  const u = t * t * (3 - 2 * t);
  const a = fbm(x, y, SEED + k * 10);
  if (u === 0) return a;
  // equal-power blend: a plain average would flatten the field into mid tones halfway through
  const w = (u * Math.PI) / 2;
  return 0.5 + (a - 0.5) * Math.cos(w) + (fbm(x, y, SEED + (k + 1) * 10) - 0.5) * Math.sin(w);
}

/** Tone of one cell: 0 full colour, 1 colour/light checker, 2 light, 3 light/background checker, 4 background. */
export function cellTone(cx: number, cy: number, o: { cell: number; width: number; shift: number; morph: number; clear: Rect[] }): number {
  const { cell, width, shift, morph, clear } = o;
  const narrow = width < 520;
  // narrow screens get smaller, rounder shapes: wide flat bands read as hard straight edges there
  const h = 2.4 / Math.max(width, narrow ? 300 : 640);
  const stretch = narrow ? 1.25 : 2.2;
  let px = (cx + 0.5) * cell + shift, py = (cy + 0.5) * cell;
  // some regions use bigger blocks, for a chunkier pixel
  const big = cell * (narrow ? 2 : 3);
  if (noise(px * h * 1.3, py * h * 1.3, SEED + 7) > (narrow ? 0.68 : 0.6)) {
    px = Math.floor(px / big) * big + big / 2;
    py = Math.floor(py / big) * big + big / 2;
  }
  const f = field(px * h, py * h * stretch, morph);
  let tone = 0;
  for (const l of LEVELS) if (f > l) tone++;
  // the clearing: plain background around the marked content, a rounded shape with a ragged edge that
  // steps down one tone per cell
  const x = (cx + 0.5) * cell, y = (cy + 0.5) * cell;
  let lift = 0;
  for (const r of clear) {
    const rx = (r.r - r.l) / 2 + cell * 1.5, ry = (r.b - r.t) / 2 + cell * 1.5;
    const ex = (x - (r.l + r.r) / 2) / (rx * 1.18), ey = (y - (r.t + r.b) / 2) / (ry * 1.3);
    const dist = (Math.hypot(ex, ey) - 1) * Math.min(rx, ry);
    const inside = x > r.l - cell && x < r.r + cell && y > r.t - cell && y < r.b + cell;
    const rag = (field(x / (cell * 3.2), y / (cell * 2.6), morph * 0.7 + 3) - 0.5) * 7;
    const n = inside ? 0 : Math.max(0, dist / cell + rag);
    lift = Math.max(lift, n === 0 ? 4 : ([4, 3, 2, 1][Math.ceil(n)] ?? 0));
  }
  return Math.max(tone, lift);
}

// Colours the field moves through; the change spreads cell by cell, never a blend.
// The logo colours plus the data colours of the main site, ordered so neighbours contrast.
const BRAND = [
  "#00AAFF", "#FA5000", "#A568F9", "#FFBE5B", "#00AE63", "#ED50A7", "#4181FF", "#EE7B00",
  "#00AA92", "#F76046", "#8D82F8", "#9CA900", "#74AAD8", "#D39900",
];
const COLOR_SECS = 8;
const COLOR_SPREAD = 0.4; // the last part of each period is the change-over

function lighten(hex: string, bg: string): string {
  const n = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = n(hex), b = n(bg);
  return "#" + a.map((v, i) => Math.round((v + b[i]!) / 2).toString(16).padStart(2, "0")).join("");
}

type Inks = { solid: string; light: string; checkA: CanvasPattern | null; checkB: CanvasPattern | null };

export function PixelField({ colors = BRAND, background = "#FFFFFF", className }: { colors?: string[]; background?: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, dpr = 1, cell = 22, clear: Rect[] = [], centre = { x: 0, y: 0 };
    let inks: Inks[] = [];
    let raf = 0, last = 0, onScreen = true;
    const t0 = performance.now();
    // each opening starts on a different colour
    const start = calm ? 0 : Math.floor(Math.random() * colors.length);

    const tile = (a: string, b: string) => {
      const sq = Math.max(1, Math.round((cell / 10) * dpr));
      const c = document.createElement("canvas");
      c.width = c.height = sq * 2;
      const g = c.getContext("2d")!;
      g.fillStyle = b; g.fillRect(0, 0, sq * 2, sq * 2);
      g.fillStyle = a; g.fillRect(0, 0, sq, sq); g.fillRect(sq, sq, sq, sq);
      return ctx.createPattern(c, "repeat");
    };
    const measure = () => {
      const box = host.getBoundingClientRect();
      w = Math.round(box.width); h = Math.round(box.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cell = w < 520 ? 16 : 22;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      inks = colors.map((solid) => {
        const light = lighten(solid, background);
        return { solid, light, checkA: tile(solid, light), checkB: tile(light, background) };
      });
      clear = [...host.querySelectorAll<HTMLElement>("[data-pixel-clear]")].map((el) => {
        const r = el.getBoundingClientRect();
        return { l: r.left - box.left, t: r.top - box.top, r: r.right - box.left, b: r.bottom - box.top };
      });
      const c = clear[0];
      centre = c ? { x: (c.l + c.r) / 2, y: (c.t + c.b) / 2 } : { x: w / 2, y: h / 2 };
    };
    const draw = (now: number) => {
      const secs = calm ? 0 : (now - t0) / 1000;
      const p = calm ? 1 : Math.min(1, Math.ceil(Math.min(1, (now - t0) / OPEN_MS) * OPEN_STEPS) / OPEN_STEPS);
      const shift = (secs * Math.max(w, 640)) / 60;
      const morph = secs / 9; // a new field every 9 s, blended, so it never repeats or settles
      const turn = start + Math.floor(secs / COLOR_SECS);
      const change = Math.max(0, ((secs / COLOR_SECS) % 1) - (1 - COLOR_SPREAD)) / COLOR_SPREAD;
      const now_ = inks[turn % inks.length]!, next = inks[(turn + 1) % inks.length]!;
      const far = Math.max(Math.hypot(centre.x, centre.y), Math.hypot(w - centre.x, centre.y), Math.hypot(centre.x, h - centre.y), Math.hypot(w - centre.x, h - centre.y)) || 1;
      const size = cell * dpr;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          if (p < 1) {
            const d = Math.hypot((cx + 0.5) * cell - centre.x, (cy + 0.5) * cell - centre.y) / far;
            if (d * 0.82 + hash(cx, cy, 99) * 0.18 >= p) continue;
          }
          const tone = cellTone(cx, cy, { cell, width: w, shift, morph, clear });
          if (tone === 4) continue;
          const ink = change > 0 && hash(cx, cy, 200 + turn) < change ? next : now_;
          ctx.fillStyle = tone === 0 ? ink.solid : tone === 2 ? ink.light : ((tone === 1 ? ink.checkA : ink.checkB) ?? ink.light);
          const x0 = Math.round(cx * size), y0 = Math.round(cy * size);
          ctx.fillRect(x0, y0, Math.round((cx + 1) * size) - x0, Math.round((cy + 1) * size) - y0);
        }
      }
    };
    const loop = (now: number) => {
      raf = 0;
      if (now - last >= FRAME_MS) { last = now; draw(now); }
      if (!calm && onScreen && !document.hidden) raf = requestAnimationFrame(loop);
    };
    const kick = () => { if (!raf && !calm && onScreen && !document.hidden) raf = requestAnimationFrame(loop); };
    const again = () => { measure(); draw(performance.now()); kick(); };

    again();
    const ro = new ResizeObserver(again);
    ro.observe(host);
    host.querySelectorAll("[data-pixel-clear]").forEach((el) => ro.observe(el));
    const io = new IntersectionObserver(([e]) => { onScreen = Boolean(e?.isIntersecting); kick(); });
    io.observe(canvas);
    document.addEventListener("visibilitychange", kick);
    void document.fonts?.ready.then(again);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect(); io.disconnect();
      document.removeEventListener("visibilitychange", kick);
    };
  }, [colors, background]);
  return <canvas ref={ref} className={className ?? "pixel-field"} aria-hidden />;
}
