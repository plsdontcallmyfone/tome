"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { StatusChip } from "@/components/cards";
import { useChat, Thread, Composer, Hello } from "@tome/ui-chat";

const EXAMPLES = [
  "Long ETH 3x with $50 if funding turns negative, stop at 15%",
  "I think AI capex slows next quarter. What is the fastest way to trade that?",
  "Short the most crowded long on Hyperliquid when its funding passes 0.01% an hour",
  "Buy BTC with $100 if Fear and Greed drops under 20",
];

function ChatInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [urlChat, setUrlChat] = useState<string | null>(params.get("c"));
  useEffect(() => { setUrlChat(params.get("c")); }, [params]);
  const chat = useChat({ chatId: urlChat, onChatId: (id) => router.replace(`/?c=${id}`, { scroll: false }) });

  return (
    <div className={chat.turns.length === 0 ? "chat empty" : "chat"}>
      {chat.turns.length === 0 ? (
        <Hello title="What do you think will happen?">Say it in your own words. tome checks the market, finds the best way to trade it, and always asks before a trade.</Hello>
      ) : (
        <Thread chat={chat} />
      )}
      <Composer chat={chat} />
      {chat.turns.length === 0 && (
        <>
          <div className="examples">{EXAMPLES.map((e) => <button key={e} className="example" onClick={() => chat.send(e)}>{e}</button>)}</div>
          <div className="below"><YourStrategies /></div>
        </>
      )}
    </div>
  );
}

function YourStrategies() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api<any[]>("/api/strategies").then(setRows).catch(() => setRows([])); }, []);
  if (!rows || rows.length === 0) return null;
  const running = rows.filter((r) => r.status === "running").length;
  return (
    <div className="strip">
      <div className="strip-h"><span style={{ fontWeight: 600 }}>Your strategies</span><span className="faint small">{running} running, {rows.length} total</span><span className="grow" /><a className="small muted" href="/strategies">All</a></div>
      <div className="card">
        {rows.slice(0, 4).map((r) => (
          <a key={r.id} className="strip-row" href="/strategies">
            <span className="grow" style={{ minWidth: 0 }}><span style={{ display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.draft.name}</span><span className="faint small">{r.draft.actions.map((a: any) => a.label).join(", ")}</span></span>
            <StatusChip status={r.status} mode={r.mode} />
          </a>
        ))}
      </div>
    </div>
  );
}

export default function ChatPage() {
  return <Suspense><ChatInner /></Suspense>;
}
