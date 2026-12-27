// Shared pieces of the Deposit and Withdraw sheets (deposit.tsx, withdraw.tsx), used by the web app and the extension.
// Nothing here signs or sends: the host passes a MoneyBackend, which is the vault's withdrawer
// (createVaultUi(...).withdrawer in @tome/vault/ui). It runs on the device and talks to the venues directly.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { LiveWallet, TradeModeView } from "./cash";

export type MoneyChain = "hyperliquid" | "arbitrum" | "base" | "ethereum" | "solana";
export type MoneyAsset = "USDC" | "ETH" | "SOL";
export interface MoneyAmount { value: string; unit: string }
export interface MoneyRequest { chain: MoneyChain; asset: MoneyAsset; from: string; to: string; amount: string; purpose?: "withdraw" | "hl_deposit" }
export interface MoneyQuote {
  network: string;
  amount: MoneyAmount;
  fee: MoneyAmount & { note: string };
  extra: (MoneyAmount & { note: string }) | null;
  receive: MoneyAmount;
  balance: MoneyAmount;
  notes: string[];
}
export interface MoneyResult { id: string; url: string; status: string }
export type MoneyEvmChain = "arbitrum" | "base" | "ethereum";
/** A move to Hyperliquid: which route, whether an approval comes first, Circle's average attestation time. */
export interface MoneyMoveQuote extends MoneyQuote { route: "cctp" | "bridge2"; step: "approve" | "burn" | "transfer"; etaSecs: number | null }

/** What the sheets call. The shape of VaultWithdrawer in @tome/vault/ui, so the host passes that object as is. */
export interface MoneyBackend {
  config(): Promise<{ hyperliquid: { minDepositUsdc: number; withdrawFeeUsd: number; bridge2: string; depositRoute?: "cctp" | "bridge2" } }>;
  canWithdraw(chain: MoneyChain, from: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  max(p: { chain: MoneyChain; asset: MoneyAsset; from: string }): Promise<string>;
  quote(req: MoneyRequest): Promise<MoneyQuote>;
  send(req: MoneyRequest, password: string): Promise<MoneyResult>;
  /** the chains a USDC move to Hyperliquid can start from (CCTP: Arbitrum, Base, Ethereum; Bridge2: Arbitrum) */
  moveChains?(): Promise<MoneyEvmChain[]>;
  /** fee, network fee, ETA of a move to Hyperliquid; signs nothing */
  quoteMove?(p: { chain?: MoneyEvmChain; from: string; amount: string }): Promise<MoneyMoveQuote>;
  moveToHyperliquid(p: { chain?: MoneyEvmChain; from: string; amount: string; password: string }): Promise<MoneyResult & { approval?: MoneyResult }>;
  /** checks a typed address for a chain: { ok } or { ok: false, reason } */
  checkDestination(chain: MoneyChain, to: string): { ok: true } | { ok: false; reason: string };
}

export const say = (e: unknown) => ((e as Error)?.message ? String((e as Error).message) : "Something went wrong.");

/** A trade-mode wallet's chain for a withdrawal (venue + network), or null when it is not one tome withdraws from. */
export function chainOf(w: Pick<LiveWallet, "venue" | "network">): MoneyChain | null {
  if (w.venue === "hyperliquid" && w.network === "mainnet") return "hyperliquid";
  if (w.venue === "solana" && w.network === "mainnet") return "solana";
  if (w.venue === "evm" && (w.network === "arbitrum" || w.network === "base" || w.network === "ethereum")) return w.network;
  return null;
}

/**
 * GET /api/trade-mode while `active`, fresh (no server cache) every `everyMs`. `rise` is how much the total went
 * up since the sheet opened, once it did (new funds arrived), else null.
 */
export function useLiveBalances(active: boolean, everyMs = 10_000): { view: TradeModeView | null; error: string | null; rise: number | null; reload: () => void } {
  const [view, setView] = useState<TradeModeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rise, setRise] = useState<number | null>(null);
  const first = useRef<number | null>(null);
  const load = useCallback(async () => {
    try {
      const v = await api<TradeModeView>("/api/trade-mode?fresh=1");
      setView(v);
      setError(null);
      if (typeof v.totalUsd === "number" && Number.isFinite(v.totalUsd)) {
        if (first.current === null) first.current = v.totalUsd;
        // a cent of drift from prices is not a deposit
        else if (v.totalUsd - first.current >= 0.01) setRise(v.totalUsd - first.current);
      }
    } catch (e) {
      setError(say(e));
    }
  }, []);
  useEffect(() => {
    if (!active) { first.current = null; setRise(null); return; }
    let stop = false;
    void load();
    const t = setInterval(() => { if (!stop && document.visibilityState !== "hidden") void load(); }, everyMs);
    return () => { stop = true; clearInterval(t); };
  }, [active, everyMs, load]);
  return { view, error, rise, reload: () => void load() };
}

/** The modal frame: a dimmed page, a centred card (full width in a narrow panel), Escape and the backdrop close it. */
export function Sheet({ open, title, onClose, children, label }: { open: boolean; title: string; onClose: () => void; children: ReactNode; label?: string }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    card.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus?.(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="mny-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mny" role="dialog" aria-modal="true" aria-label={label ?? title} tabIndex={-1} ref={card}>
        <div className="mny-h">
          <h2>{title}</h2>
          <button type="button" className="mny-x" onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** "$1,234.56" */
export const dollars = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A token amount for reading: at most 6 decimals, no trailing zeros. */
export function tokenAmount(v: number | string, unit: string): string {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return `${v} ${unit}`;
  const d = unit === "USDC" || unit === "USD" ? 2 : 6;
  return `${n.toLocaleString("en-US", { maximumFractionDigits: d })} ${unit}`;
}
