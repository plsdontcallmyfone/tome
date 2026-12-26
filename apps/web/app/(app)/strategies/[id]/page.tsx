"use client";
// One strategy as a workflow: the live graph on the left, results on the right (docs/WORKFLOW.md,
// docs/WORKFLOW-POLISH.md). Above the graph: what it may spend, what it is doing, how to start or stop it.
// Narrow screens (under 700px) get the same cards as vertical steps, with waiting requests pinned on top.
import Link from "next/link";
import { use, useEffect, useMemo, useRef, useState } from "react";
import { api, usd } from "@/lib/api";
import { Composer, HoldButton, StatusChip, Thread, TradeRequest, Workflow, keyNetworkLabel, placePending, useChat, useStrategyLive, useTradeMode, type WorkflowEdit } from "@tome/ui-chat";
import { StrategySide, ago } from "@/components/strategy-side";
import { friendlyError } from "@/components/friendly";
import "../../workflow.css";

type Mode = "alerts" | "live";
const MODE_SAY: Record<Mode, string> = {
  alerts: "Tells you when the triggers hold. Never trades.",
  live: "Real money. Asks you before every trade, and your device signs it with your own key.",
};
// an action that names no network goes to mainnet (Live = mainnet, docs/MAINNET.md); EVM defaults to Arbitrum
const DEFAULT_NET: Record<string, string> = { hyperliquid: "mainnet", solana: "mainnet", evm: "arbitrum" };

function useNarrow(px = 700) {
  const [n, setN] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(`(max-width: ${px - 1}px)`);
    const on = () => setN(m.matches);
    on(); m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [px]);
  return n;
}

/** "30 s", "5 min", "1 h": how often the engine reads. */
function every(secs: number) {
  return secs < 60 ? `${secs} s` : secs < 3600 ? `${Math.round(secs / 60)} min` : `${Math.round(secs / 3600)} h`;
}

