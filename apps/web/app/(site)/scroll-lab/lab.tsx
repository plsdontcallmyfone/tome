"use client";
// Five scroll styles for the landing page's nine widgets. Every style is driven by the scroll position only
// (scrubbed: scrolling back plays it backwards), and every widget is the landing page's own component (WIDGETS).
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { WIDGETS } from "@lander/components/widgets/widgets";

type Widget = { title: string; description: string; icon: any; render: (reserve: (h: number) => void) => ReactNode };
const ALL = WIDGETS as Widget[];
const noop = () => {};

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (t: number) => { const x = clamp(t); return x * x * (3 - 2 * x); };
/** Holds on each step for most of the scroll and moves between steps in the middle of each segment. */
const held = (t: number, hold = 0.55) => { const k = Math.floor(t); const f = t - k; return k + smooth((f - hold / 2) / (1 - hold)); };

/** 0 at the top of a tall section, 1 when its end reaches the bottom of the screen. */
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

/** True while the section is within a screen of the viewport, so only nearby widgets are mounted. */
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

function useViewport() {
  const [v, setV] = useState({ w: 1440, h: 900 });
  useEffect(() => {
    const f = () => setV({ w: window.innerWidth, h: window.innerHeight });
    f();
    window.addEventListener("resize", f);
    return () => window.removeEventListener("resize", f);
  }, []);
  return v;
}

