// The chat, shared by the web app and the extension side panel: a hook that streams a turn and, in the
// extension, runs the browser tools the server asks for (then posts the results so the turn continues),
// plus the thread and composer views.
import { LogoMark } from "./logo";
import { TomeFace, tomeFace } from "./face";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api, postStream } from "./api";
import { CardView, ErrorCard, type Card } from "./cards";
import { SendContext } from "./market-cards";
import { Md } from "./md";
import { ExploreWindows, type ExploreLive } from "./explore-windows";
import { ChatActionsContext, focusComposer, type ChatActions } from "./chat-actions";

export const BROWSER_TOOLS = new Set(["page_read", "find", "screenshot", "click", "type", "key", "scroll", "navigate", "tabs", "explore"]);

export type ActState = "running" | "done" | "error";
export interface Choice { id: string; label: string; primary?: boolean }
export type Part =
  | { t: "text"; text: string }
  | { t: "card"; card: Card }
  | { t: "status"; text: string }
  | { t: "act"; id: string; name: string; input: any; state: ActState; note?: string; live?: unknown }
  | { t: "ask"; id: string; title: string; body?: string; choices: Choice[]; answer?: string };
export interface Turn { role: "user" | "assistant"; parts: Part[] }

export interface ToolCall { id: string; name: string; input: any }
export type ToolContent = string | ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } })[];
/** What the extension gives the runner: update the action line, or ask the user (e.g. allow this site). */
export interface RunnerUi { note(text: string): void; /** live view data for the action (explore windows) */ live?(data: unknown): void; ask(q: { title: string; body?: string; choices: Choice[] }): Promise<string> }
export type ToolRunner = (call: ToolCall, ui: RunnerUi) => Promise<{ content: ToolContent; isError?: boolean }>;

/** One line per browser step, in plain words. */
export function actLabel(name: string, input: any): string {
  const q = (s: unknown, n = 40) => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n - 1) + "..." : t; };
  switch (name) {
    case "page_read": return "Reading the page";
    case "find": return `Looking for "${q(input?.query)}"`;
    case "screenshot": return "Taking a screenshot";
    case "click": return input?.ref ? `Clicking ${input.ref}` : `Clicking at ${Math.round(input?.x ?? 0)}, ${Math.round(input?.y ?? 0)}`;
    case "type": return `Typing "${q(input?.text, 30)}"`;
    case "key": return `Pressing ${q(input?.keys, 20)}`;
    case "scroll": return input?.ref ? `Scrolling to ${input.ref}` : `Scrolling ${input?.direction ?? "down"}`;
    case "navigate": return input?.url ? `Opening ${q(input.url, 48)}` : `Going ${input?.action ?? "back"}`;
    case "explore": return input?.focus ? `Exploring links about ${q(input.focus, 30)}` : "Exploring the links on this page";
    case "tabs": return input?.action === "open" ? `Opening a tab: ${q(input?.url, 40)}` : input?.action === "switch" ? "Switching tab" : "Listing tabs";
    default: return name.replace(/_/g, " ");
  }
}

/**
 * Rebuild cards from stored tool calls when a past chat is opened: the same card each tool showed live,
 * made from its stored input and result (results keep what the cards need).
 */
