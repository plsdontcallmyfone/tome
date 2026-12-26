// Withdraw (plan Part 3): signed on this device and sent straight to the network, never through tome's server.
// Pick a wallet and asset (balances from GET /api/trade-mode), type the destination (never filled in for you), the
// amount (Max asks the chain), review the network, fee and what arrives, then the vault password signs and sends.
// The signing is the host's MoneyBackend (the vault's withdrawer), so this sheet works in the web app and the extension.
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Sheet, chainOf, say, tokenAmount, useLiveBalances, type MoneyAsset, type MoneyBackend, type MoneyChain, type MoneyQuote, type MoneyResult } from "./money";
import type { LiveWallet } from "./cash";

export interface WithdrawSheetProps {
  open: boolean;
  onClose: () => void;
  /** the vault's withdrawer (createVaultUi(...).withdrawer) */
  backend: MoneyBackend;
  /** optional: start on this wallet (address) */
  from?: string;
}

interface Source { key: string; chain: MoneyChain; asset: MoneyAsset; from: string; walletName: string; label: string; amount: number; usd: number | null }

const ASSETS: Record<MoneyChain, MoneyAsset[]> = { hyperliquid: ["USDC"], arbitrum: ["USDC", "ETH"], base: ["USDC", "ETH"], ethereum: ["USDC", "ETH"], solana: ["USDC", "SOL"] };
const CHAIN_WORDS: Record<MoneyChain, string> = { hyperliquid: "Hyperliquid", arbitrum: "Arbitrum", base: "Base", ethereum: "Ethereum", solana: "Solana" };

/** One row per wallet and asset the person can withdraw, with the balance trade-mode read. */
function sourcesOf(balances: LiveWallet[]): Source[] {
  const out: Source[] = [];
  for (const w of balances) {
    const chain = chainOf(w);
    if (!chain) continue;
    for (const asset of ASSETS[chain]) {
      // Hyperliquid: the perps account is what withdraw3 takes from
      const line = chain === "hyperliquid" ? w.lines.find((l) => l.label === "Perps account") : w.lines.find((l) => l.unit === asset);
      out.push({ key: `${chain}:${w.address}:${asset}`, chain, asset, from: w.address, walletName: w.name || CHAIN_WORDS[chain], label: chain === "hyperliquid" ? "USDC in the perps account" : asset, amount: line?.amount ?? 0, usd: line?.usd ?? null });
    }
  }
  return out;
}

const short = (a: string) => (a.length > 16 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);

type Step = "form" | "review" | "done";

