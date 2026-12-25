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
      <p className="text-[15px] text-text-tertiary">Style {n} of 8</p>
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


// ---- shared bits for the chat variants

const W = (title: string) => ALL.find((w) => w.title === title)!;
const ease = (f: number, a: number, b: number) => smooth((f - a) / (b - a));
const arriveStyle = (a: number, dy = 20): React.CSSProperties => ({ opacity: a, transform: `translateY(${(1 - a) * dy}px)` });

function Composer({ text, dark = false }: { text: string; dark?: boolean }) {
  return (
    <div className={`flex h-14 shrink-0 items-center rounded-[16px] px-4 text-[15px] transition-colors duration-500 ${dark ? "bg-white/[0.08]" : "bg-text-primary/[0.05]"}`}>
      {text ? <span className={dark ? "text-white" : "text-text-primary"}>{text}<span className={`ml-0.5 inline-block h-4 w-px translate-y-0.5 ${dark ? "bg-white" : "bg-text-primary"}`} /></span> : <span className={dark ? "text-white/45" : "text-text-tertiary"}>Ask tome</span>}
    </div>
  );
}
function Bubble({ children, dark = false, style }: { children: ReactNode; dark?: boolean; style?: React.CSSProperties }) {
  return <div style={style} className={`self-end rounded-[18px] px-4 py-2.5 text-[15px] transition-colors duration-500 ${dark ? "bg-white/[0.1] text-white" : "bg-text-primary/[0.06] text-text-primary"}`}>{children}</div>;
}
/** A widget at a given size (CSS zoom keeps its own layout and text crisp). */
function Sized({ w, zoom, style }: { w: Widget; zoom: number; style?: React.CSSProperties }) {
  return <div style={{ zoom, width: 450, ...style }} className="shrink-0">{w.render(noop)}</div>;
}

// ---- 6. Three acts: three questions, three widgets each, a different layout per act, act 2 on dark

const ACTS = [
  { q: "What's moving in markets today?", widgets: ["Stocks", "Perpetuals", "Options"], layout: "row" as const },
  { q: "What's the crowd betting on, and saying?", widgets: ["Prediction markets", "Sentiment", "Social activity"], layout: "spotlight" as const },
  { q: "And how am I doing?", widgets: ["Portfolio", "Fund flows", "News"], layout: "focus" as const },
];

function ThreeActs() {
  const n = ACTS.length;
  return (
    <Stage id="style-6" steps={n * 2}>
      {(p) => {
        const t = clamp(p * n, 0, n - 0.0001);
        const k = Math.floor(t), f = t - k;
        const act = ACTS[k]!;
        const dark = k === 1;
        const q = act.q.slice(0, Math.round(ease(f, 0, 0.22) * act.q.length));
        const asked = f >= 0.24;
        const leave = k < n - 1 ? 1 - ease(f, 0.9, 1) : 1; // the act clears just before the next question
        const a = (i: number) => (asked ? ease(f, 0.28 + i * 0.12, 0.42 + i * 0.12) : 0) * leave;
        const ws = act.widgets.map(W);
        return (
          <div className={`flex h-full w-full flex-col transition-colors duration-500 ${dark ? "bg-[#0c0c0e]" : "bg-white"}`}>
            <div className="mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col px-6 pb-24 md:px-10">
              <div className="flex min-h-12 justify-end pt-2">{asked && <Bubble dark={dark} style={arriveStyle(ease(f, 0.24, 0.3) * leave, 10)}>{act.q}</Bubble>}</div>
              <div className="flex min-h-0 flex-1 items-center justify-center gap-6">
                {act.layout === "row" && ws.map((w, i) => <div key={w.title} style={arriveStyle(a(i), 28)}><Sized w={w} zoom={0.78} /></div>)}
                {act.layout === "spotlight" && (
                  <>
                    <div style={{ ...arriveStyle(a(1), 28), opacity: a(1) * 0.75 }}><Sized w={ws[1]!} zoom={0.62} /></div>
                    <div style={arriveStyle(a(0), 28)}><Sized w={ws[0]!} zoom={1} /></div>
                    <div style={{ ...arriveStyle(a(2), 28), opacity: a(2) * 0.75 }}><Sized w={ws[2]!} zoom={0.62} /></div>
                  </>
                )}
                {act.layout === "focus" && (
                  <>
                    <div style={arriveStyle(a(0), 28)}><Sized w={ws[0]!} zoom={0.72} /></div>
                    <div className="flex flex-col gap-4">
                      <div style={arriveStyle(a(1), 20)} className="max-h-[260px] overflow-hidden [mask-image:linear-gradient(to_bottom,black_80%,transparent)]"><Sized w={ws[1]!} zoom={0.5} /></div>
                      <div style={arriveStyle(a(2), 20)} className="max-h-[260px] overflow-hidden [mask-image:linear-gradient(to_bottom,black_80%,transparent)]"><Sized w={ws[2]!} zoom={0.5} /></div>
                    </div>
                  </>
                )}
              </div>
              <div className="mx-auto w-full max-w-[620px]"><Composer text={asked ? "" : q} dark={dark} /></div>
              <p className={`mt-3 text-center text-[13px] ${dark ? "text-white/45" : "text-text-tertiary"}`}>Act {k + 1} of {n}</p>
            </div>
          </div>
        );
      }}
    </Stage>
  );
}

