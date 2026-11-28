// Explore windows: while tome's cursors "click" links on the user's page (an animation only, nothing is
// clicked there), each cursor opens a window here in its own colour. The window shows the page that cursor
// is on and, word for word, the text tome takes in from it: the same text that goes to the model.
import { useEffect, useRef, useState } from "react";

/** One colour per cursor; the page cursors and the windows use the same list, in the same order. */
export const EXPLORE_COLORS = ["#fa5000", "#74aad8", "#ffbe5b", "#a568f9", "#00ae63", "#ed50a7", "#4181ff", "#00aa92"];

export type ExploreState = "flying" | "reading" | "read" | "skipped";
export interface ExploreWin {
  url: string;
  link: string;
  state: ExploreState;
  title?: string;
  text?: string;
  error?: string;
}
export interface ExploreLive { windows: ExploreWin[] }

const calm = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function where(url: string) {
  try {
    const u = new URL(url);
    return { host: u.host.replace(/^www\./, ""), path: u.pathname === "/" ? "" : u.pathname + u.search };
  } catch {
    return { host: url, path: "" };
  }
}

/** Text that arrives at reading pace, the body following the newest line, so the take-in is visible. */
function useTakeIn(text: string | undefined, on: boolean) {
  const [n, setN] = useState(() => (on && text && calm() ? text.length : 0));
  useEffect(() => {
    if (!on || !text) return;
    if (calm()) { setN(text.length); return; }
    const total = text.length;
    const ms = Math.min(2600, 700 + total / 3);
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      setN(Math.round(total * (1 - Math.pow(1 - k, 2))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [text, on]);
  return text ? text.slice(0, n) : "";
}

function Win({ w, i, open, onToggle }: { w: ExploreWin; i: number; open: boolean; onToggle: () => void }) {
  const color = EXPLORE_COLORS[i % EXPLORE_COLORS.length];
  const { host, path } = where(w.url);
  const shown = useTakeIn(w.text, w.state === "read");
  const taking = w.state === "read" && shown.length < (w.text?.length ?? 0);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = body.current;
    if (b && taking) b.scrollTop = b.scrollHeight;
  }, [shown, taking]);
  const status = w.state === "reading" ? "Reading" : taking ? "Taking in" : w.state === "read" ? `${(w.text?.length ?? 0).toLocaleString()} characters` : "Skipped";
  return (
    <div className={`xw ${w.state}${open ? " open" : ""}`} style={{ ["--xw" as any]: color }}>
      <button type="button" className="xw-bar" onClick={onToggle} aria-expanded={open} title={open ? "Make smaller" : "Show all of it"}>
        <span className="xw-dot" aria-hidden />
        <span className="xw-host">{host}</span>
        <span className={`xw-state${w.state === "reading" || taking ? " busy" : ""}`}>{status}</span>
      </button>
      <div className="xw-head">
        <div className="xw-title">{w.title || w.link}</div>
        {path ? <div className="xw-path">{path}</div> : null}
      </div>
      <div className="xw-body" ref={body}>
        {w.state === "reading" ? (
          <div className="xw-wait" aria-label="Reading"><i /><i /><i /></div>
        ) : w.state === "skipped" ? (
          <div className="xw-skip">{w.error || "Could not be read"}</div>
        ) : (
          <div className="xw-text">{shown}{taking ? <span className="xw-caret" aria-hidden /> : null}</div>
        )}
      </div>
      {open ? (
        <div className="xw-foot">
          <a href={w.url} target="_blank" rel="noreferrer noopener">Open this page</a>
          <span className="faint">Read without your sign-in, so only what anyone can see</span>
        </div>
      ) : null}
    </div>
  );
}

/** The windows the cursors opened. A window appears when its cursor lands on its link. */
export function ExploreWindows({ live }: { live: ExploreLive }) {
  const [open, setOpen] = useState<number | null>(null);
  const wins = live.windows.map((w, i) => ({ w, i })).filter(({ w }) => w.state !== "flying");
  if (wins.length === 0) return null;
  return (
    <div className="xws" aria-label="Pages tome is reading">
      {wins.map(({ w, i }) => (
        <Win key={w.url} w={w} i={i} open={open === i} onToggle={() => setOpen(open === i ? null : i)} />
      ))}
    </div>
  );
}