export default function StrategyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { s, err, reload } = useStrategyLive(id);
  const narrow = useNarrow();
  const { view: wallets } = useTradeMode();
  const st = s?.strategy;
  const status: string = st?.status ?? "draft";
  const running = status === "running";
  // the mode it last ran in; a new draft opens on the server's default: live when a wallet is switched on for
  // every venue it trades on, else alerts with the reason (defaultMode.reason, shown under the controls)
  const [mode, setMode] = useState<Mode | null>(null);
  const dm: { mode: Mode; reason: string | null } | null = s?.defaultMode ?? null;
  const m: Mode = mode ?? (status !== "draft" && (st?.mode === "live" || st?.mode === "alerts") ? st.mode : dm?.mode === "live" ? "live" : "alerts");
  const modeReason = mode === null && m !== "live" && status === "draft" ? dm?.reason ?? null : null;
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<{ text: string; retry?: () => void } | null>(null);
  const [raised, setRaised] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 10_000); return () => clearInterval(t); }, []);
  const act = async (path: string, body: unknown) => {
    setBusy(true); setFail(null);
    try { await api(`/api/strategies/${id}/${path}`, { body }); await reload(); }
    catch (e) {
      const b = (e as any).body;
      // a start refused for funds says how much there is and how much the first trade needs
      const money = b && typeof b.cashUsd === "number" && typeof b.neededUsd === "number" ? ` You have ${usd(b.cashUsd)}; the first trade needs ${usd(b.neededUsd)}.` : "";
      setFail({ text: friendlyError((e as Error).message) + money, retry: () => void act(path, body) });
    } finally { setBusy(false); }
  };
  // revisions: the list, an older one being looked at, and saving a new one
  const [revs, setRevs] = useState<{ current: number; revisions: { n: number; note: string | null; source: string; created_at: string; draft: any }[] } | null>(null);
  const [revOpen, setRevOpen] = useState(false);
  const [viewN, setViewN] = useState<number | null>(null);
  const revBox = useRef<HTMLDivElement>(null);
  const loadRevs = () => api(`/api/strategies/${id}/revisions`).then(setRevs).catch(() => {});
  useEffect(() => { void loadRevs(); }, [id, st?.revision]);
  useEffect(() => {
    if (!revOpen) return;
    const away = (e: PointerEvent) => { if (!revBox.current?.contains(e.target as Node)) setRevOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [revOpen]);
  const viewing = viewN !== null && revs && viewN !== revs.current ? revs.revisions.find((r) => r.n === viewN) ?? null : null;
  const saveDraft = async (draft: any, note: string) => {
    setBusy(true); setFail(null);
    try { await api(`/api/strategies/${id}/draft`, { body: { draft, note } }); await reload(); }
    catch (e) { setFail({ text: friendlyError((e as Error).message), retry: () => void saveDraft(draft, note) }); } finally { setBusy(false); }
  };
  const onEdit = (e: WorkflowEdit) => {
    if (!st) return;
    const d = structuredClone(st.draft);
    if ("actionId" in e) {
      const a = d.actions.find((x: any) => x.id === e.actionId); if (!a) return;
      if (e.field === "usd") {
        a.size = { usd: e.value };
        // a bigger trade than the limits allow raises them to fit, and says so
        const up: string[] = [];
        if (d.limits.maxPerTradeUsd < e.value) { d.limits.maxPerTradeUsd = e.value; up.push(`the most per trade to ${usd(e.value)}`); }
        if (d.limits.budgetUsd < e.value) { d.limits.budgetUsd = e.value; up.push(`the budget to ${usd(e.value)}`); }
        setRaised(up.length ? `Raised ${up.join(" and ")} so this trade fits.` : null);
      } else a[e.field] = e.value;
      void saveDraft(d, `${e.field === "usd" ? "Margin" : e.field === "leverage" ? "Leverage" : e.field === "stopPct" ? "Stop" : "Target"} set to ${e.value} on ${a.market}`);
    } else {
      const t = d.triggers.find((x: any) => x.id === e.triggerId); if (!t) return;
      t.value = e.value;
      void saveDraft(d, `Threshold set to ${e.value}`);
    }
  };
  // live readiness: every venue the strategy trades on needs a key switched on for its network
  const [keys, setKeys] = useState<{ network: string; enabled: boolean; removed_at?: string | null }[] | null>(null);
  useEffect(() => {
    if (m !== "live" || running) return;
    api<{ keys: any[] }>("/api/keys/trading").then((r) => setKeys(r.keys ?? [])).catch(() => setKeys([]));
  }, [m, running]);
  const needs = useMemo(() => {
    const out = new Set<string>();
    for (const a of st?.draft?.actions ?? []) out.add(`${a.venue}:${a.network ?? DEFAULT_NET[a.venue] ?? "mainnet"}`);
    return [...out];
  }, [st?.draft]);
  const missingKeys = keys ? needs.filter((n) => !keys.some((k) => k.network === n && k.enabled && !k.removed_at)) : null;
  // the change chat: tome is told which strategy this is and saves a new revision when asked
  const chat = useChat({ chatId: null, strategyId: id });
  const wasBusy = useRef(false);
  useEffect(() => { if (wasBusy.current && !chat.busy) void reload(); wasBusy.current = chat.busy; }, [chat.busy, reload]);

  if (err && !s) return (
    <div className="page">
      <h1 className="h1">Workflow</h1>
      <p className="err">{err === "not found" ? "This strategy does not exist, or it is not yours." : friendlyError(err)}</p>
      <p className="row">{err !== "not found" && <button className="btn small" onClick={() => void reload()}>Try again</button>}<Link href="/strategies">Back to strategies</Link></p>
    </div>
  );
  const d = st?.draft;
  const sp = s?.spend ?? null;
  const budget = sp?.budgetUsd ?? d?.limits?.budgetUsd ?? null;
  const perTrade = sp?.perTradeUsd ?? d?.limits?.maxPerTradeUsd ?? null;
  const maxRuns = sp?.maxRuns ?? d?.limits?.maxRuns ?? null;
  const runsNow = sp?.runs ?? st?.runs ?? null;
  const dailyLoss = sp?.dailyLossUsd ?? d?.limits?.dailyLossUsd ?? null;
  const expires = sp?.expiresAt ?? d?.limits?.expiresAt ?? null;
  const checkSecs = sp?.checkEverySecs ?? d?.checkEverySecs ?? null;
  const lastChecked = s?.lastCheckedAt ?? st?.last_eval_at ?? s?.lastEval?.at ?? null;
  // what the wallet of its first action's venue can trade with now (Hyperliquid withdrawable, Solana or EVM USDC)
  const a0 = d?.actions?.[0];
  const wallet = a0 ? wallets?.balances.find((w) => w.venue === a0.venue && w.network === (a0.network ?? DEFAULT_NET[a0.venue] ?? "mainnet")) ?? null : null;
  const cash = wallet && typeof wallet.spendableUsd === "number" && Number.isFinite(wallet.spendableUsd) ? wallet.spendableUsd : null;
  const liveNow = running ? st?.mode === "live" : m === "live";
  const short = liveNow && cash !== null && typeof budget === "number" && budget > cash;
  const pending = s?.pending ?? [];
  const placed = placePending(d, pending);
  const lastError = st?.last_error ? friendlyError(st.last_error) : null;

  const controls = running ? (
    <div className="wfp-run">
      <button className="btn" disabled={busy} onClick={() => void act("stop", { close: false })} title="Stops watching. Open positions stay open with their stop and target.">Stop watching</button>
      <HoldButton onHold={() => void act("stop", { close: true })}>Hold to stop and close</HoldButton>
    </div>
  ) : status === "draft" || status === "stopped" || status === "error" ? (
    <div className="wfp-run">
      <div className="seg" role="group" aria-label="Mode">
        {(["alerts", "live"] as const).map((x) => <button key={x} aria-pressed={m === x} onClick={() => setMode(x)}>{x === "alerts" ? "Alerts only" : "Live"}</button>)}
      </div>
      <button className="btn primary" disabled={busy || !st || (m === "live" && (missingKeys === null || missingKeys.length > 0))} onClick={() => void act("start", { mode: m })}>{status === "stopped" || status === "error" ? "Start again" : "Start"}</button>
    </div>
  ) : st ? <span className="faint small">This strategy finished.</span> : null;

  return (
    <div className={`wfp${narrow ? " narrow" : ""}`}>
      <header className="wfp-h">
        <Link className="wfp-back" href="/strategies" aria-label="Back to strategies">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15 18-6-6 6-6" /></svg>
        </Link>
        <div className="wfp-t">
          {d ? <h1>{d.name}</h1> : <span className="wfp-skel-t" aria-label="Loading" />}
          {st && <StatusChip status={status} mode={st.mode} />}
          {revs && (
            <div className="wfp-rev" ref={revBox}>
              <button className="btn small" aria-haspopup="menu" aria-expanded={revOpen} onClick={() => setRevOpen((o) => !o)}>{viewing ? `Revision ${viewing.n}` : `Revision ${revs.current}`}</button>
              {revOpen && (
                <div className="wfp-rev-menu" role="menu">
                  {revs.revisions.map((r) => (
                    <button key={r.n} role="menuitem" aria-current={(viewing ? viewing.n : revs.current) === r.n} onClick={() => { setViewN(r.n === revs.current ? null : r.n); setRevOpen(false); }}>
                      <span>Revision {r.n}{r.n === revs.current ? ", current" : ""}</span>
                      <span className="faint small">{r.note ?? (r.source === "created" ? "As first drafted" : r.source === "chat" ? "Changed in chat" : "Edited")}, {new Date(r.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        {controls}
      </header>

      {st && (
        <div className="wfp-meta">
          <div className="wfp-watch">
            <span className={`wfp-dot${running ? " on" : ""}`} aria-hidden />
            {running
              ? <span>{checkSecs ? `Checking every ${every(checkSecs)}` : "Checking"}{lastChecked ? `, last checked ${ago(lastChecked)}` : ", no check yet"}</span>
              : <span className="faint">{status === "draft" ? "Not started." : status === "done" ? "Finished." : "Stopped."}{checkSecs ? ` Checks every ${every(checkSecs)} once started.` : ""}</span>}
            {!running && (status === "draft" || status === "stopped" || status === "error") && <span className="wfp-mode-say faint">{MODE_SAY[m]}</span>}
          </div>
          <dl className="wfp-spend" aria-label="What this strategy may spend">
            {typeof budget === "number" && <div><dt>Budget</dt><dd>{usd(budget)}{typeof sp?.usedUsd === "number" && <span className="faint">, {usd(sp.usedUsd)} used</span>}</dd></div>}
            {typeof perTrade === "number" && <div><dt>Per trade</dt><dd>up to {usd(perTrade)}</dd></div>}
            {typeof maxRuns === "number" && <div><dt>Runs</dt><dd>{runsNow ?? 0} of {maxRuns}</dd></div>}
            {typeof dailyLoss === "number" && <div><dt>Daily loss stop</dt><dd>{usd(dailyLoss)}</dd></div>}
            {expires && <div><dt>Ends</dt><dd>{new Date(expires).toLocaleDateString([], { month: "short", day: "numeric" })}</dd></div>}
            {liveNow && cash !== null && <div className={short ? "warn" : ""}><dt>On {wallet!.name}</dt><dd>{usd(cash)}</dd></div>}
          </dl>
        </div>
      )}
      {(short || raised || modeReason || (m === "live" && !running && missingKeys)) && (
        <div className="wfp-notes">
          {modeReason && !running && <div className="wfp-note" role="note"><span className="grow">{modeReason}</span>{/\bKeys\b/.test(modeReason) && <Link className="btn small" href="/keys">Open Keys</Link>}</div>}
          {short && <div className="wfp-note warn">The budget ({usd(budget!)}) is more than you have on {wallet!.name} ({usd(cash!)}). Deposit, or trades past it are refused.</div>}
          {raised && <div className="wfp-note"><span className="grow">{raised}</span><button className="btn small" onClick={() => setRaised(null)}>OK</button></div>}
          {m === "live" && !running && missingKeys && (missingKeys.length === 0
            ? <div className="wfp-note good">Ready for live: a key is on for {needs.map(keyNetworkLabel).join(" and ")}.</div>
            : <div className="wfp-note warn"><span className="grow">Live needs a key switched on for {missingKeys.map(keyNetworkLabel).join(" and ")}.</span><Link className="btn small" href="/keys">Open Keys</Link></div>)}
        </div>
      )}
      {(fail || lastError) && (
        <div className="wfp-err" role="alert">
          <span className="grow">{fail?.text ?? lastError}</span>
          {fail?.retry && <button className="btn small" disabled={busy} onClick={fail.retry}>Try again</button>}
        </div>
      )}
      {viewing && (
        <div className="wfp-old">
          <span className="grow">You are looking at revision {viewing.n}. It is not what runs.</span>
          <button className="btn small" disabled={busy || running} title={running ? "Stop the strategy before restoring" : undefined}
            onClick={async () => { setBusy(true); setFail(null); try { await api(`/api/strategies/${id}/revisions/${viewing.n}/restore`, { body: {} }); setViewN(null); await reload(); } catch (e) { setFail({ text: friendlyError((e as Error).message) }); } finally { setBusy(false); } }}>Restore as a new revision</button>
          <button className="btn small" onClick={() => setViewN(null)}>Back to current</button>
        </div>
      )}
      {narrow && pending.length > 0 && !viewing && (
        <section className="wfp-pinned" aria-label="Waiting for your answer">
          {pending.map((p) => <TradeRequest key={p.id} id={p.id} cashUsd={cash} />)}
        </section>
      )}
      <div className="wfp-body">
        <section className="wfp-canvas" aria-label="Workflow">
          <Workflow key={viewing ? `r${viewing.n}` : "cur"} id={id} live={s} draft={viewing?.draft} onEdit={onEdit} steps={narrow} requestsInNodes={!narrow} cashUsd={cash} />
        </section>
        <aside className="wfp-side">
          <StrategySide id={id} live={s} pending={narrow ? [] : placed.loose} cashUsd={cash} />
          <div className="card wfp-ask">
            <div className="card-h"><span className="card-t grow">Ask for a change</span>{running && <span className="faint small">Stop it first to edit</span>}</div>
            {chat.turns.length > 0 && <Thread chat={chat} />}
            <Composer chat={chat} placeholder="Tighten the stop to 5%" />
          </div>
        </aside>
      </div>
    </div>
  );
}
