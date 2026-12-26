// Deposit (plan Part 2): the person sends money to their own addresses, and everything those wallets hold counts as
// one balance (GET /api/trade-mode). Two addresses, each with a copy button and a QR code drawn here (the `qrcode`
// package, no outside service). Perp trading needs USDC inside Hyperliquid, so when the Arbitrum wallet holds USDC
// the sheet offers to move it there (an ERC20 transfer to Hyperliquid's Bridge2, signed and sent by this device).
import { type FormEvent, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { Sheet, dollars, say, tokenAmount, useLiveBalances, type MoneyBackend, type MoneyResult } from "./money";

export interface DepositSheetProps {
  open: boolean;
  onClose: () => void;
  /** the user's EVM address (Hyperliquid, Arbitrum, Base, Ethereum), from the vault or the registered keys */
  evmAddress: string | null;
  /** the user's Solana address */
  solAddress: string | null;
  /** the vault's withdrawer; without one the Move to Hyperliquid offer is not shown */
  backend?: MoneyBackend | null;
}

function Qr({ text }: { text: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toString(text, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#141414", light: "#ffffff" } })
      .then((svg) => { if (live) setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`); })
      .catch(() => { if (live) setSrc(null); });
    return () => { live = false; };
  }, [text]);
  return <div className="mny-qr">{src ? <img src={src} alt={`QR code of ${text}`} width={112} height={112} /> : null}</div>;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1600); return () => clearTimeout(t); }, [done]);
  return (
    <button type="button" className="btn small" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setDone(true), () => setDone(false)); }}>
      {done ? "Copied" : "Copy address"}
    </button>
  );
}

function AddressBlock({ title, note, address }: { title: string; note: string; address: string }) {
  return (
    <section className="mny-addr">
      <Qr text={address} />
      <div className="mny-addr-b">
        <div className="mny-addr-t">{title}</div>
        <div className="mny-sub">{note}</div>
        <div className="mny-addr-v" data-address={address}>{address}</div>
        <div><CopyButton text={address} /></div>
      </div>
    </section>
  );
}

function MoveToHl({ backend, from, usdc, onDone }: { backend: MoneyBackend; from: string; usdc: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [password, setPassword] = useState("");
  const [min, setMin] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<MoneyResult | null>(null);
  useEffect(() => { backend.config().then((c) => setMin(c.hyperliquid.minDepositUsdc), () => setMin(null)); }, [backend]);
  // whole cents down, so the prefilled amount is never above what the wallet holds
  const all = (Math.floor(usdc * 100) / 100).toFixed(2);
  const n = Number(amount);
  const tooSmall = min !== null && Number.isFinite(n) && amount !== "" && n < min;
  const tooBig = Number.isFinite(n) && n > usdc;
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !password || tooSmall || tooBig || !(n > 0)) return;
    setBusy(true); setErr(null);
    try {
      const r = await backend.moveToHyperliquid({ from, amount: amount.trim(), password });
      setDone(r); setPassword(""); onDone();
    } catch (e2) {
      setErr(say(e2));
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <section className="mny-move">
        <div className="mny-ok"><span className="mny-dot good" aria-hidden="true" />Sent to Hyperliquid's bridge. It shows up in your Hyperliquid balance in about a minute.</div>
        <a className="mny-link" href={done.url} target="_blank" rel="noreferrer">View the transaction</a>
      </section>
    );
  }
  if (!open) {
    return (
      <section className="mny-move">
        <div className="mny-move-b">
          <div className="mny-addr-t">Move {dollars(usdc)} to Hyperliquid for trading</div>
          <div className="mny-sub">Perps trade from USDC inside Hyperliquid. Your Arbitrum wallet holds {tokenAmount(usdc, "USDC")}.</div>
        </div>
        <button type="button" className="btn primary" onClick={() => { setOpen(true); setAmount(all); }}>Move</button>
      </section>
    );
  }
  return (
    <form className="mny-move col" onSubmit={go}>
      <div className="mny-addr-t">Move USDC from Arbitrum to Hyperliquid</div>
      <label className="mny-field">
        <span>Amount</span>
        <div className="mny-amt">
          <input className="input num" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Amount in USDC" />
          <span className="mny-unit">USDC</span>
          <button type="button" className="btn small" onClick={() => setAmount(all)}>Max</button>
        </div>
      </label>
      {min !== null && <div className={`mny-sub${tooSmall ? " bad" : ""}`}>Hyperliquid credits deposits of {min} USDC or more. A smaller one is lost.</div>}
      {tooBig && <div className="mny-sub bad">That is more than the {tokenAmount(usdc, "USDC")} in your Arbitrum wallet.</div>}
      <div className="mny-sub">Arbitrum charges a small network fee in ETH, so the wallet needs a little ETH too.</div>
      <label className="mny-field">
        <span>Vault password</span>
        <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {err && <div className="mny-err" role="alert">{err}</div>}
      <div className="mny-row-end">
        <button type="button" className="btn" onClick={() => { setOpen(false); setErr(null); setPassword(""); }}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy || !password || tooSmall || tooBig || !(n > 0)}>{busy ? "Signing and sending" : "Sign and move"}</button>
      </div>
    </form>
  );
}

export function DepositSheet({ open, onClose, evmAddress, solAddress, backend }: DepositSheetProps) {
  const { view, error, rise, reload } = useLiveBalances(open);
  const arb = useMemo(() => {
    const w = view?.balances.find((b) => b.venue === "evm" && b.network === "arbitrum" && (!evmAddress || b.address.toLowerCase() === evmAddress.toLowerCase()));
    const usdc = w?.lines.find((l) => l.unit === "USDC")?.amount ?? 0;
    return w && usdc > 0 ? { from: w.address, usdc } : null;
  }, [view, evmAddress]);
  const total = view?.totalUsd;
  return (
    <Sheet open={open} title="Deposit" onClose={onClose}>
      <div className="mny-total">
        <div className="mny-sub">Balance across your wallets</div>
        {view === null && !error ? (
          <div className="mny-big mny-wait">Reading your wallets</div>
        ) : typeof total === "number" ? (
          <div className="mny-big num" data-total={total}>{dollars(total)}</div>
        ) : (
          <div className="mny-big mny-wait">{error ?? (view && view.balances.length === 0 ? "No wallet switched on yet" : "One of your wallets could not be read right now")}</div>
        )}
        {rise !== null && <div className="mny-ok" role="status"><span className="mny-dot good" aria-hidden="true" />{dollars(rise)} arrived</div>}
        <div className="mny-sub">Checked every 10 seconds while this is open.</div>
      </div>
      <p className="mny-intro">Send to your own addresses below. Whatever they hold counts toward this one balance.</p>
      {evmAddress && <AddressBlock title="Hyperliquid, Arbitrum, Base, Ethereum" note="Send USDC or ETH on any of these networks" address={evmAddress} />}
      {solAddress && <AddressBlock title="Solana" note="Send USDC or SOL" address={solAddress} />}
      {!evmAddress && !solAddress && <div className="mny-empty">This device holds no wallet for this account yet. Add one in Settings under Keys, then come back here.</div>}
      {arb && backend && <MoveToHl backend={backend} from={arb.from} usdc={arb.usdc} onDone={reload} />}
    </Sheet>
  );
}
