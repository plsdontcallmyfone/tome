"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, postStream } from "@/lib/api";
import { CardView, StatusChip, type Card } from "@/components/cards";
import { Md } from "@/components/md";

type Part = { t: "text"; text: string } | { t: "card"; card: Card } | { t: "status"; text: string };
type Turn = { role: "user" | "assistant"; parts: Part[] };

const EXAMPLES = [
  "Long ETH 3x with $50 if funding turns negative, stop at 15%",
  "I think AI capex slows next quarter. What is the fastest way to trade that?",
  "Short the most crowded long on Hyperliquid when its funding passes 0.01% an hour",
  "Buy BTC with $100 if Fear and Greed drops under 20",
];

/** Rebuild cards from stored tool calls when a past chat is opened. */
function cardFrom(name: string, input: any, result: any): Card | null {
  if (result?.error) return null;
  if (name === "market_quote") return { kind: "quotes", data: result.rows };
  if (name === "rank_expressions") return { kind: "expressions", data: result };
  if (name === "read_signal") return { kind: "signal", data: { signal: input.signal, reading: result } };
  if (name === "draft_strategy" && result.strategyId) return { kind: "strategy", data: { id: result.strategyId, draft: input } };
  if (name === "save_idea" && result.ideaId) return { kind: "idea", data: { id: result.ideaId, title: input.title, status: result.status } };
  if (name === "find_ideas") return { kind: "ideas", data: { query: input.query, rows: Array.isArray(result) ? result : [] } };
  return null;
}

function fromHistory(rows: any[]): Turn[] {
  const turns: Turn[] = [];
  const uses = new Map<string, { name: string; input: any }>();
  for (const r of rows) {
    if (r.role === "user") { turns.push({ role: "user", parts: (r.content as any[]).filter((b) => b.type === "text").map((b): Part => ({ t: "text", text: b.text })) }); continue; }
    let cur = turns[turns.length - 1];
    if (!cur || cur.role !== "assistant") { cur = { role: "assistant", parts: [] }; turns.push(cur); }
    for (const b of r.content as any[]) {
      if (b.type === "text" && b.text) cur.parts.push({ t: "text", text: b.text });
      if (b.type === "tool_use") uses.set(b.id, { name: b.name, input: b.input });
      if (b.type === "tool_result") {
        const u = uses.get(b.tool_use_id);
        let res: any = null; try { res = JSON.parse(b.content); } catch { /* not json */ }
        if (typeof res === "string" && res.startsWith("<ideas>")) { try { res = JSON.parse(res.slice(7, res.lastIndexOf("</ideas>"))); } catch { res = []; } }
        const c = u && res ? cardFrom(u.name, u.input, res) : null;
        if (c) cur.parts.push({ t: "card", card: c });
      }
    }
  }
  return turns;
}

function ChatInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [chatId, setChatId] = useState<string | null>(params.get("c"));
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const c = params.get("c");
    setChatId(c);
    if (c) api(`/api/chats/${c}`).then((j) => setTurns(fromHistory(j.messages))).catch(() => setTurns([]));
    else setTurns([]);
  }, [params]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [turns]);

  const send = async (msg: string) => {
    if (!msg.trim() || busy) return;
    setBusy(true);
    setText("");
    setTurns((t) => [...t, { role: "user", parts: [{ t: "text", text: msg }] }, { role: "assistant", parts: [] }]);
    const push = (p: Part) => setTurns((t) => {
      const copy = t.slice();
      const last: Turn = { ...copy[copy.length - 1]!, parts: copy[copy.length - 1]!.parts.filter((x) => x.t !== "status") };
      const prev = last.parts[last.parts.length - 1];
      if (p.t === "text" && prev?.t === "text") last.parts = [...last.parts.slice(0, -1), { t: "text", text: prev.text + p.text }];
      else last.parts = [...last.parts, p];
      copy[copy.length - 1] = last;
      return copy;
    });
    try {
      await postStream("/api/chat", { chatId: chatId ?? undefined, message: msg }, (ev, data) => {
        if (ev === "chat" && !chatId) { setChatId(data.chatId); router.replace(`/?c=${data.chatId}`, { scroll: false }); }
        if (ev === "text") push({ t: "text", text: data });
        if (ev === "card") push({ t: "card", card: data });
        if (ev === "status") push({ t: "status", text: data });
        if (ev === "error") push({ t: "status", text: String(data) });
      });
    } catch (e) {
      push({ t: "status", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      {turns.length === 0 ? (
        <div className="hello">
          <h1>What do you think will happen?</h1>
          <p className="muted">Say it in your own words. tome checks the market, finds the best way to trade it, and drafts a strategy you can read before anything runs.</p>
          <div className="examples">{EXAMPLES.map((e) => <button key={e} className="example" onClick={() => send(e)}>{e}</button>)}</div>
          <YourStrategies />
        </div>
      ) : (
        <div className="thread">
          {turns.map((t, i) => t.role === "user" ? (
            <div key={i} className="msg-u">{t.parts.map((p, j) => p.t === "text" ? <span key={j}>{p.text}</span> : null)}</div>
          ) : (
            <div key={i} className="msg-a">
              {t.parts.map((p, j) => p.t === "text" ? <Md key={j} text={p.text} /> : p.t === "card" ? <CardView key={j} card={p.card} /> : <div key={j} className="status">{p.text}</div>)}
              {busy && i === turns.length - 1 && t.parts.length === 0 && <div className="status">Thinking</div>}
            </div>
          ))}
          <div ref={endRef} />
        </div>
      )}
      <div className="composer-wrap">
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <textarea rows={1} value={text} placeholder="Describe your trade idea" aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }} />
          <button className="btn primary" disabled={busy || !text.trim()}>{busy ? "Working" : "Send"}</button>
        </form>
      </div>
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
