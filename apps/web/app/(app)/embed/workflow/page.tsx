"use client";
// The landing page's workflow example (lander/components/tome/workflow-example.tsx frames this page). It draws the
// app's own strategy graph (Workflow from @tome/ui-chat) for a sample strategy, read only, structure only: no account,
// no API call, no live numbers. Public and bare (PUBLIC in components/shell.tsx); proxy.ts lets only this page be framed
// by this origin. It reports its height to the parent so the frame fits.
import { useEffect, useRef, useState } from "react";
import { Workflow } from "@tome/ui-chat";
import "../../workflow.css";

const EXAMPLE = {
  name: "ETH dip when the crowd is scared",
  thesis: "Buy ETH after a sharp drop, but only when funding has turned negative and the market is fearful.",
  signals: [
    { id: "eth", kind: "price", label: "ETH price", params: { venue: "hyperliquid", market: "ETH" } },
    { id: "fund", kind: "funding", label: "ETH funding", params: { market: "ETH" } },
    { id: "fg", kind: "fear_greed", label: "Fear and greed", params: {} },
  ],
  triggers: [
    { id: "drop", signal: "eth", op: "change_pct_lte", value: -5, windowSecs: 86400, label: "ETH down 5% in a day" },
    { id: "neg", signal: "fund", op: "lt", value: 0, label: "Funding below zero" },
    { id: "fear", signal: "fg", op: "lt", value: 30, label: "Fear below 30" },
  ],
  actions: [
    { id: "long", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 100 }, leverage: 2, stopPct: 5, targetPct: 12, label: "Long ETH" },
  ],
  limits: { budgetUsd: 200, maxPerTradeUsd: 100, maxLeverage: 3, maxRuns: 1 },
  checkEverySecs: 60,
  citedIdeas: [],
};

export default function WorkflowEmbed() {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 520px)");
    const f = () => setNarrow(m.matches);
    f(); m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const send = () => window.parent?.postMessage({ tomeEmbed: "workflow", height: Math.ceil(el.scrollHeight) }, window.location.origin);
    const ro = new ResizeObserver(send);
    ro.observe(el); send();
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="wf-embed" style={{ height: "auto" }}>
      {/* price charts need a signed-in account (the candles route): the example shows structure only */}
      <style>{`.wf-embed .pchart { display: none; } body { background: transparent; }`}</style>
      <Workflow id="example" live={null} draft={EXAMPLE} readOnly embedded steps={narrow} />
    </div>
  );
}