export function cardFrom(name: string, input: any, result: any): Card | null {
  if (!result || typeof result !== "object") return null;
  const ok = !result.error;
  switch (name) {
    case "market_quote": return ok && Array.isArray(result.rows) ? { kind: "quotes", data: result.rows } : null;
    case "rank_expressions": return ok && Array.isArray(result.rows) ? { kind: "expressions", data: result } : null;
    case "read_signal": return ok && input?.signal ? { kind: "signal", data: { signal: input.signal, reading: result } } : null;
    case "draft_strategy": return result.strategyId ? { kind: "strategy", data: { id: result.strategyId, draft: input } } : null;
    case "revise_strategy": return result.strategyId ? { kind: "strategy", data: { id: result.strategyId, draft: input?.draft, revision: result.revision } } : null;
    case "save_idea": return result.ideaId ? { kind: "idea", data: { id: result.ideaId, title: input?.title, status: result.status } } : null;
    case "set_rules": return result.proposalId ? { kind: "rules", data: result } : null;
    case "propose_trade": return result.requestId ? { kind: "trade", data: { id: result.requestId, cashAfterUsd: typeof result.cashAfterUsd === "number" ? result.cashAfterUsd : null } } : null;
    case "my_account": return ok && result.practice ? { kind: "account", data: result } : null;
    case "ask_choice": return ok && Array.isArray(result.options) ? { kind: "choices", data: { question: result.question, options: result.options, allowCustom: Boolean(result.allowCustom) } } : null;
    case "close_position": return result.requestId ? { kind: "trade", data: { id: result.requestId } } : null;
    case "find_outcomes": {
      if (!ok || !Array.isArray(result.markets)) return null;
      // the network the search ran on: stored with the result since tome-1.2, else the tool's input (testnet when left out)
      const network = result.network ?? input?.network ?? "testnet";
      return { kind: "outcomes", data: { network, markets: result.markets.map((m: any) => ({ ...m, sides: (m.sides ?? []).map((s: any) => ({ ...s, mid: s.price, side: String(s.market).endsWith(":yes") ? "yes" : "no" })) })) } };
    }
    case "find_ideas": return { kind: "ideas", data: { query: input?.query, rows: Array.isArray(result) ? result : [] } };
    case "fear_greed": return ok && typeof result.value === "number" ? { kind: "fear_greed", data: result } : null;
    case "news": return ok && Array.isArray(result.items) ? { kind: "news", data: { query: result.query ?? null, items: result.items } } : null;
    case "posts": return result.handle || input?.handle ? { kind: "posts", data: { handle: result.handle ?? String(input.handle).replace(/^@/, ""), items: Array.isArray(result.items) ? result.items : [], error: result.error } } : null;
    case "top_traders": return ok && Array.isArray(result.rows) ? { kind: "traders", data: { venue: result.venue, period: result.period, rows: result.rows, source: result.source } } : null;
    case "my_portfolio": return ok && result.mode ? { kind: "portfolio", data: { ...result, points: [] } } : null;
    case "quick_trade": return ok && result.ticket ? { kind: "ticket", data: result.ticket } : null;
    case "watch": {
      if (!result.strategyId || !input?.signal || !input?.trigger) return null;
      // the card reads the saved strategy; until then it shows the watch as asked (watchDraft's shape)
      const draft = { name: input.name, signals: [input.signal], triggers: [{ id: "t1", signal: input.signal.id, ...input.trigger }], actions: [], limits: { maxRuns: result.maxAlerts ?? 1 }, watch: true };
      return { kind: "watch", data: { id: result.strategyId, draft } };
    }
    case "research": return ok && result.ok ? { kind: "research", data: result } : null;
    case "my_trading": return ok ? { kind: "trading", data: result } : null;
    default: return null;
  }
}

export function fromHistory(rows: any[]): Turn[] {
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
        if (u && BROWSER_TOOLS.has(u.name)) { cur.parts.push({ t: "act", id: b.tool_use_id, name: u.name, input: u.input, state: b.is_error ? "error" : "done" }); continue; }
        let res: any = null;
        try { res = typeof b.content === "string" ? JSON.parse(b.content) : null; } catch { /* not json */ }
        if (typeof res === "string" && res.startsWith("<ideas>")) { try { res = JSON.parse(res.slice(7, res.lastIndexOf("</ideas>"))); } catch { res = []; } }
        const c = u && res ? cardFrom(u.name, u.input, res) : null;
        if (c) cur.parts.push({ t: "card", card: c });
      }
    }
  }
  return turns;
}

/** A failed turn shows as an error card: one plain sentence and Retry. */
function errorPart(message: unknown): Part {
  return { t: "card", card: { kind: "error", data: { message: String(message ?? "") || "Something went wrong. Try again." } } };
}
const isErrorPart = (p: Part) => p.t === "card" && p.card.kind === "error";

