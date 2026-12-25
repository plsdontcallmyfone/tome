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
  const r = useAccountRead<PracticeBalance>("/api/practice/balance", enabled);
  return { balance: r.value, reload: r.reload };
}

/** One reading of an account route, read again when the account moves (events stream), on focus and on tome:balance. */
function useAccountRead<T>(path: string, enabled: boolean): { value: T | null; reload: () => void } {
  const [value, setValue] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(async () => {
    try { setValue(await api<T>(path)); } catch { /* signed out or the API is down: keep the last figure */ }
  }, [path]);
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
  return { value, reload: () => void load() };
}

/** One mode's default for a venue, as GET /api/trade-mode gives it (services/executor default-mode.ts). */
export interface ModeChoice { mode: "practice" | "live"; venue: string; network: string; name: string; reason: string | null; fixInKeys: boolean }
export interface WalletLine { label: string; amount: number; unit: string; usd: number | null }
export interface LiveWallet { venue: string; network: string; name: string; address: string; lines: WalletLine[]; usd: number | null; error: string | null }
/** Which money pages open on (live when any venue has a wallet switched on) and what the live wallets hold. */
export interface TradeModeView { mode: "practice" | "live"; reason: string | null; venues: Record<string, ModeChoice>; balances: LiveWallet[]; totalUsd: number | null; at: string }

/** The user's default mode and live wallet balances, read again when the account moves. Null until the API answered. */
export function useTradeMode(enabled = true): { view: TradeModeView | null; reload: () => void } {
  const r = useAccountRead<TradeModeView>("/api/trade-mode", enabled);
  return { view: r.value, reload: r.reload };
}

/**
 * The header pill. Live by default: "Live $X", what the user's live wallets hold, only when every wallet and price
 * was read (no partial sum). Practice by default: "Practice $X", the practice USDC not in a position. Nothing
 * until the API answered, and nothing when there is no real figure to show.
 */
/** The pill's figure: whole dollars from $1,000 up (the header is narrow), cents below. The full figure is in the title. */
const pillUsd = (v: number) => usd(v, Math.abs(v) >= 1000 ? 0 : 2);

export function CashPill({ balance, view, className = "" }: { balance: PracticeBalance | null; view?: TradeModeView | null; className?: string }) {
  // null: the mode is not known yet, so nothing rather than a figure from what may be the wrong book
  if (view === null) return null;
  if (view && view.mode === "live") {
    if (view.totalUsd === null || !Number.isFinite(view.totalUsd)) return null;
    const names = view.balances.map((b) => b.name).join(", ");
    return (
      <a className={`cash-pill live ${className}`.trim()} {...webLink("/portfolio")} title={`What your live wallets hold now (${names}): ${usd(view.totalUsd)}`} aria-label={`Live wallets ${usd(view.totalUsd)}`}>
        <span className="cash-pill-k">Live</span>
        <span className="num" data-live={view.totalUsd}>{pillUsd(view.totalUsd)}</span>
      </a>
    );
  }
  if (!balance || !Number.isFinite(balance.cashUsd)) return null;
  return (
    <a className={`cash-pill ${className}`.trim()} {...webLink("/portfolio")} title={`Practice USDC not in a position: ${usd(balance.cashUsd)}`} aria-label={`Practice cash ${usd(balance.cashUsd)}`}>
      <span className="cash-pill-k">Practice</span>
      <span className="num" data-cash={balance.cashUsd}>{pillUsd(balance.cashUsd)}</span>
    </a>
  );
}