export function WithdrawSheet({ open, onClose, backend, from }: WithdrawSheetProps) {
  const { view, error } = useLiveBalances(open, 30_000);
  const sources = useMemo(() => sourcesOf(view?.balances ?? []), [view]);
  const [key, setKey] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [step, setStep] = useState<Step>("form");
  const [quote, setQuote] = useState<MoneyQuote | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<null | "max" | "quote" | "send">(null);
  const [err, setErr] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [result, setResult] = useState<MoneyResult | null>(null);
  const src = sources.find((s) => s.key === key) ?? null;

  // a fresh start each time the sheet opens: nothing typed survives, the destination least of all
  useEffect(() => {
    if (!open) return;
    setTo(""); setAmount(""); setStep("form"); setQuote(null); setPassword(""); setErr(null); setResult(null); setKey(null);
  }, [open]);
  useEffect(() => {
    if (key || sources.length === 0) return;
    const pick = (from && sources.find((s) => s.from.toLowerCase() === from.toLowerCase())) || sources.find((s) => s.amount > 0) || sources[0]!;
    setKey(pick.key);
  }, [sources, key, from]);
  useEffect(() => {
    setBlocked(null);
    if (!src) return;
    let live = true;
    backend.canWithdraw(src.chain, src.from).then((r) => { if (live) setBlocked(r.ok ? null : r.reason); }, () => {});
    return () => { live = false; };
  }, [src?.chain, src?.from, backend]); // eslint-disable-line react-hooks/exhaustive-deps

  const destCheck = src && to.trim() ? backend.checkDestination(src.chain, to.trim()) : null;
  const n = Number(amount);
  const amountBad = amount !== "" && !(Number.isFinite(n) && n > 0) ? "Enter an amount above zero." : src && Number.isFinite(n) && n > src.amount + 1e-12 ? `This wallet shows ${tokenAmount(src.amount, src.asset)}.` : null;
  const canReview = Boolean(src && !blocked && destCheck?.ok && amount !== "" && !amountBad && busy === null);

  const max = async () => {
    if (!src) return;
    setBusy("max"); setErr(null);
    try { setAmount(await backend.max({ chain: src.chain, asset: src.asset, from: src.from })); } catch (e) { setErr(say(e)); } finally { setBusy(null); }
  };
  const review = async (e: FormEvent) => {
    e.preventDefault();
    if (!canReview || !src) return;
    setBusy("quote"); setErr(null);
    try {
      setQuote(await backend.quote({ chain: src.chain, asset: src.asset, from: src.from, to: to.trim(), amount: amount.trim() }));
      setStep("review");
    } catch (e2) { setErr(say(e2)); } finally { setBusy(null); }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!src || !password || busy) return;
    setBusy("send"); setErr(null);
    try {
      const r = await backend.send({ chain: src.chain, asset: src.asset, from: src.from, to: to.trim(), amount: amount.trim() }, password);
      setResult(r); setPassword(""); setStep("done");
    } catch (e2) { setErr(say(e2)); } finally { setBusy(null); }
  };

  return (
    <Sheet open={open} title="Withdraw" onClose={onClose}>
      {step === "form" && (
        <form className="mny-form" onSubmit={review} autoComplete="off">
          <div className="mny-field">
            <span>From</span>
            {view === null && !error && <div className="mny-sub">Reading your wallets</div>}
            {error && <div className="mny-err">{error}</div>}
            {view && sources.length === 0 && <div className="mny-empty">No wallet is switched on for withdrawals yet. Add a key in Settings under Keys.</div>}
            <div className="mny-src" role="radiogroup" aria-label="Wallet and asset">
              {sources.map((s) => (
                <button key={s.key} type="button" role="radio" aria-checked={s.key === key} className={`mny-src-r${s.key === key ? " on" : ""}`} onClick={() => { setKey(s.key); setAmount(""); setErr(null); }}>
                  <span className="mny-src-l">
                    <span className="mny-src-n">{s.walletName} <span className="mny-faint">{s.label}</span></span>
                    <span className="mny-faint">{short(s.from)}</span>
                  </span>
                  <span className="num mny-src-a">{tokenAmount(s.amount, s.asset)}</span>
                </button>
              ))}
            </div>
          </div>
          {blocked && <div className="mny-err" role="alert">{blocked}</div>}
          {src && (
            <>
              <label className="mny-field">
                <span>To</span>
                <input
                  className="input"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  placeholder={src.chain === "solana" ? "Solana address" : src.chain === "hyperliquid" ? "0x address on Arbitrum" : `0x address on ${CHAIN_WORDS[src.chain]}`}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  name="withdraw-destination"
                  aria-invalid={destCheck ? !destCheck.ok : undefined}
                />
              </label>
              {destCheck && !destCheck.ok && <div className="mny-sub bad">{destCheck.reason}</div>}
              {src.chain === "hyperliquid" && <div className="mny-sub">Hyperliquid pays withdrawals out as USDC on Arbitrum.</div>}
              <label className="mny-field">
                <span>Amount</span>
                <div className="mny-amt">
                  <input className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} aria-label={`Amount in ${src.asset}`} />
                  <span className="mny-unit">{src.asset}</span>
                  <button type="button" className="btn small" onClick={max} disabled={busy !== null || Boolean(blocked)}>{busy === "max" ? "Reading" : "Max"}</button>
                </div>
              </label>
              {amountBad && <div className="mny-sub bad">{amountBad}</div>}
            </>
          )}
          {err && <div className="mny-err" role="alert">{err}</div>}
          <div className="mny-row-end">
            <button type="submit" className="btn primary" disabled={!canReview}>{busy === "quote" ? "Checking" : "Review"}</button>
          </div>
        </form>
      )}

      {step === "review" && quote && src && (
        <form className="mny-form" onSubmit={confirm}>
          <dl className="mny-dl">
            <div><dt>Network</dt><dd>{quote.network}</dd></div>
            <div><dt>From</dt><dd>{src.walletName} <span className="mny-faint">{short(src.from)}</span></dd></div>
            <div><dt>To</dt><dd className="mny-addr-v">{to.trim()}</dd></div>
            <div><dt>Amount</dt><dd className="num">{quote.amount.value} {quote.amount.unit}</dd></div>
            <div><dt>Fee</dt><dd><span className="num">{quote.fee.value} {quote.fee.unit}</span><span className="mny-faint mny-note">{quote.fee.note}</span></dd></div>
            {quote.extra && <div><dt>Also paid</dt><dd><span className="num">{quote.extra.value} {quote.extra.unit}</span><span className="mny-faint mny-note">{quote.extra.note}</span></dd></div>}
            <div className="mny-strong"><dt>You receive</dt><dd className="num">{quote.receive.value} {quote.receive.unit}</dd></div>
          </dl>
          {quote.notes.map((t) => <div key={t} className="mny-sub">{t}</div>)}
          <label className="mny-field">
            <span>Vault password</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </label>
          <div className="mny-sub">Your device signs this and sends it to {quote.network.startsWith("Hyperliquid") ? "Hyperliquid" : quote.network} itself. tome never sees it.</div>
          {err && <div className="mny-err" role="alert">{err}</div>}
          <div className="mny-row-end">
            <button type="button" className="btn" onClick={() => { setStep("form"); setErr(null); setPassword(""); }} disabled={busy !== null}>Back</button>
            <button type="submit" className="btn primary" disabled={!password || busy !== null}>{busy === "send" ? "Signing and sending" : "Confirm and send"}</button>
          </div>
        </form>
      )}

      {step === "done" && result && (
        <div className="mny-form">
          <div className="mny-ok"><span className="mny-dot good" aria-hidden="true" />{result.status}</div>
          {quote && <div className="mny-sub">{quote.receive.value} {quote.receive.unit} to {short(to.trim())}.</div>}
          <a className="mny-link" href={result.url} target="_blank" rel="noreferrer">{src?.chain === "hyperliquid" ? "View your Hyperliquid account" : "View the transaction"}</a>
          <div className="mny-row-end"><button type="button" className="btn primary" onClick={onClose}>Done</button></div>
        </div>
      )}
    </Sheet>
  );
}