export interface UseChat {
  turns: Turn[];
  busy: boolean;
  chatId: string | null;
  send(msg: string): Promise<void>;
  /** Send the last message again after a failed turn (the Retry on an error card). */
  retry(): Promise<void>;
  stop(): void;
  answer(askId: string, choice: string): void;
  reset(): void;
}

/** strategyId: the chat is about that strategy (its workflow page), so tome can revise it. */
export function useChat(opts: { chatId: string | null; onChatId?: (id: string) => void; runTool?: ToolRunner; strategyId?: string }): UseChat {
  const [chatId, setChatId] = useState<string | null>(opts.chatId);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const asks = useRef(new Map<string, (choice: string) => void>());
  const idRef = useRef<string | null>(opts.chatId);
  // the chat this hook already shows; a chat it just created is not reloaded mid-stream
  const shown = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (opts.chatId === shown.current) return;
    shown.current = opts.chatId;
    idRef.current = opts.chatId;
    setChatId(opts.chatId);
    if (opts.chatId) api(`/api/chats/${opts.chatId}`).then((j) => setTurns(fromHistory(j.messages))).catch(() => setTurns([]));
    else setTurns([]);
  }, [opts.chatId]);

  const edit = useCallback((fn: (parts: Part[]) => Part[]) => setTurns((t) => {
    const copy = t.slice();
    const last = copy[copy.length - 1];
    if (!last) return t;
    copy[copy.length - 1] = { ...last, parts: fn(last.parts) };
    return copy;
  }), []);
  const push = useCallback((p: Part) => edit((parts) => {
    const base = parts.filter((x) => x.t !== "status");
    const prev = base[base.length - 1];
    if (p.t === "text" && prev?.t === "text") return [...base.slice(0, -1), { t: "text", text: prev.text + p.text }];
    return [...base, p];
  }), [edit]);
  const patch = useCallback((id: string, fn: (p: Part) => Part) => edit((parts) => parts.map((p) => ((p.t === "act" || p.t === "ask") && p.id === id ? fn(p) : p))), [edit]);

  const send = useCallback(async (msg: string, retry = false) => {
    if (!msg.trim() || busy) return;
    setBusy(true);
    tomeFace.thinking();
    setTurns((t) => [...t, { role: "user", parts: [{ t: "text", text: msg }] }, { role: "assistant", parts: [] }]);
    const ac = new AbortController();
    abort.current = ac;
    let calls: ToolCall[] = [];
    const on = (ev: string, data: any) => {
      if (ev === "chat" && data?.chatId && !idRef.current) { idRef.current = data.chatId; shown.current = data.chatId; setChatId(data.chatId); opts.onChatId?.(data.chatId); }
      if (ev === "text") push({ t: "text", text: data });
      if (ev === "card") push({ t: "card", card: data });
      if (ev === "status") push({ t: "status", text: String(data) });
      if (ev === "error") push(errorPart(data));
      if (ev === "tool_request") calls = data.calls ?? [];
    };
    try {
      await postStream("/api/chat", { chatId: idRef.current ?? undefined, message: msg, clientTools: Boolean(opts.runTool), strategyId: opts.strategyId, retry: retry || undefined }, on, ac.signal);
      // the server paused on browser tools: run them here, post the results, and keep going until it is done
      while (calls.length > 0 && opts.runTool && !ac.signal.aborted) {
        const results: { tool_use_id: string; content: ToolContent; is_error?: boolean }[] = [];
        for (const c of calls) {
          push({ t: "act", id: c.id, name: c.name, input: c.input, state: "running" });
          const ui: RunnerUi = {
            note: (text) => patch(c.id, (p) => ({ ...p, note: text }) as Part),
            live: (data) => patch(c.id, (p) => ({ ...p, live: data }) as Part),
            ask: (q) => new Promise<string>((resolve) => {
              const askId = `${c.id}:ask`;
              asks.current.set(askId, resolve);
              push({ t: "ask", id: askId, ...q });
            }),
          };
          try {
            const r = await opts.runTool(c, ui);
            results.push({ tool_use_id: c.id, content: r.content, is_error: r.isError });
            patch(c.id, (p) => ({ ...p, state: r.isError ? "error" : "done" }) as Part);
          } catch (e) {
            results.push({ tool_use_id: c.id, content: JSON.stringify({ error: (e as Error).message }), is_error: true });
            patch(c.id, (p) => ({ ...p, state: "error", note: (e as Error).message }) as Part);
          }
          if (ac.signal.aborted) break;
        }
        if (ac.signal.aborted) break;
        calls = [];
        await postStream(`/api/chat/${idRef.current}/tool-results`, { results }, on, ac.signal);
      }
    } catch (e) {
      if (!ac.signal.aborted) push(errorPart((e as Error).message || "tome could not be reached. Check your connection and try again."));
    } finally {
      // status lines are live only: what the turn is doing now, never kept
      edit((parts) => parts.filter((x) => x.t !== "status"));
      abort.current = null;
      setBusy(false);
      tomeFace.reply();
    }
  }, [busy, opts, push, patch, edit]);

  const stop = useCallback(() => {
    abort.current?.abort();
    for (const [, r] of asks.current) r("deny");
    asks.current.clear();
  }, []);
  const answer = useCallback((askId: string, choice: string) => {
    const r = asks.current.get(askId);
    if (!r) return;
    asks.current.delete(askId);
    patch(askId, (p) => ({ ...p, answer: choice }) as Part);
    r(choice);
  }, [patch]);
  const reset = useCallback(() => { idRef.current = null; shown.current = null; setChatId(null); setTurns([]); }, []);

  // the turn that failed is taken off the screen when it showed nothing else, and sent again as a retry
  // (the server does not store the message twice when no reply to it was stored)
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const retry = useCallback(async () => {
    if (busy) return;
    const t = turnsRef.current;
    let u = t.length - 1;
    while (u >= 0 && t[u]!.role !== "user") u--;
    if (u < 0) return;
    const text = t[u]!.parts.map((p) => (p.t === "text" ? p.text : "")).join("");
    const after = t.slice(u + 1).flatMap((x) => x.parts);
    const onlyError = after.every((p) => isErrorPart(p) || p.t === "status");
    setTurns(onlyError ? t.slice(0, u) : t.map((x, i) => (i > u ? { ...x, parts: x.parts.filter((p) => !isErrorPart(p)) } : x)));
    await send(text, true);
  }, [busy, send]);

  return { turns, busy, chatId, send: (m: string) => send(m), retry, stop, answer, reset };
}

