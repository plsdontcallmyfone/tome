"use client";
// Royalties: what your ideas earned, what you can claim on Solana, and the Hyperliquid bills you owe.
// Every figure comes from /api/royalties; nothing here is estimated.
import { useCallback, useEffect, useState } from "react";
import { api, usd } from "@/lib/api";
import "../royalties.css";

type Summary = {
  earned: { asset: string; status: string; amount: string; n: number }[];
  byIdea: { idea_id: string; title: string | null; asset: string; amount: string; payouts: number; max_level: number }[];
  claimable: { epoch_id: string; index: number; amount_lamports: string; payee_address: string; claimed_at: string | null; claim_after: string; epoch_tx: string; ready: boolean }[];
  bills: { id: string; amount_usdc: string; destination: string; due_at: string; status: string; paid_at: string | null; network: string; gain_usd: string; royalty_bps: number; attributed: string }[];
  paid: { asset: string; amount: string }[];
  history: { id: string; venue: string; asset: string; royalty: string; gain_usd: string; royalty_bps: number; attributed: string; settle_tx: string | null; created_at: string; dropped: number }[];
  ideaPoolAllowed: boolean;
};

const sol = (lamports: string | number) => `${(Number(lamports) / 1e9).toLocaleString("en-US", { maximumFractionDigits: 6 })} SOL`;
const amount = (asset: string, v: string) => (asset === "SOL" ? sol(v) : `${usd(Number(v))} USDC`);
const day = (s: string) => new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const pctOf = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const STATUS: Record<string, [string, string]> = {
  owed: ["Owed", "warn"], overdue: ["Overdue", "bad"], paid: ["Paid", "good"], void: ["Cancelled", ""],
  allocated: ["Ready to claim soon", "info"], claimed: ["Claimed", "good"],
};

// ---- wallets: the tome extension (or any wallet) signs; this page never holds a key

type SolWallet = { name: string; accounts: { address: string }[]; features: Record<string, any> };
/** Wallets that announce themselves through the Solana Wallet Standard. */
function solanaWallets(): SolWallet[] {
  const found: SolWallet[] = [];
  const api = { register: (...w: SolWallet[]) => { found.push(...w); return () => {}; } };
  const onRegister = (e: Event) => (e as CustomEvent).detail?.(api);
  window.addEventListener("wallet-standard:register-wallet", onRegister);
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  window.removeEventListener("wallet-standard:register-wallet", onRegister);
  return found.filter((w) => w.features?.["solana:signTransaction"]).sort((a, b) => Number(b.name === "tome") - Number(a.name === "tome"));
}
const b64ToBytes = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const bytesToB64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

