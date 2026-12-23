// The practice USDC balance for headers and pages: read from GET /api/practice/balance, read again when the
// account changes (a fill, a close, a stop or target, a reset, stop everything: the events stream says so)
// and when the window gets focus back. Every figure is the API's; while none has arrived nothing is shown.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, getStream, usd, webLink } from "./api";

export interface PracticeBalance { cashUsd: number; inPositionsUsd: number | null; equityUsd: number | null; open: number; unpriced: number }

/** Engine events after which the balance may differ. */
const MOVES = new Set(["action", "exit", "practice_reset", "trade_update", "kill", "agent", "liquidation"]);

/** Tell every balance on this page to read again (after this page itself changed the account). */
export function refreshBalance() { window.dispatchEvent(new Event("tome:balance")); }

export function usePracticeBalance(enabled = true): { balance: PracticeBalance | null; reload: () => void } {
  const [balance, setBalance] = useState<PracticeBalance | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(async () => {
    try { setBalance(await api<PracticeBalance>("/api/practice/balance")); } catch { /* signed out or the API is down: keep the last figure */ }
  }, []);
  // several events arrive together on one fill: read once after they settle
  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void load(); }, 300);
  }, [load]);
  useEffect(() => {
    if (!enabled) return;
    void load();
    const ac = new AbortController();
    let stop = false;
    (async () => {
      while (!stop) {
        try {
          await getStream("/api/events", (ev, d) => {
            if (ev !== "engine" || !d) return;
            if (MOVES.has(d.type) || (d.type === "notification" && /trade|exit|close|reset|kill/i.test(String(d.notification?.kind ?? "")))) soon();
          }, ac.signal);
        } catch { /* dropped: try again below */ }
        if (stop) break;
        await new Promise((r) => setTimeout(r, 3000));
        if (!stop) void load();
      }
    })();
    const onFocus = () => { if (document.visibilityState !== "hidden") void load(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("tome:balance", soon);
    return () => {
      stop = true; ac.abort();
      if (timer.current) clearTimeout(timer.current);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("tome:balance", soon);
    };
  }, [enabled, load, soon]);
  return { balance, reload: () => void load() };
}

/** "Cash $X": the practice USDC not in any position. Links to the portfolio. Nothing until the API answered. */
export function CashPill({ balance, className = "" }: { balance: PracticeBalance | null; className?: string }) {
  if (!balance || !Number.isFinite(balance.cashUsd)) return null;
  return (
    <a className={`cash-pill ${className}`.trim()} {...webLink("/portfolio")} title="Practice USDC not in a position" aria-label={`Practice cash ${usd(balance.cashUsd)}`}>
      <span className="cash-pill-k">Cash</span>
      <span className="num" data-cash={balance.cashUsd}>{usd(balance.cashUsd)}</span>
    </a>
  );
}