/** What the cards of turn i may do: send as the user, focus the composer; and whether anything was said after it. */
function actionsFor(chat: UseChat, i: number): ChatActions {
  const next = chat.turns[i + 1];
  return {
    send: (text) => { void chat.send(text); },
    focusComposer,
    busy: chat.busy,
    latest: i === chat.turns.length - 1,
    nextUser: next && next.role === "user" ? next.parts.map((p) => (p.t === "text" ? p.text : "")).join("") : null,
  };
}

export function Thread({ chat, thinking = "Thinking" }: { chat: UseChat; thinking?: string }) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [chat.turns]);
  const send = chat.busy ? null : (text: string) => void chat.send(text);
  return (
    <SendContext.Provider value={send}>
    <div className="thread">
      {chat.turns.map((t, i) => t.role === "user" ? (
        <div key={i} className="msg-u">{t.parts.map((p, j) => (p.t === "text" ? <span key={j}>{p.text}</span> : null))}</div>
      ) : (
        <ChatActionsContext.Provider key={i} value={actionsFor(chat, i)}>
        <div className="msg-a">
          <span className="msg-mark">{i === chat.turns.length - 1 ? <TomeFace size={44} zoom={3.3} gaze={0.55} className="msg-face" hero /> : <LogoMark size={28} />}</span>
          <div className="msg-body">
          {group(t.parts).map((g, j) => Array.isArray(g)
            ? <div key={j} className="acts">{g.map((a) => <ActLine key={a.id} a={a} />)}</div>
            : g.t === "text" ? <Md key={j} text={g.text} />
            : g.t === "card" ? (g.card.kind === "error"
              ? <ErrorCard key={j} message={g.card.data?.message} onRetry={i === chat.turns.length - 1 && !chat.busy ? () => void chat.retry() : undefined} />
              : <CardView key={j} card={g.card} />)
            : g.t === "ask" ? <Ask key={j} a={g} onAnswer={(c) => chat.answer(g.id, c)} />
            : g.t === "status" ? <LiveLine key={j} text={g.text} /> : null)}
          {chat.busy && i === chat.turns.length - 1 && t.parts.length === 0 && <LiveLine text={thinking} />}
          </div>
        </div>
        </ChatActionsContext.Provider>
      ))}
      <div ref={endRef} />
    </div>
    </SendContext.Provider>
  );
}

