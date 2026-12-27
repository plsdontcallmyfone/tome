// Deposit (plan Part 2): the person sends money to their own addresses, and everything those wallets hold counts as
// one balance (GET /api/trade-mode). Two addresses, each with a copy button and a QR code drawn here (the `qrcode`
// package, no outside service). Perp trading needs USDC inside Hyperliquid, so for every wallet holding USDC on a chain
// the move supports, the sheet offers to move it there: by Circle CCTP from Arbitrum, Base or Ethereum (approve, then
// the burn, credited to this same address on Hyperliquid), or by the legacy Bridge2 from Arbitrum when the server's
// hl.deposit_route says so. Signed and sent by this device; the fee and the time shown come from the backend's quote.
import { type FormEvent, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { Sheet, dollars, say, tokenAmount, useLiveBalances, type MoneyBackend, type MoneyEvmChain, type MoneyMoveQuote, type MoneyResult } from "./money";

const CHAIN_NAME: Record<MoneyEvmChain, string> = { arbitrum: "Arbitrum", base: "Base", ethereum: "Ethereum" };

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

function MoveToHl({ backend, chain, from, usdc, onDone }: { backend: MoneyBackend; chain: MoneyEvmChain; from: string; usdc: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [password, setPassword] = useState("");
  const [route, setRoute] = useState<"cctp" | "bridge2" | null>(null);
  const [min, setMin] = useState<number | null>(null);
  const [quote, setQuote] = useState<MoneyMoveQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<(MoneyResult & { approval?: MoneyResult }) | null>(null);
  const name = CHAIN_NAME[chain];
  useEffect(() => {
    backend.config().then(
      (c) => { setRoute(c.hyperliquid.depositRoute === "bridge2" ? "bridge2" : "cctp"); setMin(c.hyperliquid.minDepositUsdc); },
      () => { setRoute(null); setMin(null); },
    );
  }, [backend]);
  // whole cents down, so the prefilled amount is never above what the wallet holds
  const all = (Math.floor(usdc * 100) / 100).toFixed(2);
  const n = Number(amount);
  const tooSmall = route === "bridge2" && min !== null && Number.isFinite(n) && amount !== "" && n < min;
  const tooBig = Number.isFinite(n) && n > usdc;
  const valid = n > 0 && !tooSmall && !tooBig;
  // the fee, network fee and time, from a fresh quote of what would be signed (nothing is signed here)
  useEffect(() => {
    if (!open || !valid || !backend.quoteMove) { setQuote(null); setQuoteErr(null); return; }
    let live = true;
    const t = setTimeout(() => {
      backend.quoteMove!({ chain, from, amount: amount.trim() }).then(
        (q) => { if (live) { setQuote(q); setQuoteErr(null); } },
        (e) => { if (live) { setQuote(null); setQuoteErr(say(e)); } },
      );
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [open, valid, amount, chain, from, backend]);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !password || !valid) return;
    setBusy(true); setErr(null);
    try {
      const r = await backend.moveToHyperliquid({ chain, from, amount: amount.trim(), password });
      setDone(r); setPassword(""); onDone();
    } catch (e2) {
      setErr(say(e2));
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <section className="mny-move col" data-move-chain={chain}>
        <div className="mny-ok"><span className="mny-dot good" aria-hidden="true" />
          {route === "bridge2"
            ? "Sent to Hyperliquid's bridge. It shows up in your Hyperliquid balance in about a minute."
            : `Sent from ${name}. Circle moves it to this same address on Hyperliquid${quote?.etaSecs ? `; its average for a fast transfer from ${name} is about ${quote.etaSecs} seconds` : ""}.`}
        </div>
        {done.approval && <a className="mny-link" href={done.approval.url} target="_blank" rel="noreferrer">View the approval</a>}
        <a className="mny-link" href={done.url} target="_blank" rel="noreferrer">View the transaction</a>
      </section>
    );
  }
  if (!open) {
    return (
      <section className="mny-move" data-move-chain={chain}>
        <div className="mny-move-b">
          <div className="mny-addr-t">Move {dollars(usdc)} to Hyperliquid</div>
          <div className="mny-sub">Perps trade from USDC inside Hyperliquid. Your {name} wallet holds {tokenAmount(usdc, "USDC")}.</div>
        </div>
        <button type="button" className="btn primary" onClick={() => { setOpen(true); setAmount(all); }}>Move</button>
      </section>
    );
  }
  return (
    <form className="mny-move col" onSubmit={go} data-move-chain={chain}>
      <div className="mny-addr-t">Move USDC from {name} to Hyperliquid</div>
      <label className="mny-field">
        <span>Amount</span>
        <div className="mny-amt">
          <input className="input num" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Amount in USDC" />
          <span className="mny-unit">USDC</span>
          <button type="button" className="btn small" onClick={() => setAmount(all)}>Max</button>
        </div>
      </label>
      {route === "bridge2" && min !== null && <div className={`mny-sub${tooSmall ? " bad" : ""}`}>Hyperliquid credits deposits of {min} USDC or more. A smaller one is lost.</div>}
      {tooBig && <div className="mny-sub bad">That is more than the {tokenAmount(usdc, "USDC")} in your {name} wallet.</div>}
      {quote && (
        <dl className="mny-dl" data-move-quote={quote.step}>
          <div><dt>Fee</dt><dd><span className="num" data-fee={quote.fee.value}>{tokenAmount(quote.fee.value, quote.fee.unit)}</span><span className="mny-sub mny-note">{quote.fee.note}</span></dd></div>
          {quote.extra && <div><dt>Network</dt><dd><span className="num">{tokenAmount(quote.extra.value, quote.extra.unit)}</span><span className="mny-sub mny-note">{quote.extra.note}</span></dd></div>}
          <div className="mny-strong"><dt>You get</dt><dd><span className="num" data-receive={quote.receive.value}>{route === "bridge2" ? "" : "At least "}{tokenAmount(quote.receive.value, quote.receive.unit)}</span><span className="mny-sub mny-note">on Hyperliquid, at this same address</span></dd></div>
          {quote.etaSecs !== null && <div><dt>Time</dt><dd><span data-eta={quote.etaSecs}>About {quote.etaSecs} seconds</span><span className="mny-sub mny-note">Circle's average for a fast transfer from {name}</span></dd></div>}
        </dl>
      )}
      {quote?.notes.map((t) => <div key={t} className="mny-sub">{t}</div>)}
      {quoteErr && <div className="mny-sub bad">{quoteErr}</div>}
      {!quote && !quoteErr && <div className="mny-sub">{name} charges a small network fee in ETH, so the wallet needs a little ETH too.</div>}
      <label className="mny-field">
        <span>Vault password</span>
        <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {err && <div className="mny-err" role="alert">{err}</div>}
      <div className="mny-row-end">
        <button type="button" className="btn" onClick={() => { setOpen(false); setErr(null); setPassword(""); }}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy || !password || !valid}>{busy ? (quote?.step === "approve" ? "Approving, then moving" : "Signing and sending") : "Sign and move"}</button>
      </div>
    </form>
  );
}

export function DepositSheet({ open, onClose, evmAddress, solAddress, backend }: DepositSheetProps) {
  const { view, error, rise, reload } = useLiveBalances(open);
  const [chains, setChains] = useState<MoneyEvmChain[]>([]);
  useEffect(() => {
    if (!open || !backend) return;
    let live = true;
    (backend.moveChains ? backend.moveChains() : Promise.resolve<MoneyEvmChain[]>(["arbitrum"])).then(
      (c) => { if (live) setChains(c); },
      () => { if (live) setChains([]); },
    );
    return () => { live = false; };
  }, [open, backend]);
  // every wallet of this user holding USDC on a chain the move starts from
  const movable = useMemo(() => {
    const out: { chain: MoneyEvmChain; from: string; usdc: number }[] = [];
    for (const chain of chains) {
      const w = view?.balances.find((b) => b.venue === "evm" && b.network === chain && (!evmAddress || b.address.toLowerCase() === evmAddress.toLowerCase()));
      const usdc = w?.lines.find((l) => l.unit === "USDC")?.amount ?? 0;
      if (w && usdc > 0) out.push({ chain, from: w.address, usdc });
    }
    return out;
  }, [view, evmAddress, chains]);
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
      {backend && movable.map((m) => <MoveToHl key={m.chain} backend={backend} chain={m.chain} from={m.from} usdc={m.usdc} onDone={reload} />)}
    </Sheet>
  );
}