// ---- 7. One conversation: a chat that builds from reading to doing, and ends on a strategy

function StrategyCard() {
  const row = (k: string, v: ReactNode) => (
    <div className="flex items-center justify-between border-t border-text-primary/[0.06] py-2.5 text-[14px]"><span className="text-text-tertiary">{k}</span><span className="text-text-primary">{v}</span></div>
  );
  return (
    <div className="w-[420px] rounded-[14px] border border-text-primary/[0.08] bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <div className="text-[15px] font-medium text-text-primary">NVDA dip buy</div>
      <div className="mb-2 text-[13px] text-text-tertiary">Strategy, waiting for its trigger</div>
      {row("Signal", "NVDA price")}
      {row("Trigger", "falls below $230")}
      {row("Action", "buy $500 of NVDA")}
      <div className="mt-3 flex items-center gap-2">
        <span className="rounded-full bg-text-primary/[0.06] px-3 py-1.5 text-[13px] text-text-primary">Practice</span>
        <span className="rounded-full px-3 py-1.5 text-[13px] text-text-tertiary">Live</span>
        <span className="ml-auto rounded-full bg-text-primary px-4 py-1.5 text-[13px] text-white">Start</span>
      </div>
    </div>
  );
}

type Turn = { q: string; answer: () => ReactNode };
const CONVO: Turn[] = [
  { q: "How is NVDA doing today?", answer: () => <Sized w={W("Stocks")} zoom={0.82} /> },
  { q: "Anyone trading big options on TSLA?", answer: () => <Sized w={W("Options")} zoom={0.82} /> },
  { q: "What's the mood overall?", answer: () => <p className="max-w-[420px] text-[16px] leading-6 text-text-primary">Leaning greedy: the fear and greed index reads 63.</p> },
  { q: "Buy $500 of NVDA if it falls below $230.", answer: () => <StrategyCard /> },
];

