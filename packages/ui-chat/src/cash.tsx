// The user's balance for headers and pages: what their own wallets hold, read from GET /api/trade-mode, read again
// when the account changes (a fill, a close, a stop or target, stop everything: the events stream says so) and when
// the window gets focus back. Every figure is the API's; while none has arrived nothing is shown.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, getStream, usd, webLink } from "./api";

/** Engine events after which the balance may differ. */
const MOVES = new Set(["action", "exit", "trade_update", "kill", "agent", "liquidation"]);

/** Tell every balance on this page to read again (after this page itself changed the account). */
export function refreshBalance() { window.dispatchEvent(new Event("tome:balance")); }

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
            if (MOVES.has(d.type) || (d.type === "notification" && /trade|exit|close|kill/i.test(String(d.notification?.kind ?? "")))) soon();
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

/** Whether a venue is ready for a trade, as GET /api/trade-mode gives it (services/executor default-mode.ts). */
export interface VenueReady { venue: string; network: string; name: string; ready: boolean; reason: string | null; fixInKeys: boolean }
export interface WalletLine { label: string; amount: number; unit: string; usd: number | null }
export interface LiveWallet { venue: string; network: string; name: string; address: string; lines: WalletLine[]; usd: number | null; error: string | null; spendableUsd?: number | null }
/** Which venues are ready and what the user's wallets hold. */
export interface TradeModeView { venues: Record<string, VenueReady>; balances: LiveWallet[]; totalUsd: number | null; at: string }

/** The user's venues and wallet balances, read again when the account moves. Null until the API answered. */
export function useTradeMode(enabled = true): { view: TradeModeView | null; reload: () => void } {
  const r = useAccountRead<TradeModeView>("/api/trade-mode", enabled);
  return { view: r.value, reload: r.reload };
}

/** The pill's figure: whole dollars from $1,000 up (the header is narrow), cents below. The full figure is in the title. */
const pillUsd = (v: number) => usd(v, Math.abs(v) >= 1000 ? 0 : 2);

/**
 * The header pill: "Balance $X", what the user's wallets hold, only when every wallet and price was read (no partial
 * sum). Nothing until the API answered, and nothing when there is no real figure. With onClick it is a button (the
 * host opens its deposit sheet); without, a link to the portfolio.
 */
export function CashPill({ view, onClick, className = "" }: { view: TradeModeView | null | undefined; onClick?: () => void; className?: string }) {
  if (!view || view.totalUsd === null || !Number.isFinite(view.totalUsd)) return null;
  const names = view.balances.map((b) => b.name).join(", ");
  const title = `What your wallets hold now${names ? ` (${names})` : ""}: ${usd(view.totalUsd)}`;
  const inner = (<><span className="cash-pill-k">Balance</span><span className="num" data-live={view.totalUsd}>{pillUsd(view.totalUsd)}</span></>);
  if (onClick) return <button type="button" className={`cash-pill live ${className}`.trim()} onClick={onClick} title={title} aria-label={`Balance ${usd(view.totalUsd)}`}>{inner}</button>;
  return <a className={`cash-pill live ${className}`.trim()} {...webLink("/portfolio")} title={title} aria-label={`Balance ${usd(view.totalUsd)}`}>{inner}</a>;
}
