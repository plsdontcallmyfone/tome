/**
 * The hero face reacts like tome's face in the extension (packages/ui-chat/src/face-engine.ts in the tome
 * repo, the owner's TOME Face v1): it follows the cursor, reacts to the part you click (eyes, nose, smile),
 * builds emotions from how often you click (curious > giggly > fed up > angry), winks on a double click and
 * blinks now and then. Every click on the face moves it to a new colour from PALETTE and it keeps that colour
 * (an angry or sad face flashes its own colour, then returns to the kept one); the hero's background follows.
 *
 * The springs, moods, timings, expression targets and mood colours are the engine's, ported from its three.js
 * tubes to the hero's four SVG strokes (same face units, y down). It only rewrites path data, colour and two
 * transforms, so the intro and the scroll swell in Hero.tsx keep working on the same elements.
 */

class Spring {
  v: number; t: number; vel = 0;
  constructor(v = 0, public k = 120, public d = 14) { this.v = v; this.t = v; }
  step(dt: number) { this.vel += (this.k * (this.t - this.v) - this.d * this.vel) * dt; this.v += this.vel * dt; }
  kick(x: number) { this.vel += x; }
}
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

type Mood =
  | "watch" | "rest" | "happy" | "curious" | "giggle" | "uneasy" | "angry" | "ouchL" | "ouchR" | "boop" | "love" | "sad";
type Part = "eyeL" | "eyeR" | "nose" | "smile" | null;

/** Strong feelings flash their own colour over the kept one. */
const TINT: Partial<Record<Mood, string>> = { angry: "#FF3B30", sad: "#0A84FF" };
/** The colours a click moves the face through; the face keeps the last one. Pink is the logo's own. */
const PALETTE = ["#ff99ff", "#7cc4ff", "#5fe3b0", "#b8e34a", "#ffd84d", "#ffa24c", "#ff7a6b", "#a98bff", "#4fd6d6", "#ff6f9c"];
const BUSY = new Set<Mood>(["giggle", "ouchL", "ouchR", "boop", "love", "curious", "uneasy", "angry", "sad"]);
const HAPPY = new Set<Mood>(["happy", "giggle", "love", "curious"]);
const DEPTH: Partial<Record<Mood, number>> = { ouchL: 30, ouchR: 30, boop: 45, love: 185, curious: 160, uneasy: 22, angry: -80, sad: -55 };
const WIDE: Partial<Record<Mood, number>> = { ouchL: 0.85, ouchR: 0.85, boop: 0.5, love: 1.12, curious: 1.04, uneasy: 0.86, angry: 0.76, sad: 0.74 };

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const WHITE = [255, 255, 255];
const mix = (a: number[], b: number[], k: number) => a.map((x, i) => x + (b[i] - x) * k);
const rgb = (c: number[]) => `rgb(${c.map((x) => Math.round(x)).join(" ")})`;

// Face geometry in logo units (the logo's 1000-unit space, y down), as in the engine.
const EYE = { L: [358, 390], R: [642, 390] } as const;
const EL = 46;
function eyePath([cx, cy]: readonly number[], h: number, open: number, sq: number, tilt: number, bend: number) {
  const Lh = EL * (1 - 0.5 * h) * (1 - 0.38 * sq), L = Math.max(0.1, Lh * open), up = EL - L;
  const c = Math.cos(tilt), s = Math.sin(tilt);
  const p = (x: number, y: number) => `${(cx + x * c - y * s).toFixed(2)} ${(cy - (x * s + y * c + up)).toFixed(2)}`;
  return `M${p(0, L)}Q${p(bend, 0)} ${p(0, -L)}`;
}
function smilePath(depth: number, wide: number, cro: number) {
  const dn = Math.max(0, -depth) * 0.75, f = (n: number) => n.toFixed(2);
  return `M${f(501.5 - 156.5 * wide)} ${f(651 + dn - cro * 34)}Q${f(501.5 + cro * 16)} ${f(651 + dn + depth)} ${f(501.5 + 156.5 * wide)} ${f(651 + dn + cro * 16)}`;
}
const NOSE_MID = [515, 459.5];

export type FaceMoods = { destroy(): void };

/** The last colour a visitor clicked the face to, kept between visits (an index into PALETTE). */
const STORE = "tome-face-colour";
function storedShade(): number {
  try { const n = Number(localStorage.getItem(STORE)); return Number.isInteger(n) && n >= 0 && n < PALETTE.length ? n : 0; } catch { return 0; }
}
function paint(host: HTMLElement, c: number[]) {
  host.style.setProperty("--face-ink", rgb(c));
  host.style.setProperty("--face-bg", rgb(mix(c, WHITE, 0.55)));
}
/** Paints the kept colour straight away, so a returning visitor never sees pink first. */
export function applyStoredColour(host: HTMLElement) { const n = storedShade(); if (n) paint(host, hex(PALETTE[n])); }

