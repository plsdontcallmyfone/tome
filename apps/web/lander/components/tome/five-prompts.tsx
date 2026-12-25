"use client";
// "Follow what matters to you" as five chat prompts (owner's pick 2026-12-25, from /scroll-lab). Scrolling types a
// question, the question moves up as a bubble, then its widgets arrive; the third prompt is on dark. Everything is
// driven by the scroll position, so scrolling back plays it backwards. The widgets are the landing page's own
// components (WIDGETS) with its October 8, 2026 data snapshot, which the heading says.
//
// Fit: each prompt's widgets are laid out at their own size, measured, then scaled down (never up) to fit the space
// between the question and the composer, so nothing is cropped or runs under the composer on any screen. Narrow
// screens show one widget at a time under the same question instead of a pair.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { WIDGETS } from "@lander/components/widgets/widgets";

type Widget = { title: string; description: string; icon: any; render: (reserve: (h: number) => void) => ReactNode };
const ALL = WIDGETS as Widget[];
const W = (title: string) => ALL.find((w) => w.title === title)!;
const noop = () => {};

type Piece = { title: string; zoom: number };
type Act = { q: string; pieces: Piece[]; reply?: string; dark?: boolean; offset?: boolean };
export const ACTS: Act[] = [
  { q: "How is NVDA doing today?", pieces: [{ title: "Stocks", zoom: 1 }], reply: "NVDA is at $235.97, down 0.63% on the day. It closed at $237.47 last session." },
  { q: "Where's the big money going?", pieces: [{ title: "Options", zoom: 1 }, { title: "Fund flows", zoom: 1 }] },
  { q: "What's everyone betting on, and saying?", pieces: [{ title: "Prediction markets", zoom: 1 }, { title: "Social activity", zoom: 0.9 }], dark: true },
  { q: "How's crypto looking?", pieces: [{ title: "Perpetuals", zoom: 1 }, { title: "Sentiment", zoom: 0.8 }], offset: true },
  { q: "How's my portfolio, and what should I know?", pieces: [{ title: "Portfolio", zoom: 1 }, { title: "News", zoom: 0.9 }] },
];

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (t: number) => { const x = clamp(t); return x * x * (3 - 2 * x); };
const ease = (f: number, a: number, b: number) => smooth((f - a) / (b - a));
const arrive = (a: number, dy = 20): CSSProperties => ({ opacity: a, transform: `translateY(${(1 - a) * dy}px)` });

/** 0 at the top of the tall section, 1 when its end reaches the bottom of the screen. */
function useProgress(ref: RefObject<HTMLElement | null>) {
  const [p, setP] = useState(0);
  useEffect(() => {
    let raf = 0;
    const read = () => {
      raf = 0;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const total = r.height - window.innerHeight;
      setP(total > 0 ? clamp(-r.top / total) : 0);
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(read); };
    read();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("scroll", on); window.removeEventListener("resize", on); };
  }, [ref]);
  return p;
}

/** Widgets mount only while the section is within a screen of the viewport. */
function useNear(ref: RefObject<HTMLElement | null>) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e!.isIntersecting), { rootMargin: "100% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return near;
}

function useSize(ref: RefObject<HTMLElement | null>) {
  const [s, setS] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setS({ w: el.offsetWidth, h: el.offsetHeight }));
    ro.observe(el);
    setS({ w: el.offsetWidth, h: el.offsetHeight });
    return () => ro.disconnect();
  }, [ref]);
  return s;
}

/** Lays `children` out at their own size, then scales the whole group down to fit the box it sits in. */
function Fit({ box, children, max = 1 }: { box: { w: number; h: number }; children: ReactNode; max?: number }) {
  const inner = useRef<HTMLDivElement>(null);
  const nat = useSize(inner);
  const s = nat.w && nat.h && box.w && box.h ? Math.min(max, box.w / nat.w, box.h / nat.h) : 0;
  return (
    <div className="absolute top-1/2 left-1/2 w-max" style={{ transform: `translate(-50%, -50%) scale(${s})`, visibility: s ? "visible" : "hidden" }}>
      <div ref={inner} className="flex items-center gap-8">{children}</div>
    </div>
  );
}

