"use client";
import { useEffect, useState } from "react";
import { api, usd } from "@/lib/api";
import { AccountLimits } from "@/components/account-limits";

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<any> };
const eth = (): Eip1193 | undefined => (window as any).ethereum;

export default function SettingsPage() {
  const [me, setMe] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [model, setModel] = useState<any>(null);
  const load = () => api("/api/me").then(setMe).catch((e) => setErr(e.message));
  useEffect(() => { load(); api("/api/model").then(setModel).catch(() => {}); }, []);

  const toggle = async () => {
    const next = !me.user.training_opt_in;
    await api("/api/me/training", { body: { optIn: next } });
    load();
  };

  // Connect with the browser wallet (the tome extension or any EIP-1193 wallet). It signs two
  // messages once: approve the tome trading key, and approve the builder fee. tome never gets
  // this wallet's key, and the trading key it does get cannot withdraw.
  const connect = async () => {
    setErr(null);
    try {
      const w = eth();
      if (!w) throw new Error("No browser wallet found. Install the tome extension, or sign in with Google to use an embedded wallet.");
      setStep("Choose an account in your wallet");
      const [address] = await w.request({ method: "eth_requestAccounts" });
      const start = await api("/api/hl/connect", { body: { address } });
      setStep("Sign 1 of 2: allow the tome trading key");
      const s1 = await w.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(start.approveAgent)] });
      setStep("Sign 2 of 2: allow the tome fee");
      const s2 = await w.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(start.approveBuilderFee)] });
      setStep("Sending to Hyperliquid");
      const fin = await api("/api/hl/connect/finish", { body: { approveAgent: { action: start.approveAgent.action, nonce: start.approveAgent.nonce, signature: s1 }, approveBuilderFee: { action: start.approveBuilderFee.action, nonce: start.approveBuilderFee.nonce, signature: s2 } } });
      if (!fin.ok) throw new Error(`${fin.step} was refused: ${JSON.stringify(fin.response?.response ?? fin.response)}`);
      setStep(null);
      load();
    } catch (e) {
      setStep(null);
      setErr((e as Error).message);
    }
  };

  const hl = me?.hyperliquid;
  return (
    <div className="page">
      <h1 className="h1">Settings</h1>
      <p className="sub">Your data, your accounts, your limits.</p>
      {err && <p className="err">{err}</p>}
      <div className="stack">
        <AccountLimits />
        <div className="card">
          <div className="card-h"><span className="card-t">Training data</span></div>
          <div className="setting">
            <div className="grow">
              <div style={{ fontWeight: 600 }}>Use my chats for training</div>
              <div className="muted small">Your ideas get scored and other people's agents can trade on them. When one makes money from your idea, you get a share of that profit. You pick public or private for every idea; raw chats are never shown.</div>
            </div>
            <button className="switch" role="switch" aria-checked={Boolean(me?.user?.training_opt_in)} aria-label="Use my chats for training" onClick={toggle} disabled={!me} />
          </div>
          <div className="card-b muted small" style={{ borderTop: "1px solid var(--line-soft)" }}>
            When it is on, chats you start from then on are read after each reply to pull out the trade ideas you state. Ideas start private. The judges see only the idea, never your chat. Figures you never mentioned are removed. Your scored ideas and their results are what tome-1 learns from.
          </div>
        </div>
        {model && (
          <div className="card">
            <div className="card-h"><span className="card-t grow">Model</span><span className="chip info">{model.version}</span></div>
            <dl className="kv card-b">
              <dt>Reasoning</dt><dd>{model.core}</dd>
              <dt>Judges</dt><dd>{model.judges.join(", ")}</dd>
              <dt>Idea scorer</dt><dd>{model.scorer.fitted ? `${model.scorer.version}, fitted on results` : `starting weights until ${model.scorer.minResolvedToFit} ideas resolve`}</dd>
              <dt>Event history</dt><dd>{model.betas.length ? model.betas.map((b: any) => `${b.catalystType.replace(/_/g, " ")} (up to ${b.maxN} events)`).join(", ") : "none yet"}</dd>
              <dt>Idea memory</dt><dd>{model.embed}, runs on tome's server</dd>
              <dt>Build</dt><dd>{model.hash}</dd>
            </dl>
          </div>
        )}
        <div className="card">
          <div className="card-h"><span className="card-t">Hyperliquid</span><span className="faint small grow">{hl?.network ?? ""}</span>{hl?.ready ? <span className="chip good">Ready to trade</span> : hl?.connected ? <span className="chip warn">Needs approval</span> : <span className="chip">Not connected</span>}</div>
          <div className="card-b stack">
            {hl?.connected && (
              <dl className="kv">
                <dt>Account</dt><dd>{hl.address}</dd>
                <dt>Balance</dt><dd>{hl.accountValueUsd === null ? "unknown, venue unreachable" : usd(hl.accountValueUsd)}</dd>
                <dt>tome trading key</dt><dd>{hl.agent ? `${hl.agent.slice(0, 8)}...${hl.agent.slice(-6)}` : "none"}{hl.agentValidUntil ? `, valid until ${new Date(hl.agentValidUntil).toLocaleDateString()}` : ", not approved yet"}</dd>
                <dt>Fee approved</dt><dd>{hl.builderFee ?? "no"}</dd>
              </dl>
            )}
            <p className="muted small" style={{ margin: 0 }}>tome gets a key that can place and cancel orders for you. It cannot withdraw or send your money anywhere. You sign two approvals once from your own wallet.</p>
            <div className="row">
              <button className="btn primary" onClick={connect} disabled={Boolean(step)}>{hl?.ready ? "Reconnect" : "Connect Hyperliquid"}</button>
              {step && <span className="status">{step}</span>}
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><span className="card-t">Solana</span>{me?.solana?.connected ? <span className={`chip ${me.solana.ready ? "good" : "warn"}`}>{me.solana.ready ? "Vault ready" : "Vault not ready"}</span> : <span className="chip">No vault yet</span>}</div>
          <div className="card-b muted small">Solana spot trading runs through a vault you own on devnet: tome's key can only swap inside the limits you set, and you can always withdraw. {me?.solana?.connected ? (me.solana.ready ? "" : me.solana.why) : "Opening a vault from this page is not built yet; the server side is ready."}</div>
        </div>
        {me?.user?.is_admin && (
          <div className="card">
            <div className="card-h"><span className="card-t">Admin</span><span className="grow" /><a className="btn small" href="/admin">Open</a></div>
            <div className="card-b muted small">Fees, limits and thresholds, model usage, and service health.</div>
          </div>
        )}
      </div>
    </div>
  );
}