/**
 * `section` hears the clicks (links and buttons inside it keep theirs), `svg` holds the face strokes
 * (`.tome-face__strokes` with eye, eye, nose, smile paths), `tintHost` gets `--face-ink` and `--face-bg`.
 */
export function startFaceMoods(section: HTMLElement, svg: SVGSVGElement, tintHost: HTMLElement): FaceMoods {
  const group = svg.querySelector<SVGGElement>(".tome-face__strokes")!;
  const [eyeL, eyeR, nose, smile] = Array.from(group.querySelectorAll<SVGPathElement>("path"));
  const parts: [Exclude<Part, null>, SVGPathElement][] = [["eyeL", eyeL], ["eyeR", eyeR], ["nose", nose], ["smile", smile]];

  const S = {
    gx: new Spring(0, 260, 22), gy: new Spring(0, 260, 22), roll: new Spring(0, 50, 7),
    sqY: new Spring(1, 180, 9), lift: new Spring(0, 120, 11),
    happy: new Spring(0, 90, 13), openL: new Spring(1, 300, 24), openR: new Spring(1, 300, 24),
    depth: new Spring(139, 140, 11), wide: new Spring(1, 140, 12),
    sqL: new Spring(0, 220, 16), sqR: new Spring(0, 220, 16), tiltL: new Spring(0, 160, 10), tiltR: new Spring(0, 160, 10),
    cro: new Spring(0, 140, 12), push: new Spring(0, 150, 12), nsq: new Spring(1, 120, 7), nwig: new Spring(0, 200, 8),
  };
  const springs = Object.values(S);
  const t0 = performance.now(), now = () => (performance.now() - t0) / 1000;
  let mood: Mood = "rest", moodT = 0;
  const setMood = (m: Mood) => { if (mood !== m) { mood = m; moodT = now(); } };
  let streak = 0, lastClick = -9, lastMove = -99, inside = false, hover: Part = null;
  let nextBlink = 1.2, blinkT = -1, dbl = false, winkT = -9, talkUntil = 0, syl = 0, nextSyl = 0;
  const blink = (d = Math.random() < 0.2) => { blinkT = now(); dbl = d; };
  const ptr = { x: 0, y: 0 };
  let shade = storedShade(), home: number[] = hex(PALETTE[shade]), colour: number[] = home.slice();
  /** Next colour: any palette entry but the current one, so every click visibly changes it. */
  const nextShade = () => { let n = shade; while (n === shade) n = Math.floor(Math.random() * PALETTE.length); shade = n; home = hex(PALETTE[n]); try { localStorage.setItem(STORE, String(n)); } catch {} };

  /** The face has swollen into the pink cover: it stops reacting until it is a face again. */
  const swollen = () => Number(group.getAttribute("stroke-width") ?? 63.5) > 90;

  function pick(x: number, y: number): Part {
    let best: Part = null, bd = Infinity;
    for (const [name, path] of parts) {
      const m = path.getScreenCTM(); if (!m) continue;
      const len = path.getTotalLength();
      for (let i = 0; i <= 14; i++) {
        const p = path.getPointAtLength((len * i) / 14);
        const d = Math.hypot(m.a * p.x + m.c * p.y + m.e - x, m.b * p.x + m.d * p.y + m.f - y);
        if (d < bd) { bd = d; best = name; }
      }
    }
    const m = group.getScreenCTM();
    const radius = m ? 31.75 * Math.hypot(m.a, m.b) : 0;     // stroke radius on screen + finger slack
    return bd <= radius * 1.15 + 16 ? best : null;
  }

  function poke(part: Part) {
    const t = now(), eye = part === "eyeL" || part === "eyeR";
    streak = (t - lastClick < 1.4 ? streak : 0) + (eye ? 2 : 1); lastClick = t;
    if (streak >= 6 || mood === "angry") { setMood("angry"); S.lift.kick(-5); S.push.kick(-4); S.sqY.v = 1.1; S.sqY.kick(1); return; }
    if (streak >= 4) { setMood("uneasy"); S.push.kick(-3); S.lift.kick(-2); return; }
    if (eye) {
      const left = part === "eyeL";
      setMood(left ? "ouchL" : "ouchR");
      S.push.kick(-6); S.roll.kick(left ? -0.6 : 0.6);
      (left ? S.sqL : S.sqR).kick(9); (left ? S.tiltL : S.tiltR).kick(left ? 6 : -6); S.cro.kick(left ? 5 : -5);
    } else if (part === "nose") {
      setMood("boop"); S.nsq.v = 0.5; S.nsq.kick(-2); S.push.kick(-9); S.sqL.kick(5); S.sqR.kick(5);
    } else if (part === "smile" || streak >= 2) {
      setMood("giggle"); talkUntil = t + 1.4; S.sqY.v = 0.82; S.sqY.kick(-1); S.lift.kick(10); S.roll.kick(rand(-3, 3));
    } else { setMood("curious"); S.lift.kick(6); S.sqY.v = 0.9; S.sqY.kick(-0.6); }
  }

  const ignore = (e: Event) => !!(e.target as Element).closest("a, button, input, textarea");
  const onMove = (e: PointerEvent) => {
    const B = svg.getBoundingClientRect(), reach = Math.max(B.width / 2, 420);
    ptr.x = clamp((e.clientX - B.left - B.width / 2) / reach, -1.3, 1.3);
    ptr.y = clamp(-(e.clientY - B.top - B.height / 2) / reach, -1.3, 1.3);
    lastMove = now(); inside = true;
    if (!swollen()) {
      hover = ignore(e) ? null : pick(e.clientX, e.clientY);
      section.style.cursor = hover ? "pointer" : "";
    }
    wakeUp();
  };
  const onLeave = () => { inside = false; hover = null; section.style.cursor = ""; };
  const onClick = (e: MouseEvent) => {
    if (ignore(e) || swollen() || window.getSelection()?.toString()) return;
    const part = pick(e.clientX, e.clientY);
    if (part) nextShade();
    poke(part); wakeUp();
  };
  const onDbl = (e: MouseEvent) => {
    if (ignore(e) || swollen() || pick(e.clientX, e.clientY)) return;
    winkT = now(); S.roll.kick(2.5); wakeUp();
  };
  section.addEventListener("pointermove", onMove);
  section.addEventListener("pointerleave", onLeave);
  section.addEventListener("click", onClick);
  section.addEventListener("dblclick", onDbl);

  let lastT = 0, quietAt = 0, raf = 0, seen = true;
  function frame() {
    raf = 0;
    const t = now(), real = Math.min(t - lastT, 0.25); lastT = t;
    const inMood = t - moodT;

    if (mood === "giggle" && inMood > 1.6) setMood("happy");
    if ((mood === "ouchL" || mood === "ouchR") && inMood > 1.4) setMood("watch");
    if (mood === "boop" && inMood > 1.1) setMood("happy");
    if (mood === "curious" && inMood > 0.9) setMood("happy");
    if (mood === "uneasy" && t - lastClick > 1.3) setMood("watch");
    if (mood === "angry" && t - lastClick > 2.4) { setMood("watch"); streak = 0; }
    if (mood === "happy" && inMood > 2.2) setMood("watch");
    const busy = BUSY.has(mood);
    if (!busy && mood !== "happy") setMood(!inside || t - lastMove > 1.2 ? "rest" : "watch");

    let lx = ptr.x, ly = ptr.y;
    if (mood === "rest") { lx = 0; ly = 0; }
    if (mood === "ouchL") { lx = 0.4; ly = -0.2; }
    if (mood === "ouchR") { lx = -0.4; ly = -0.2; }
    if (mood === "boop") { lx = 0; ly = -0.6; }
    if (mood === "angry") { lx = 0; ly = 0.05; }
    S.gx.t = lx; S.gy.t = ly;
    S.roll.t = mood === "happy" ? Math.sin(t * 2) * 0.05 : 0;

    const happy = HAPPY.has(mood) ? 1 : 0, calm = !busy || mood === "happy";
    S.happy.t = happy;
    S.depth.t = DEPTH[mood] ?? (hover === "smile" && calm ? 190 : happy ? 168 : 139);
    S.wide.t = WIDE[mood] ?? (hover === "smile" && calm ? 1.15 : happy ? 1.08 : 1);
    S.cro.t = mood === "ouchL" ? 1 : mood === "ouchR" ? -1 : 0;
    S.sqL.t = mood === "ouchL" ? 1 : mood === "angry" ? 0.5 : mood === "uneasy" ? 0.3 : mood === "boop" ? 0.75 : hover === "eyeL" && !busy ? 0.35 : 0;
    S.sqR.t = mood === "ouchR" ? 1 : mood === "angry" ? 0.5 : mood === "uneasy" ? 0.3 : mood === "boop" ? 0.75 : hover === "eyeR" && !busy ? 0.35 : 0;
    S.tiltL.t = mood === "angry" ? 0.45 : mood === "uneasy" ? 0.14 : mood === "ouchL" ? 0.5 : 0;
    S.tiltR.t = mood === "angry" ? -0.45 : mood === "uneasy" ? -0.14 : mood === "ouchR" ? -0.5 : 0;
    S.push.t = 0; S.nsq.t = 1; S.sqY.t = 1;
    S.nwig.t = hover === "nose" && !busy ? Math.sin(t * 16) * 0.06 : 0;
    S.lift.t = mood === "angry" ? -0.2 + Math.max(0, Math.sin(t * 7)) * 0.35 : 0;
    let open = mood === "angry" ? 0.92 : 1;
    if (t > nextBlink) { if (mood === "watch") blink(); nextBlink = t + rand(2, 6); }
    if (blinkT >= 0) { const b = t - blinkT; if (b < 0.16 || (dbl && b > 0.24 && b < 0.4)) open = 0.05; if (b > 0.5) blinkT = -1; }
    S.openL.t = mood === "ouchR" ? 1.3 : open;
    S.openR.t = t - winkT < 0.35 ? 0.05 : mood === "ouchL" ? 1.3 : open;
    if (t < talkUntil && t > nextSyl) { syl = rand(0.15, 1); nextSyl = t + rand(0.06, 0.14); }
    const talk = t < talkUntil ? syl * 70 : 0;

    for (let n = Math.max(1, Math.ceil(real * 120)), i = 0; i < n; i++) for (const s of springs) s.step(real / n || 1 / 60);

    // colour: a flash tints in fast; otherwise ease to the kept colour
    const tint = TINT[mood];
    const want = tint ? mix(hex(tint), WHITE, 0.28) : home;
    colour = mix(colour, want, 1 - Math.exp(-real * (tint ? 12 : 6)));
    paint(tintHost, colour);

    // shape (skipped while swollen: the scroll cover owns the strokes then)
    if (!swollen()) {
      const tremble = (mood === "angry" ? 7.5 : mood === "uneasy" ? 3 : 0) * Math.sin(t * 46);
      const shrink = 1 + S.push.v * 0.035, sx = shrink / Math.sqrt(S.sqY.v), sy = shrink * S.sqY.v;
      const hx = S.gx.v * 22 + tremble, hy = -S.gy.v * 16 - S.lift.v * 12;
      group.setAttribute("transform",
        `translate(${(501.5 + hx).toFixed(2)} ${(532 + hy).toFixed(2)}) rotate(${(S.roll.v * 57.3 * 0.25).toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(-501.5 -532)`);
      const h = clamp(S.happy.v, 0, 1), sqL = clamp(S.sqL.v, 0, 1.2), sqR = clamp(S.sqR.v, 0, 1.2), shake = Math.sin(t * 57) * 0.07;
      eyeL.setAttribute("d", eyePath(EYE.L, h, Math.max(0.02, S.openL.v), sqL, S.tiltL.v + shake * sqL * Number(mood === "ouchL"), -13 * sqL));
      eyeR.setAttribute("d", eyePath(EYE.R, t - winkT < 0.35 ? 0 : h, Math.max(0.02, S.openR.v), sqR, S.tiltR.v + shake * sqR * Number(mood === "ouchR"), 13 * sqR));
      smile.setAttribute("d", smilePath(S.depth.v + talk, S.wide.v, S.cro.v));
      nose.setAttribute("transform",
        `translate(${(NOSE_MID[0] + S.gx.v * 10).toFixed(2)} ${NOSE_MID[1]}) rotate(${(S.nwig.v * 57.3).toFixed(2)}) scale(1 ${S.nsq.v.toFixed(4)}) translate(${-NOSE_MID[0]} ${-NOSE_MID[1]})`);
    }

    // at rest on the exact logo, in its kept colour, every spring home: stop drawing until something changes
    const atRest = mood === "rest" && !tint && springs.every((s) => Math.abs(s.vel) < 0.002 && Math.abs(s.t - s.v) < 0.002)
      && colour.every((c, i) => Math.abs(c - home[i]) < 0.5);
    if (!atRest) quietAt = t;
    if (seen && (!atRest || t - quietAt < 2)) raf = requestAnimationFrame(frame);
  }
  function wakeUp() { if (!raf && seen) { lastT = now(); raf = requestAnimationFrame(frame); } }
  const io = new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (seen) wakeUp(); });
  io.observe(section);
  wakeUp();

  return {
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      io.disconnect();
      section.removeEventListener("pointermove", onMove);
      section.removeEventListener("pointerleave", onLeave);
      section.removeEventListener("click", onClick);
      section.removeEventListener("dblclick", onDbl);
      group.removeAttribute("transform"); nose.removeAttribute("transform");
      tintHost.style.removeProperty("--face-ink"); tintHost.style.removeProperty("--face-bg");
    },
  };
}
