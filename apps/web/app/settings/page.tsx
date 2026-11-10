"use client";
import { useEffect, useState } from "react";
import { api, usd } from "@/lib/api";
import { AccountLimits } from "@/components/account-limits";

export default function SettingsPage() {
  const [me, setMe] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [model, setModel] = useState<any>(null);
  const load = () => api("/api/me").then(setMe).catch((e) => setErr(e.message));
  useEffect(() => { load(); api("/api/model").then(setModel).catch(() => {}); }, []);

  const toggle = async () => {
    const next = !me.user.training_opt_in;
    await api("/api/me/training", { body: { optIn: next } });
    load();
  };

  const hl = me?.hyperliquid;
  const sol = me?.solana;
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
          <div className="card-h"><span className="card-t grow">Trading accounts</span><a className="btn small" href="/keys" style={{ textDecoration: "none" }}>Open Keys</a></div>
          <div className="setting">
            <div className="grow">
              <div style={{ fontWeight: 500 }}>Hyperliquid <span className="faint small">{hl?.network ?? ""}</span></div>
              <div className="muted small">{hl?.ready ? <>{hl.key?.label ? `${hl.key.label}, ` : ""}account {hl.address.slice(0, 6)}...{hl.address.slice(-4)}, balance {hl.accountValueUsd === null ? "unknown (Hyperliquid unreachable)" : usd(hl.accountValueUsd)}</> : (hl?.why ?? "")}</div>
            </div>
            {me && (hl?.ready ? <span className="chip good">Ready to trade</span> : hl?.connected ? <span className="chip warn">Key is off</span> : <span className="chip">No key</span>)}
          </div>
          <div className="setting">
            <div className="grow">
              <div style={{ fontWeight: 500 }}>Solana <span className="faint small">{sol?.network ?? ""}</span></div>
              <div className="muted small">{sol?.ready ? <>{sol.key?.label ? `${sol.key.label}, ` : ""}{sol.key ? `wallet ${sol.owner.slice(0, 4)}...${sol.owner.slice(-4)}, ${sol.balanceSol.toFixed(4)} SOL` : "vault ready"}</> : (sol?.why ?? "")}</div>
            </div>
            {me && (sol?.ready ? <span className="chip good">Ready to trade</span> : sol?.connected ? <span className="chip warn">Not ready</span> : <span className="chip">No key</span>)}
          </div>
          <div className="card-b muted small" style={{ borderTop: "1px solid var(--line-soft)" }}>
            tome trades with keys you import on the Keys page, and asks you before every trade. Each key has its own on and off switch there.
          </div>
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
