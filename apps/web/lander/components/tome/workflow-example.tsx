"use client";
// "Turn an idea into a workflow": the idea in the user's words, then the app's real strategy graph for it, framed
// from /embed/workflow (app/(app)/embed/workflow/page.tsx, which holds the sample strategy). Replaces the older
// prebuilt "New strategy" demo (owner 2026-12-25: adapt it to how tome looks now).
import { useEffect, useRef, useState } from "react";

const MODES = [
  { name: "Practice", body: "Trades practice USDC at real prices, so you can see how it would have done." },
  { name: "Alerts only", body: "Tells you when the triggers hold and places nothing." },
  { name: "Live", body: "Asks you before every trade, and your device signs it." },
];

export function WorkflowExample() {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState<number | null>(null);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || e.origin !== window.location.origin) return;
      const d = e.data as { tomeEmbed?: string; height?: number } | null;
      if (d?.tomeEmbed === "workflow" && d.height) setH(d.height);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
  return (
    <section className="tm-wfx">
      <div className="tm-wfx__wrap">
        <div className="tm-wfx__text">
          <h2 className="sp-h2">Turn an idea into a workflow.</h2>
          <p className="tm-wfx__lede">Say what you want to happen. tome builds it as a strategy you can read: what it watches, when it acts and what it trades.</p>
          <div className="tm-wfx__ask">Buy ETH after a sharp drop, but only when funding has turned negative and the market is fearful.</div>
          <ul className="tm-wfx__modes">
            {MODES.map((m) => (
              <li key={m.name}><span>{m.name}</span>{m.body}</li>
            ))}
          </ul>
        </div>
        <div className="tm-wfx__graph">
          <iframe ref={ref} title="Example tome workflow" src="/embed/workflow" loading="lazy" className="tm-wfx__frame" style={h ? { ["--h" as string]: `${h}px` } : undefined} />
          <p className="tm-wfx__note">Example strategy, drawn by tome's own strategy page.</p>
        </div>
      </div>
    </section>
  );
}