/** The one line that says what tome is doing right now; it goes away when the turn ends. */
function LiveLine({ text }: { text: string }) {
  return <div className="status live" role="status" aria-live="polite"><span className="live-dot" aria-hidden />{text}</div>;
}

type ActPart = Extract<Part, { t: "act" }>;
function group(parts: Part[]): (Part | ActPart[])[] {
  const out: (Part | ActPart[])[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (p.t === "act") { if (Array.isArray(last)) last.push(p); else out.push([p]); }
    else out.push(p);
  }
  return out;
}

function ActLine({ a }: { a: ActPart }) {
  const line = (
    <div className={`act ${a.state}`}>
      <span className="dot" aria-hidden />
      <span className="what">{actLabel(a.name, a.input)}{a.note ? <span className="faint">{"  "}{a.note}</span> : null}</span>
    </div>
  );
  if (a.name !== "explore" || !a.live) return line;
  return <>{line}<ExploreWindows live={a.live as ExploreLive} /></>;
}

function Ask({ a, onAnswer }: { a: Extract<Part, { t: "ask" }>; onAnswer: (choice: string) => void }) {
  return (
    <div className="ask" role="group" aria-label={a.title}>
      <div style={{ fontWeight: 600 }}>{a.title}</div>
      {a.body ? <div className="muted small">{a.body}</div> : null}
      {a.answer ? (
        <div className="faint small">{a.choices.find((c) => c.id === a.answer)?.label ?? a.answer}</div>
      ) : (
        <div className="row">{a.choices.map((c) => <button key={c.id} className={`btn small${c.primary ? " primary" : ""}`} onClick={() => onAnswer(c.id)}>{c.label}</button>)}</div>
      )}
    </div>
  );
}

const SendIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
    <path d="m21.854 2.147-10.94 10.939" />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><rect x="7" y="7" width="10" height="10" rx="1" /></svg>
);

/** The greeting above the composer on an empty chat. */
export function Hello({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="hello">
      <TomeFace size={128} hero />
      <h1>{title}</h1>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Composer({ chat, placeholder = "Describe your trade idea", above, below, note }: { chat: UseChat; placeholder?: string; above?: React.ReactNode; below?: React.ReactNode; note?: React.ReactNode }) {
  const [text, setText] = useState("");
  const go = () => {
    if (!text.trim() || chat.busy) return;
    const t = text;
    const send = () => { setText(""); void chat.send(t); };
    // the first message moves the composer from the middle to its dock: let the browser animate that
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (chat.turns.length === 0 && vt && !matchMedia("(prefers-reduced-motion: reduce)").matches) vt.call(document, () => flushSync(send));
    else send();
  };
  return (
    <div className="composer-wrap">
      {above}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <textarea rows={1} value={text} placeholder={placeholder} aria-label="Message"
          onChange={(e) => { setText(e.target.value); tomeFace.typing(); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } }} />
        <div className="composer-row">
          {chat.busy
            ? <button type="button" className="sq" aria-label="Stop" title="Stop" onClick={() => chat.stop()}><StopIcon /></button>
            : <button className="sq primary" aria-label="Send" title="Send" disabled={!text.trim()}><SendIcon /></button>}
        </div>
      </form>
      {below ? <div className="composer-below">{below}</div> : null}
      {note ? <div className="composer-note">{note}</div> : null}
    </div>
  );
}