function Sized({ w, zoom }: { w: Widget; zoom: number }) {
  return <div style={{ zoom, width: 450 }} className="shrink-0">{w.render(noop)}</div>;
}

function Composer({ text, dark }: { text: string; dark: boolean }) {
  return (
    <div className={`flex h-14 shrink-0 items-center rounded-[16px] px-4 text-[15px] transition-colors duration-500 ${dark ? "bg-white/[0.08]" : "bg-text-primary/[0.05]"}`}>
      {text
        ? <span className={dark ? "text-white" : "text-text-primary"}>{text}<span className={`ml-0.5 inline-block h-4 w-px translate-y-0.5 ${dark ? "bg-white" : "bg-text-primary"}`} /></span>
        : <span className={dark ? "text-white/45" : "text-text-tertiary"}>Ask tome</span>}
    </div>
  );
}

/** The pinned stage: question bubble, the fitted widgets, the composer. `p` is this section's scroll progress. */
/** Share of the section's scroll spent on the opening (title + composer travelling down) when there is a title. */
const INTRO = 0.1;
const promptsProgress = (p: number, title: boolean) => (title ? clamp((p - INTRO) / (1 - INTRO)) : p);

function StageBody({ p: raw, narrow, title }: { p: number; narrow: boolean; title: boolean }) {
  const n = ACTS.length;
  const p = promptsProgress(raw, title);
  // opening: the composer starts just under the title and travels down to its place, then the title clears
  const travel = title ? smooth(raw / (INTRO * 0.8)) : 1;
  const titleIn = title ? 1 - ease(raw, INTRO * 0.55, INTRO) : 0;
  const t = clamp(p * n, 0, n - 0.0001);
  const k = Math.floor(t), f = t - k;
  const act = ACTS[k]!;
  const dark = !!act.dark;
  const typed = act.q.slice(0, Math.round(ease(f, 0, 0.22) * act.q.length));
  const asked = f >= 0.24;
  const leave = k < n - 1 ? 1 - ease(f, 0.92, 1) : 1; // the prompt clears just before the next question
  const area = useRef<HTMLDivElement>(null);
  const box = useSize(area);
  const fitBox = { w: Math.max(0, box.w - 8), h: Math.max(0, box.h - 16) };
  const col = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const compRef = useRef<HTMLDivElement>(null);
  const colSize = useSize(col);
  const [lift, setLift] = useState(0); // how far above its resting place the composer starts
  useLayoutEffect(() => {
    const tl = titleRef.current, c = compRef.current;
    setLift(tl && c ? Math.max(0, c.offsetTop - (tl.offsetTop + tl.offsetHeight + 32)) : 0);
  }, [colSize.w, colSize.h, title]);

  // wide: every widget of the prompt at once, one after another; narrow: one widget at a time, the reply last
  const pieces = act.pieces.map((pc) => ({ key: pc.title, node: <Sized w={W(pc.title)} zoom={pc.zoom} /> }));
  const reply = act.reply ? <p className="w-[300px] text-[20px] leading-[1.45] tracking-[-0.01em] text-text-primary">{act.reply}</p> : null;
  let stage: ReactNode;
  if (!asked) stage = null;
  else if (!narrow) {
    const a = (i: number) => ease(f, 0.28 + i * 0.14, 0.44 + i * 0.14) * leave;
    stage = (
      <Fit box={fitBox}>
        {pieces.map((pc, i) => <div key={`${k}-${pc.key}`} style={{ ...arrive(a(i), 28), marginTop: act.offset && i === 1 ? 120 : 0 }}>{pc.node}</div>)}
        {reply && <div style={arrive(a(1), 16)}>{reply}</div>}
      </Fit>
    );
  } else {
    const steps = pieces.length;
    const span = (0.9 - 0.28) / steps;
    const i = clamp(Math.floor((f - 0.28) / span), 0, steps - 1);
    const local = (f - 0.28 - i * span) / span;
    const a = ease(local, 0, 0.3) * (i < steps - 1 ? 1 - ease(local, 0.85, 1) : leave);
    stage = (
      <Fit box={fitBox}>
        <div key={`${k}-${i}`} className="flex flex-col items-start gap-5" style={arrive(a, 20)}>
          {pieces[i]!.node}
          {reply && <p className="w-[450px] text-[22px] leading-[1.45] text-text-primary">{act.reply}</p>}
        </div>
      </Fit>
    );
  }

  return (
    <div className={`flex h-full w-full flex-col pt-20 transition-colors duration-500 ${dark ? "bg-[#0c0c0e]" : "bg-white"}`}>
      <div ref={col} className="relative mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col px-5 pb-6 md:px-10 md:pb-8">
        {title && (
          <div ref={titleRef} className="pointer-events-none absolute inset-x-5 top-6 text-center md:inset-x-10 md:top-10"
            style={{ opacity: titleIn, transform: `translateY(${(titleIn - 1) * 16}px)`, visibility: titleIn > 0 ? "visible" : "hidden" }}>
            <h2 className="text-[32px] leading-[1.15] font-normal tracking-[-0.02em] text-text-primary md:text-[44px]">Follow what matters to you.</h2>
            <p className="mx-auto mt-4 max-w-[40rem] text-[15px] leading-[1.55] text-text-tertiary">
              Ask tome and the answer comes back as a live widget. These use a data snapshot from October 8, 2026.
            </p>
          </div>
        )}
        <div className="flex min-h-12 shrink-0 justify-end pt-2">
          {asked && (
            <div style={arrive(ease(f, 0.24, 0.3) * leave, 10)} className={`self-end rounded-[18px] px-4 py-2.5 text-[15px] transition-colors duration-500 ${dark ? "bg-white/[0.1] text-white" : "bg-text-primary/[0.06] text-text-primary"}`}>
              {act.q}
            </div>
          )}
        </div>
        <div ref={area} className="relative min-h-0 flex-1">{stage}</div>
        <div ref={compRef} className="mx-auto mt-4 w-full max-w-[620px] shrink-0" style={{ transform: `translateY(${-lift * (1 - travel)}px)` }}>
          <Composer text={asked ? "" : typed} dark={dark} />
        </div>
        <p className={`mt-3 shrink-0 text-center text-[13px] ${dark ? "text-white/45" : "text-text-tertiary"}`} style={{ opacity: travel }}>{k + 1} of {n}</p>
      </div>
    </div>
  );
}

