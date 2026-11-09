"use client";
// Account limits, stop everything, and Telegram notices. Every number comes from /api/limits or
// /api/notify/telegram; a limit that is not set says so instead of showing a made-up value.
import { useEffect, useState } from "react";
import { HoldButton } from "@tome/ui-chat";
import { api, usd } from "@/lib/api";

type Three = { dailyLossUsd: number | null; maxExposureUsd: number | null; maxRunningStrategies: number | null };
type Day = { realisedUsd: number; unrealisedUsd: number; totalUsd: number; exposureUsd: number; open: number; unpriced: number };
type LimitsView = { limits: Three; yours: Three; defaults: Three; today: { practice: Day; live: Day; runningStrategies: number } };
type Telegram = { configured: boolean; linked: boolean; name: string | null; bot: string | null; muted: string[]; kinds: string[]; why?: string };

const FIELDS: { key: keyof Three; label: string; help: string; money: boolean }[] = [
  { key: "dailyLossUsd", label: "Daily loss limit", help: "When your account is down this much in a day (closed and open trades together), tome stops and closes everything in that mode. Practice and live are counted apart.", money: true },
  { key: "maxExposureUsd", label: "Most in open positions", help: "The total value of open positions. A new trade that would go past it is not placed.", money: true },
  { key: "maxRunningStrategies", label: "Strategies running at once", help: "Starting one more than this is refused.", money: false },
];
const KIND_LABEL: Record<string, string> = { trade: "Trades", alert: "Alerts", exit: "Stops and targets", rejected: "Trades not placed", limit: "Limits reached", kill: "Everything stopped", coach: "Coach", error: "Errors" };

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${usd(Math.abs(n))}`;
const shown = (v: number | null, money: boolean) => (v === null ? "no limit" : money ? usd(v) : String(v));

function DayLine({ label, d, limit }: { label: string; d: Day; limit: number | null }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className={d.totalUsd > 0 ? "pos" : d.totalUsd < 0 ? "neg" : undefined}>{signed(d.totalUsd)}</span> today
        {limit !== null ? `, limit ${usd(limit)}` : ""}; {d.open} open{d.open ? `, ${usd(d.exposureUsd)} in positions` : ""}
        {d.unpriced ? `; ${d.unpriced} could not be priced right now` : ""}
      </dd>
    </>
  );
}

export function AccountLimits() {
  const [v, setV] = useState<LimitsView | null>(null);
  const [form, setForm] = useState<Record<keyof Three, string>>({ dailyLossUsd: "", maxExposureUsd: "", maxRunningStrategies: "" });
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [killed, setKilled] = useState<any>(null);

  const take = (x: LimitsView) => {
    setV(x);
    setForm({ dailyLossUsd: x.yours.dailyLossUsd?.toString() ?? "", maxExposureUsd: x.yours.maxExposureUsd?.toString() ?? "", maxRunningStrategies: x.yours.maxRunningStrategies?.toString() ?? "" });
  };
  const load = () => api<LimitsView>("/api/limits").then(take).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const save = async () => {
    setErr(null); setSaved(false);
    const body: Record<string, number | null> = {};
    for (const f of FIELDS) {
      const raw = form[f.key].trim();
      if (raw === "") { body[f.key] = null; continue; }
      const n = Number(raw);
      if (!(n > 0) || (!f.money && !Number.isInteger(n))) return setErr(`${f.label}: enter ${f.money ? "an amount above zero" : "a whole number above zero"}, or leave it empty.`);
      body[f.key] = n;
    }
    setBusy(true);
    try { take(await api<LimitsView>("/api/limits", { body })); setSaved(true); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const kill = async () => {
    setErr(null);
    try { setKilled(await api("/api/kill", { body: {} })); load(); }
    catch (e) { setErr((e as Error).message); }
  };

  return (
    <>
      <div className="card">
        <div className="card-h"><span className="card-t grow">Account limits</span>{v && <span className="faint small">{v.today.runningStrategies} running</span>}</div>
        {v && (
          <dl className="kv card-b" style={{ borderBottom: "1px solid var(--line-soft)" }}>
            <DayLine label="Practice" d={v.today.practice} limit={v.limits.dailyLossUsd} />
            <DayLine label="Live" d={v.today.live} limit={v.limits.dailyLossUsd} />
          </dl>
        )}
        {FIELDS.map((f) => (
          <div key={f.key} className="setting limit-row">
            <label className="grow" htmlFor={`limit-${f.key}`}>
              <div style={{ fontWeight: 500 }}>{f.label}</div>
              <div className="muted small">{f.help}</div>
            </label>
            <div className="limit-in">
              {f.money && <span className="faint" aria-hidden>$</span>}
              <input id={`limit-${f.key}`} className="input num" inputMode={f.money ? "decimal" : "numeric"} value={form[f.key]} disabled={!v}
                placeholder={v ? (v.defaults[f.key] === null ? "no limit" : String(v.defaults[f.key])) : ""}
                onChange={(e) => { setSaved(false); setForm({ ...form, [f.key]: e.target.value }); }} />
            </div>
          </div>
        ))}
        <div className="actions-row">
          <button className="btn primary" onClick={save} disabled={!v || busy}>Save limits</button>
          {saved && v && <span className="faint small">Saved. In force: {FIELDS.map((f) => `${f.label.toLowerCase()} ${shown(v.limits[f.key], f.money)}`).join(", ")}.</span>}
          {err && <span className="err" role="alert">{err}</span>}
        </div>
      </div>

      <div className="card">
        <div className="card-h"><span className="card-t">Stop everything</span></div>
        <div className="card-b stack">
          <p className="muted small" style={{ margin: 0 }}>Stops every running strategy and agent and closes every open position, practice and live, on Hyperliquid and Solana. Your money stays in your own accounts.</p>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <HoldButton onHold={kill}>Hold to stop everything</HoldButton>
          </div>
          {killed && (
            <div className="stack" style={{ gap: 6 }} role="status">
              <div>{killed.detail}</div>
              {killed.closed?.map((n: string, i: number) => <div key={i} className="muted small">{n}</div>)}
              {killed.solana?.summary && <div className="muted small">tome has stopped trading from your Solana vault. To also pause the vault on chain, sign this in your wallet: {killed.solana.summary}</div>}
              {killed.solana?.error && <div className="muted small">Your Solana vault could not be prepared for a pause: {killed.solana.error}</div>}
            </div>
          )}
        </div>
      </div>

      <TelegramCard />
    </>
  );
}

function TelegramCard() {
  const [t, setT] = useState<Telegram | null>(null);
  const [link, setLink] = useState<{ code: string; say: string; url: string | null; expiresAt: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<Telegram>("/api/notify/telegram").then((x) => { setT(x); if (x.linked) setLink(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  // while a code is showing, check whether the chat got linked
  useEffect(() => {
    if (!link) return;
    const i = setInterval(load, 4000);
    return () => clearInterval(i);
  }, [link]);

  const start = async () => { setErr(null); try { setLink(await api("/api/notify/telegram/link", { body: {} })); } catch (e) { setErr((e as Error).message); } };
  const unlink = async () => { setErr(null); try { setT({ ...(await api<Telegram>("/api/notify/telegram/unlink", { body: {} })), kinds: t?.kinds ?? [] }); } catch (e) { setErr((e as Error).message); } };
  const toggle = async (kind: string) => {
    if (!t) return;
    const muted = t.muted.includes(kind) ? t.muted.filter((k) => k !== kind) : [...t.muted, kind];
    setT({ ...t, muted });
    try { await api("/api/notify/settings", { body: { muted } }); } catch (e) { setErr((e as Error).message); load(); }
  };

  return (
    <div className="card">
      <div className="card-h">
        <span className="card-t grow">Telegram notices</span>
        {t && (!t.configured ? <span className="chip">Not set up</span> : t.linked ? <span className="chip good">Linked</span> : <span className="chip">Not linked</span>)}
      </div>
      <div className="card-b stack">
        {t && !t.configured && <p className="muted small" style={{ margin: 0 }}>{t.why} Notices still show in the app.</p>}
        {t?.configured && !t.linked && !link && (
          <>
            <p className="muted small" style={{ margin: 0 }}>Get trades, stops, limits and coach notices in a Telegram chat with the tome bot.</p>
            <div className="row"><button className="btn primary" onClick={start}>Link Telegram</button></div>
          </>
        )}
        {link && !t?.linked && (
          <div className="stack" style={{ gap: 6 }}>
            <div>{link.say}</div>
            {link.url && <a className="small" href={link.url} target="_blank" rel="noreferrer">Open the bot in Telegram</a>}
            <div className="faint small">The code works once, until {new Date(link.expiresAt).toLocaleTimeString()}. This page updates when the chat is linked.</div>
          </div>
        )}
        {t?.linked && (
          <>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <span className="grow">Sending to {t.name ?? "your chat"}{t.bot ? ` from @${t.bot}` : ""}.</span>
              <button className="btn small" onClick={unlink}>Unlink</button>
            </div>
            <fieldset className="mute">
              <legend className="muted small">Send to Telegram</legend>
              {t.kinds.map((k) => (
                <label key={k} className="mute-row">
                  <input type="checkbox" checked={!t.muted.includes(k)} onChange={() => toggle(k)} />
                  <span>{KIND_LABEL[k] ?? k}</span>
                </label>
              ))}
            </fieldset>
            <div className="faint small">The list in the app always keeps everything.</div>
          </>
        )}
        {err && <span className="err" role="alert">{err}</span>}
      </div>
    </div>
  );
}
