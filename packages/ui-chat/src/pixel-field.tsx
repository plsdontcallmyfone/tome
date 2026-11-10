"use client";
// The opening background: a field of large pixels in a few tones of one colour that spreads out from the
// middle when the screen opens, then drifts slowly. Anything inside the same parent marked
// data-pixel-clear keeps a ragged clearing of plain background around it, so a name, logo and button can
// sit on it. Canvas 2D; cells stay on a fixed grid, nothing fades.
import { useEffect, useRef } from "react";

const SEED = 12;
const LEVELS = [0.42, 0.49, 0.55, 0.61];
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

/** Tone of one cell: 0 full colour, 1 colour/light checker, 2 light, 3 light/background checker, 4 background. */
export function cellTone(cx: number, cy: number, o: { cell: number; width: number; shift: number; clear: Rect[] }): number {
  const { cell, width, shift, clear } = o;
  const h = 2.4 / Math.max(width, 640);
  let px = (cx + 0.5) * cell + shift, py = (cy + 0.5) * cell;
  // some regions use 3x3 blocks, for a chunkier pixel
  if (noise(px * h * 1.3, py * h * 1.3, SEED + 7) > 0.6) {
    const big = cell * 3;
    px = Math.floor(px / big) * big + big / 2;
    py = Math.floor(py / big) * big + big / 2;
  }
  const f = fbm(px * h, py * h * 2.2, SEED);
  let tone = 0;
  for (const l of LEVELS) if (f > l) tone++;
  // the clearing: plain background near the marked content, stepping down one tone per cell, ragged edge
  const x = (cx + 0.5) * cell, y = (cy + 0.5) * cell;
  let dist = Infinity;
  for (const r of clear) {
    const dx = Math.max(r.l - x, 0, x - r.r), dy = Math.max(r.t - y, 0, y - r.b);
    dist = Math.min(dist, Math.hypot(dx, dy));
  }
  if (dist !== Infinity) {
    const rag = (fbm(x / (cell * 4), y / (cell * 3), SEED + 21) - 0.5) * 6;
    // the content itself, and one cell around it, is always clear
    const n = dist < cell ? 0 : Math.max(0, dist / cell - 3 + rag);
    const lift = n === 0 ? 4 : ([4, 3, 2, 1][Math.ceil(n)] ?? 0);
    tone = Math.max(tone, lift);
  }
  return tone;
}

const BLUE: [string, string, string] = ["#00AAFF", "#77CCFF", "#FFFFFF"];

export function PixelField({ colors = BLUE, className }: { colors?: [string, string, string]; className?: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, dpr = 1, cell = 22, clear: Rect[] = [], centre = { x: 0, y: 0 };
    let checks: [CanvasPattern | null, CanvasPattern | null] = [null, null];
    let raf = 0, last = 0, onScreen = true;
    const t0 = performance.now();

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
      checks = [tile(colors[0], colors[1]), tile(colors[1], colors[2])];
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
      const shift = (secs * Math.max(w, 640)) / 40;
      const far = Math.max(Math.hypot(centre.x, centre.y), Math.hypot(w - centre.x, centre.y), Math.hypot(centre.x, h - centre.y), Math.hypot(w - centre.x, h - centre.y)) || 1;
      const size = cell * dpr;
      ctx.fillStyle = colors[2];
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          if (p < 1) {
            const d = Math.hypot((cx + 0.5) * cell - centre.x, (cy + 0.5) * cell - centre.y) / far;
            if (d * 0.82 + hash(cx, cy, 99) * 0.18 >= p) continue;
          }
          const tone = cellTone(cx, cy, { cell, width: w, shift, clear });
          if (tone === 4) continue;
          ctx.fillStyle = tone === 0 ? colors[0] : tone === 2 ? colors[1] : (checks[tone === 1 ? 0 : 1] ?? colors[1]);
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
  }, [colors]);
  return <canvas ref={ref} className={className ?? "pixel-field"} aria-hidden />;
}