/** One widget as the landing page draws it: a soft panel, the icon and title, one line, then the widget. */
function Tile({ w, className = "", style, bare = false, solid = false }: { w: Widget; className?: string; style?: React.CSSProperties; bare?: boolean; solid?: boolean }) {
  const Icon = w.icon;
  return (
    <article data-widget-surface="" style={style} className={`relative flex flex-col rounded-[2px] ${solid ? "bg-[#f4f4f5]" : "bg-text-primary/[0.04]"} p-4 [&_[role=alert]]:hidden ${className}`}>
      {!bare && (
        <div className="flex min-h-16 shrink-0 flex-col gap-1">
          <span className="flex h-6 items-center gap-2.5 text-[15px] leading-none font-medium text-text-primary">
            <Icon weight="Filled" className="size-4.5 shrink-0 text-grayscale-500" />
            {w.title}
          </span>
          <span className="block text-[14px] leading-5 text-text-tertiary">{w.description}</span>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col justify-center py-4">
        <div className="mx-auto w-full max-w-[450px]">{w.render(noop)}</div>
      </div>
    </article>
  );
}

/** A tall section whose inner stage stays on screen while you scroll through it. */
function Stage({ id, steps, children }: { id: string; steps: number; children: (p: number) => ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const p = useProgress(ref);
  const near = useNear(ref);
  return (
    <section id={id} ref={ref} className="relative" style={{ height: `${100 + steps * 70}svh` }}>
      <div className="sticky top-0 flex h-svh flex-col overflow-hidden pt-20">{near ? children(p) : null}</div>
    </section>
  );
}

function Intro({ n, title, body }: { n: number; title: string; body: string }) {
  return (
    <div className="mx-auto max-w-[1280px] px-6 pt-32 pb-10 md:px-10">
      <p className="text-[15px] text-text-tertiary">Style {n} of 5</p>
      <h2 className="mt-2 text-[40px] leading-[1.1] font-normal tracking-[-0.02em] text-text-primary">{title}</h2>
      <p className="mt-3 max-w-[44rem] text-[16px] leading-[1.55] text-text-tertiary">{body}</p>
    </div>
  );
}

// ---- 1. Sticky list: the names stay put on the left, the widget on the right follows the scroll

function StickyList() {
  const n = ALL.length;
  return (
    <Stage id="style-1" steps={n}>
      {(p) => {
        const t = held(p * (n - 1));
        const active = Math.round(t);
        return (
          <div className="mx-auto grid h-full w-full max-w-[1280px] grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-10 px-6 pb-10 md:px-10">
            <div className="flex flex-col justify-center">
              <div className="relative flex flex-col gap-1 pl-5">
                <span className="absolute inset-y-0 left-0 w-px bg-text-primary/10" />
                <span className="absolute top-0 left-0 w-px bg-text-primary" style={{ height: `${((t + 1) / n) * 100}%` }} />
                {ALL.map((w, i) => (
                  <div key={w.title} className="py-1.5">
                    <div className={`text-[26px] leading-[1.15] tracking-[-0.02em] transition-colors duration-300 ${i === active ? "text-text-primary" : "text-text-primary/25"}`}>{w.title}</div>
                    <div className={`grid transition-[grid-template-rows] duration-300 ${i === active ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                      <p className="overflow-hidden text-[15px] leading-5 text-text-tertiary">{w.description}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="relative h-full overflow-hidden">
              <div className="absolute inset-x-0 top-0" style={{ transform: `translateY(${-t * 100}%)`, height: "100%" }}>
                {ALL.map((w, i) => (
                  <div key={w.title} className="absolute inset-x-0 flex h-full items-center" style={{ top: `${i * 100}%` }}>
                    <Tile w={w} bare className="h-[min(640px,92%)] w-full justify-center" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      }}
    </Stage>
  );
}

// ---- 2. Chat-driven: each step types a question and the matching widget arrives as the answer

const ASK: Record<string, string> = {
  "Prediction markets": "Who's making money on sports markets right now?",
  Stocks: "How is NVDA doing today?",
  Options: "Any unusual TSLA options flow?",
  Perpetuals: "What are funding rates looking like?",
  Sentiment: "Is the market fearful or greedy?",
  "Social activity": "What are people posting about this?",
  "Fund flows": "Is money going into the ETFs?",
  Portfolio: "How's my portfolio doing?",
  News: "What's the latest market news?",
};

function ChatDriven() {
  const n = ALL.length;
  return (
    <Stage id="style-2" steps={n}>
      {(p) => {
        const t = clamp(p * n, 0, n - 0.0001);
        const k = Math.floor(t);
        const f = t - k;
        const typing = f < 0.42;
        const q = ASK[ALL[k]!.title] ?? ALL[k]!.title;
        const typed = q.slice(0, Math.round(smooth(f / 0.36) * q.length));
        const shown = typing ? k - 1 : k; // the answer on screen
        const arrive = typing ? 1 : smooth((f - 0.42) / 0.2); // the new answer settles in
        return (
          <div className="mx-auto flex h-full w-full max-w-[620px] flex-col px-6 pb-24">
            <div className="relative min-h-0 flex-1">
              {shown >= 0 && (
                <div key={shown} className="absolute inset-0 flex flex-col justify-end gap-3" style={{ opacity: arrive, transform: `translateY(${(1 - arrive) * 24}px)` }}>
                  <div className="self-end rounded-[18px] bg-text-primary/[0.06] px-4 py-2.5 text-[15px] text-text-primary">{ASK[ALL[shown]!.title]}</div>
                  <div className="flex items-start gap-3">
                    <span className="mt-1 size-7 shrink-0 rounded-full bg-text-primary/[0.08]" aria-hidden />
                    <Tile w={ALL[shown]!} bare className="min-w-0 flex-1 bg-transparent p-0" />
                  </div>
                </div>
              )}
            </div>
            <div className="mt-5 flex h-14 shrink-0 items-center rounded-[16px] bg-text-primary/[0.05] px-4 text-[15px]">
              {typing && typed ? <span className="text-text-primary">{typed}<span className="ml-0.5 inline-block h-4 w-px translate-y-0.5 bg-text-primary" /></span> : <span className="text-text-tertiary">Ask tome</span>}
            </div>
            <p className="mt-3 text-center text-[13px] text-text-tertiary">{ALL[k]!.title}, {k + 1} of {n}</p>
          </div>
        );
      }}
    </Stage>
  );
}

// ---- 3. Horizontal track: the nine widgets slide sideways as you scroll down

function Horizontal() {
  const n = ALL.length;
  const v = useViewport();
  const card = Math.min(460, v.w * 0.8), gap = 24, pad = Math.max(24, (v.w - card) / 2);
  const track = n * card + (n - 1) * gap;
  return (
    <Stage id="style-3" steps={n}>
      {(p) => {
        const x = -p * (track - card);
        const centre = p * (n - 1);
        return (
          <div className="flex h-full items-center">
            <div className="flex items-center" style={{ gap, paddingLeft: pad, transform: `translateX(${x}px)` }}>
              {ALL.map((w, i) => {
                const d = Math.abs(i - centre);
                const s = 1 - Math.min(d, 1) * 0.08;
                return <Tile key={w.title} w={w} className="h-[min(680px,78svh)] shrink-0" style={{ width: card, transform: `scale(${s})`, opacity: 1 - Math.min(d, 2) * 0.22 }} />;
              })}
            </div>
          </div>
        );
      }}
    </Stage>
  );
}

// ---- 4. Zoom out: one widget fills the screen, scrolling pulls back to all nine

function ZoomOut() {
  // Stocks in the middle of the grid, the rest around it
  const stocks = ALL.findIndex((w) => w.title === "Stocks");
  const order = [...ALL];
  const [mid] = order.splice(stocks, 1);
  order.splice(4, 0, mid!);
  const v = useViewport();
  const tw = 440, th = 620, gap = 16;
  const gw = tw * 3 + gap * 2, gh = th * 3 + gap * 2;
  const fit = Math.min((v.w - 80) / gw, (v.h - 200) / gh);
  const start = Math.min((v.h - 140) / th, (v.w - 80) / tw);
  return (
    <Stage id="style-4" steps={4}>
      {(p) => {
        const e = smooth(p / 0.8);
        const s = start + (fit - start) * e;
        return (
          <div className="relative flex h-full items-center justify-center">
            <div className="grid shrink-0 grid-cols-3" style={{ gap, width: gw, transform: `scale(${s})`, transformOrigin: "50% 50%" }}>
              {order.map((w, i) => (
                <Tile key={w.title} w={w} style={{ height: th, opacity: i === 4 ? 1 : 0.15 + 0.85 * e }} />
              ))}
            </div>
          </div>
        );
      }}
    </Stage>
  );
}

// ---- 5. Stacking cards: each widget slides up and stacks on the one before

function Stacking() {
  const ref = useRef<HTMLElement>(null);
  const p = useProgress(ref);
  const near = useNear(ref);
  const n = ALL.length;
  const t = p * (n - 1);
  return (
    <section id="style-5" ref={ref} className="relative mx-auto max-w-[760px] px-6 pb-[30svh]">
      {ALL.map((w, i) => {
        const under = clamp(t - i, 0, 3); // how many cards now sit on top of this one
        return (
          <div key={w.title} className="sticky h-[100svh] pt-6" style={{ top: 88 + i * 14 }}>
            {near && <Tile w={w} solid className="h-[min(680px,78svh)] shadow-[0_-1px_0_rgba(0,0,0,0.06),0_-12px_32px_-18px_rgba(0,0,0,0.18)]" style={{ transform: `scale(${1 - under * 0.035})`, transformOrigin: "50% 0%" }} />}
          </div>
        );
      })}
    </section>
  );
}

const STYLES = [
  { id: "style-1", name: "Sticky list" },
  { id: "style-2", name: "Chat-driven" },
  { id: "style-3", name: "Horizontal track" },
  { id: "style-4", name: "Zoom out" },
  { id: "style-5", name: "Stacking cards" },
];

export function ScrollLab() {
  return (
    <main className="bg-white font-sans text-text-primary">
      <nav className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 gap-1 rounded-full bg-white/90 p-1.5 shadow-[0_1px_3px_rgba(0,0,0,0.1),0_0_0_1px_rgba(0,0,0,0.05)] backdrop-blur">
        {STYLES.map((s, i) => (
          <a key={s.id} href={`#${s.id}-intro`} className="rounded-full px-3.5 py-2 text-[14px] whitespace-nowrap text-text-primary hover:bg-text-primary/[0.06]">{i + 1}. {s.name}</a>
        ))}
      </nav>
      <div className="mx-auto max-w-[1280px] px-6 pt-36 md:px-10">
        <h1 className="text-[48px] leading-[1.05] tracking-[-0.03em]">Scroll styles for the widgets</h1>
        <p className="mt-4 max-w-[44rem] text-[17px] leading-[1.55] text-text-tertiary">
          Five ways to show the same nine widgets as you scroll. Everything moves with the scroll position, so scrolling back plays it backwards. Use the bar at the bottom to jump between styles.
        </p>
      </div>
      <div id="style-1-intro"><Intro n={1} title="Sticky list" body="The names stay on the left while the widget on the right changes with the scroll. A line tracks how far along you are." /></div>
      <StickyList />
      <div id="style-2-intro"><Intro n={2} title="Chat-driven" body="Each step types a question into the composer, then the matching widget arrives as tome's answer." /></div>
      <ChatDriven />
      <div id="style-3-intro"><Intro n={3} title="Horizontal track" body="The section holds still and the widgets slide sideways as you scroll down. The one in the middle is full size." /></div>
      <Horizontal />
      <div id="style-4-intro"><Intro n={4} title="Zoom out" body="It starts on one widget filling the screen. Scrolling pulls back until all nine are in view." /></div>
      <ZoomOut />
      <div id="style-5-intro"><Intro n={5} title="Stacking cards" body="Each widget slides up and stacks on the one before, like dealing a deck." /></div>
      <Stacking />
      <div className="h-[40svh]" />
    </main>
  );
}