/** The header turns light while the pinned stage under it shows the dark prompt (html[data-header-tone], tome.css). */
function useHeaderTone(ref: RefObject<HTMLElement | null>, raw: number, title: boolean) {
  const n = ACTS.length;
  const p = promptsProgress(raw, title);
  const k = Math.floor(clamp(p * n, 0, n - 0.0001));
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const read = () => { const r = ref.current?.getBoundingClientRect(); setPinned(!!r && r.top <= 0 && r.bottom >= window.innerHeight * 0.5); };
    read();
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, [ref]);
  const dark = pinned && !!ACTS[k]?.dark;
  useEffect(() => {
    const el = document.documentElement;
    if (dark) el.dataset.headerTone = "dark"; else delete el.dataset.headerTone;
  }, [dark]);
  useEffect(() => () => { delete document.documentElement.dataset.headerTone; }, []);
}

export function FivePrompts({ id, intro = true }: { id?: string; intro?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const p = useProgress(ref);
  useHeaderTone(ref, p, intro);
  const near = useNear(ref);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 760px)");
    const f = () => setNarrow(m.matches);
    f();
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return (
    <>
      <section id={id} ref={ref} data-five-prompts="" className="relative" style={{ height: `${100 + (ACTS.length * 2 + (intro ? 1 : 0)) * 70}svh` }}>
        <div className="sticky top-0 flex h-svh flex-col overflow-hidden">{near ? <StageBody p={p} narrow={narrow} title={intro} /> : null}</div>
      </section>
    </>
  );
}
