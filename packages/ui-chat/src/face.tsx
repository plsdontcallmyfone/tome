"use client";
// The live TOME face: the logo as a mascot that follows the cursor, reacts to being poked or petted and
// turns green while tome works on a question. At rest it is the exact logo. The engine (face-engine.ts,
// the owner's script) loads after the page; until then, and wherever it cannot run (no WebGL, reduced
// motion), the still logo shows in the same place at the same size, so nothing jumps.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { LogoMark, Wordmark } from "./logo";

type Engine = { thinking(): void; reply(length?: number): void; typing(): void; feel(mood: string): void; setInk(c: string): void; destroy(): void };
export type FaceMood = "curious" | "giggle" | "excited" | "uneasy" | "angry" | "love" | "sad" | "boop";

// Every face on the page hears the chat: thinking while a run is going, talking when the answer lands.
const live = new Set<Engine>();
let working = false;
export const tomeFace = {
  thinking() { working = true; live.forEach((f) => f.thinking()); },
  reply(length?: number) { working = false; live.forEach((f) => f.reply(length)); },
  typing() { if (!working) live.forEach((f) => f.typing()); },
  feel(mood: FaceMood) { live.forEach((f) => f.feel(mood)); },
};

// There is one live face on screen at a time: the big one in the greeting, or the one beside tome's latest
// message (both pass `hero`). When the first message is sent the big one leaves and the message's one takes
// over, and the browser animates that as one face moving up (view-transition-name: tome-face). A header or
// sidebar face (HeaderFace) only shows on screens that have neither.
let heroes = 0;
const heroSubs = new Set<() => void>();
const heroSub = (f: () => void) => { heroSubs.add(f); return () => { heroSubs.delete(f); }; };
/** True while a greeting or message face is on screen (and before the page has hydrated). */
export const useHeroFace = () => useSyncExternalStore(heroSub, () => heroes > 0, () => true);
function useAsHero(hero: boolean) {
  useLayoutEffect(() => {
    if (!hero) return;
    heroes++; heroSubs.forEach((f) => f());
    return () => { heroes--; heroSubs.forEach((f) => f()); };
  }, [hero]);
}

/**
 * `size` is the box in px; the face itself is about 4.4 / (2 * zoom) of it, the rest is room to move.
 * `gaze` scales how far the head travels toward the cursor (small marks should move less).
 */
export function TomeFace({ size = 120, zoom = 3.4, gaze = 1, className, hero = false }: { size?: number; zoom?: number; gaze?: number; className?: string; hero?: boolean }) {
  useAsHero(hero);
  const host = useRef<HTMLSpanElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let face: Engine | null = null, gone = false;
    void import(/* webpackMode: "eager" */ "./face-engine").then(({ createFace }) => {
      if (gone) return;
      try {
        face = createFace(el, { ink: getComputedStyle(el).color, zoom, gaze, reach: 220 }) as Engine;
      } catch { return; }            // no WebGL: the still logo stays
      live.add(face);
      if (working) face.thinking();
      setOn(true);
    }).catch(() => {});
    return () => { gone = true; if (face) { live.delete(face); face.destroy(); } setOn(false); };
  }, [zoom, gaze]);
  return (
    <span ref={host} className={`tome-face${on ? " on" : ""}${className ? ` ${className}` : ""}`} style={{ width: size, height: size }} role="img" aria-label="Tome">
      <LogoMark size={size} frame={200 * zoom} />
    </span>
  );
}

/** The small live face for a header: only there while the greeting's big face is not. */
export function HeaderFace({ size = 40 }: { size?: number }) {
  const hero = useHeroFace();
  return hero ? null : <TomeFace size={size} zoom={3.3} gaze={0.55} className="logo-face" />;
}

/** Mark + wordmark, as in the sidebar and headers. `live` makes the mark the interactive face (see HeaderFace). */
export function Logo({ mark = 28, word = 16, live: alive = false }: { mark?: number; word?: number; live?: boolean }) {
  return (
    <span className="logo" role="img" aria-label="Tome">
      {alive ? <HeaderFace size={Math.round(mark * 1.5)} /> : <LogoMark size={mark} />}
      <Wordmark height={word} />
    </span>
  );
}