function OneConversation() {
  const n = CONVO.length;
  return (
    <Stage id="style-7" steps={n * 2 + 2}>
      {(p) => {
        const end = ease(p, 0.86, 0.98); // the closing grid
        const t = clamp((p / 0.84) * n, 0, n - 0.0001);
        const k = Math.floor(t), f = t - k;
        const typing = f < 0.32;
        const q = CONVO[k]!.q;
        const typed = q.slice(0, Math.round(ease(f, 0, 0.28) * q.length));
        // every turn up to k, the current one arriving in two parts: the question, then the answer
        const turns = CONVO.slice(0, k + 1).map((c, i) => ({ c, qa: i < k ? 1 : ease(f, 0.32, 0.38), aa: i < k ? 1 : ease(f, 0.5, 0.62) }));
        return (
          <div className="relative h-full">
            <div className="mx-auto flex h-full w-full max-w-[640px] flex-col px-6 pb-24" style={{ opacity: 1 - end }}>
              <div className="relative min-h-0 flex-1 overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_18%)]">
                <div className="absolute inset-x-0 bottom-0 flex flex-col gap-4 pb-4">
                  {turns.map(({ c, qa, aa }) => (
                    <div key={c.q} className="flex flex-col gap-3">
                      {qa > 0 && <Bubble style={arriveStyle(qa, 10)}>{c.q}</Bubble>}
                      {aa > 0 && (
                        <div className="flex items-start gap-3" style={arriveStyle(aa, 18)}>
                          <span className="mt-1 size-7 shrink-0 rounded-full bg-text-primary/[0.08]" aria-hidden />
                          {c.answer()}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
              <Composer text={typing ? typed : ""} />
            </div>
            {end > 0 && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-6 pb-24" style={{ opacity: end }}>
                <p className="text-[28px] tracking-[-0.02em] text-text-primary">Nine kinds of answers, one chat.</p>
                <div className="grid grid-cols-3 gap-3" style={{ transform: `scale(${0.94 + 0.06 * end})` }}>
                  {ALL.map((w) => <div key={w.title} className="overflow-hidden rounded-[6px] bg-text-primary/[0.04] p-2"><Sized w={w} zoom={0.36} /></div>)}
                </div>
              </div>
            )}
          </div>
        );
      }}
    </Stage>
  );
}

// ---- 8. List plus chat: grouped topics on the left, the chat on the right, answers big and small in turn

const GROUPS = [
  { name: "Markets", items: ["Stocks", "Perpetuals", "Options"] },
  { name: "The crowd", items: ["Prediction markets", "Sentiment", "Social activity"] },
  { name: "Your money", items: ["Portfolio", "Fund flows", "News"] },
];
const ORDER = GROUPS.flatMap((g) => g.items);

function ListChat() {
  const n = ORDER.length;
  return (
    <Stage id="style-8" steps={n}>
      {(p) => {
        const t = clamp(p * n, 0, n - 0.0001);
        const k = Math.floor(t), f = t - k;
        const w = W(ORDER[k]!);
        const q = ASK[w.title] ?? w.title;
        const typing = f < 0.35;
        const typed = q.slice(0, Math.round(ease(f, 0, 0.3) * q.length));
        const shown = typing ? k - 1 : k;
        const a = typing ? 1 : ease(f, 0.35, 0.55);
        const big = shown % 2 === 0; // big and small answers in turn
        return (
          <div className="mx-auto grid h-full w-full max-w-[1280px] grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)] gap-12 px-6 pb-24 md:px-10">
            <div className="flex flex-col justify-center gap-7">
              {GROUPS.map((g) => (
                <div key={g.name}>
                  <div className="mb-2 text-[13px] text-text-tertiary">{g.name}</div>
                  {g.items.map((it) => {
                    const i = ORDER.indexOf(it);
                    return <div key={it} className={`py-0.5 text-[22px] leading-[1.25] tracking-[-0.02em] transition-colors duration-300 ${i === k ? "text-text-primary" : i < k ? "text-text-primary/45" : "text-text-primary/20"}`}>{it}</div>;
                  })}
                </div>
              ))}
            </div>
            <div className="flex min-h-0 flex-col">
              <div className="relative min-h-0 flex-1">
                {shown >= 0 && (
                  <div key={shown} className="absolute inset-0 flex flex-col justify-end gap-3" style={arriveStyle(a, 22)}>
                    <Bubble>{ASK[W(ORDER[shown]!).title]}</Bubble>
                    <div className="flex items-start gap-3">
                      <span className="mt-1 size-7 shrink-0 rounded-full bg-text-primary/[0.08]" aria-hidden />
                      {big ? <Sized w={W(ORDER[shown]!)} zoom={0.95} /> : (
                        <div className="flex items-start gap-4">
                          <Sized w={W(ORDER[shown]!)} zoom={0.62} />
                          <p className="max-w-[220px] pt-2 text-[15px] leading-6 text-text-secondary">{W(ORDER[shown]!).description}</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <div className="mt-5"><Composer text={typing ? typed : ""} /></div>
            </div>
          </div>
        );
      }}
    </Stage>
  );
}

const STYLES = [
  { id: "style-1", name: "Sticky list" },
  { id: "style-2", name: "Chat-driven" },
  { id: "style-3", name: "Horizontal track" },
  { id: "style-4", name: "Zoom out" },
  { id: "style-5", name: "Stacking cards" },
  { id: "style-6", name: "Three acts" },
  { id: "style-7", name: "One conversation" },
  { id: "style-8", name: "List plus chat" },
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
          Eight ways to show the same nine widgets as you scroll. Everything moves with the scroll position, so scrolling back plays it backwards. Use the bar at the bottom to jump between styles.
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
      <div id="style-6-intro"><Intro n={6} title="Three acts" body="Three questions instead of nine. Each answer brings three widgets at once in its own layout, and the middle act turns dark for contrast." /></div>
      <ThreeActs />
      <div id="style-7-intro"><Intro n={7} title="One conversation" body="One chat that builds: a price, the options behind it, a one-line read of the mood, then a strategy. It ends on every widget at once." /></div>
      <OneConversation />
      <div id="style-8-intro"><Intro n={8} title="List plus chat" body="Styles 1 and 2 together: the topics in three groups on the left, the chat on the right, with big and small answers in turn." /></div>
      <ListChat />
      <div className="h-[40svh]" />
    </main>
  );
}