export default function RoyaltiesPage() {
  const [data, setData] = useState<Summary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => api<Summary>("/api/royalties").then(setData).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const claim = async (c: Summary["claimable"][number]) => {
    setErr(null); setNote(null); setBusy(`claim-${c.epoch_id}-${c.index}`);
    try {
      const wallet = solanaWallets()[0];
      if (!wallet) throw new Error("No Solana wallet found in this browser. Install the tome extension to claim; the royalty stays yours until you do.");
      const { accounts } = await wallet.features["standard:connect"].connect();
      const account = (accounts as { address: string }[]).find((a) => a.address === c.payee_address);
      if (!account) throw new Error(`This royalty is paid to ${c.payee_address}. Switch your wallet to that account and try again.`);
      const built = await api<{ tx: string }>("/api/royalties/claim", { body: { epochId: Number(c.epoch_id), index: c.index } });
      const [signed] = await wallet.features["solana:signTransaction"].signTransaction({ account, transaction: b64ToBytes(built.tx), chain: "solana:devnet" });
      await api("/api/sol/submit", { body: { signedTx: bytesToB64(signed.signedTransaction) } });
      setNote(`Claimed ${sol(c.amount_lamports)}. It can take a minute to show as claimed here.`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const pay = async (b: Summary["bills"][number]) => {
    setErr(null); setNote(null); setBusy(`bill-${b.id}`);
    try {
      const w = (window as any).ethereum;
      if (!w) throw new Error("No browser wallet found. Install the tome extension to pay this bill from your Hyperliquid account.");
      const [address] = await w.request({ method: "eth_requestAccounts" });
      const start = await api<any>(`/api/royalties/bills/${b.id}/pay`, { body: {} });
      const signature = await w.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify({ domain: start.domain, types: start.types, primaryType: start.primaryType, message: start.message })] });
      const fin = await api<any>(`/api/royalties/bills/${b.id}/finish`, { body: { action: start.action, nonce: start.nonce, signature } });
      if (!fin.ok) throw new Error(`Hyperliquid refused the payment: ${JSON.stringify(fin.response?.response ?? fin.response)}`);
      setNote(`Paid ${usd(Number(b.amount_usdc))} USDC.`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const total = (asset: string, statuses: string[]) => data?.earned.filter((e) => e.asset === asset && statuses.includes(e.status)).reduce((s, e) => s + Number(e.amount), 0) ?? 0;
  const assets = [...new Set(data?.earned.map((e) => e.asset) ?? [])];
  const openBills = data?.bills.filter((b) => b.status === "owed" || b.status === "overdue") ?? [];
  const waiting = data?.claimable.filter((c) => !c.claimed_at) ?? [];

  return (
    <div className="page">
      <h1 className="h1">Royalties</h1>
      <p className="sub">When someone's agent or strategy profits from an idea you wrote, a share of that profit is yours. When yours profits from someone else's idea, you pay the same way.</p>
      {err && <p className="err" role="alert">{err}</p>}
      {note && <p className="roy-note" role="status">{note}</p>}
      {data && !data.ideaPoolAllowed && (
        <div className="card card-b roy-warn">You have an overdue royalty bill. Your agents cannot read other people's ideas until it is paid.</div>
      )}

      <div className="card">
        <div className="card-h"><span className="card-t">Earned from your ideas</span></div>
        {!data ? <div className="empty small">Loading</div> : assets.length === 0 ? (
          <div className="empty small">Nothing yet. Royalties start once an idea of yours is cited by a trade that closes in profit, and three of your ideas have resolved.</div>
        ) : (
          <div className="stats roy-stats">
            {assets.map((a) => (
              <div key={a}>
                <b>{amount(a, String(total(a, ["owed", "allocated", "claimed", "paid"])))}</b>
                <span>{a === "SOL" ? "Solana, all time" : "Hyperliquid, all time"}</span>
                <span className="faint"> {amount(a, String(total(a, ["claimed", "paid"])))} received</span>
              </div>
            ))}
          </div>
        )}
        {data && data.byIdea.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table className="tbl">
              <thead><tr><th>Idea</th><th className="r">Earned</th><th className="r hide-sm">Payouts</th></tr></thead>
              <tbody>
                {data.byIdea.map((i) => (
                  <tr key={`${i.idea_id}-${i.asset}`}>
                    <td><a href={`/ideas/${i.idea_id}`}>{i.title ?? "Untitled idea"}</a>{i.max_level > 0 && <span className="faint small"> also as a parent idea</span>}</td>
                    <td className="r">{amount(i.asset, i.amount)}</td>
                    <td className="r hide-sm">{i.payouts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-h"><span className="card-t">To claim on Solana</span><span className="faint small grow">devnet</span></div>
        {!data ? null : data.claimable.length === 0 ? (
          <div className="empty small">Nothing to claim. Solana royalties are grouped and posted on chain from time to time, then open for claiming after a short waiting period.</div>
        ) : data.claimable.map((c) => (
          <div key={`${c.epoch_id}-${c.index}`} className="strip-row roy-row">
            <span className="grow">
              <span className="roy-amt">{sol(c.amount_lamports)}</span>
              <span className="faint small"> to {c.payee_address.slice(0, 4)}...{c.payee_address.slice(-4)}, batch {c.epoch_id}</span>
            </span>
            {c.claimed_at ? <span className="chip good">Claimed</span>
              : c.ready ? <button className="btn small primary" disabled={busy !== null} onClick={() => claim(c)}>{busy === `claim-${c.epoch_id}-${c.index}` ? "Waiting for your wallet" : "Claim"}</button>
              : <span className="chip info">Opens {new Date(c.claim_after).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>}
            <a className="small muted" href={`https://explorer.solana.com/tx/${c.epoch_tx}?cluster=devnet`} target="_blank" rel="noreferrer">Proof</a>
          </div>
        ))}
        {waiting.length > 0 && <div className="card-b faint small">Claiming is a transaction you sign in your own wallet. You pay the network fee and a small one-time receipt deposit.</div>}
      </div>

      <div className="card">
        <div className="card-h"><span className="card-t">Bills you owe</span><span className="faint small grow">Hyperliquid</span>{openBills.length > 0 && <span className="chip warn">{openBills.length} open</span>}</div>
        {!data ? null : data.bills.length === 0 ? (
          <div className="empty small">No bills. On Hyperliquid, tome's trading key cannot move your funds, so royalties you owe arrive here as a bill you pay yourself.</div>
        ) : data.bills.map((b) => (
          <div key={b.id} className="strip-row roy-row">
            <span className="grow">
              <span className="roy-amt">{usd(Number(b.amount_usdc))} USDC</span>
              <span className="faint small"> {pctOf(b.royalty_bps)} of {usd(Number(b.gain_usd))} new profit, {pctOf(Number(b.attributed) * 10_000)} of it credited to ideas</span>
            </span>
            <span className="faint small">{b.status === "paid" && b.paid_at ? `paid ${day(b.paid_at)}` : `due ${day(b.due_at)}`}</span>
            {b.status === "owed" || b.status === "overdue"
              ? <button className="btn small primary" disabled={busy !== null} onClick={() => pay(b)}>{busy === `bill-${b.id}` ? "Waiting for your wallet" : "Pay"}</button>
              : <span className={`chip ${STATUS[b.status]?.[1] ?? ""}`}>{STATUS[b.status]?.[0] ?? b.status}</span>}
            {b.status === "overdue" && <span className="chip bad">Overdue</span>}
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-h"><span className="card-t">What your trading paid</span></div>
        {!data ? null : data.history.length === 0 ? (
          <div className="empty small">No royalty passes yet. One runs after your live positions close; practice trades never pay.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="tbl">
              <thead><tr><th>When</th><th>Where</th><th className="r">Royalty</th><th className="r hide-sm">Credited to ideas</th><th className="r hide-sm">Citations dropped</th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td>{day(h.created_at)}</td>
                    <td>{h.venue === "solana" ? "Solana" : "Hyperliquid"}{h.settle_tx && h.settle_tx !== "recovered" && <> <a className="small muted" href={`https://explorer.solana.com/tx/${h.settle_tx}?cluster=devnet`} target="_blank" rel="noreferrer">tx</a></>}</td>
                    <td className="r">{amount(h.asset, h.royalty)}</td>
                    <td className="r hide-sm">{pctOf(Number(h.attributed) * 10_000)}</td>
                    <td className="r hide-sm">{h.dropped}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
