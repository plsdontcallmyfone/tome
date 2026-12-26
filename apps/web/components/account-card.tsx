"use client";
// Settings > Account: the username (shown on the rewards leaderboard) and Connect X.
// Username: GET/POST /api/me/username, availability checked live with /api/me/username/check.
// X: linked through Privy in the browser (linkTwitter); the server then reads the X account from Privy itself
// (POST /api/me/x/link) and never takes a handle from here. "Show my X on the leaderboard" is off by default.
import { useEffect, useRef, useState } from "react";
import { useLinkAccount, usePrivy } from "@privy-io/react-auth";
import { api } from "@/lib/api";
import { usePrivyOn } from "@/components/privy-on";

type Me = { username: string | null; min: number; max: number; nextChangeAt: string | null };
type X = { configured: boolean; linked: boolean; username: string | null; public: boolean };

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function AccountCard() {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t grow">Account</span><a className="btn small" href="/leaderboard" style={{ textDecoration: "none" }}>Leaderboard</a></div>
      <UsernameRow />
      <XRow />
    </div>
  );
}

function UsernameRow() {
  const [me, setMe] = useState<Me | null>(null);
  const [draft, setDraft] = useState("");
  const [check, setCheck] = useState<{ for: string; ok: boolean; reason?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => api<Me>("/api/me/username").then((m) => { setMe(m); setDraft(m.username ?? ""); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const n = draft.trim().toLowerCase();
  const changed = Boolean(me && n && n !== me.username);
  useEffect(() => {
    if (!changed) { setCheck(null); return; }
    const t = setTimeout(() => {
      api<{ ok: boolean; reason?: string }>(`/api/me/username/check?u=${encodeURIComponent(n)}`)
        .then((r) => setCheck({ for: n, ...r })).catch(() => setCheck(null));
    }, 250);
    return () => clearTimeout(t);
  }, [n, changed]);
  const current = check?.for === n ? check : null;
  const save = async () => {
    setErr(null); setSaved(false); setBusy(true);
    try { await api("/api/me/username", { body: { username: n } }); await load(); setSaved(true); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const held = me?.nextChangeAt ? new Date(me.nextChangeAt) > new Date() : false;
  return (
    <div className="setting acct-row">
      <label className="grow" htmlFor="acct-username">
        <div style={{ fontWeight: 500 }}>Username</div>
        <div className="muted small">How you show up on the rewards leaderboard. {me ? `${me.min} to ${me.max} characters: lowercase letters, numbers and underscores.` : ""}</div>
      </label>
      <div className="acct-edit">
        <div className="acct-handle">
          <span className="faint" aria-hidden>@</span>
          <input id="acct-username" className="input" value={draft} disabled={!me || busy} spellCheck={false} autoCapitalize="none" autoComplete="username"
            maxLength={me?.max ?? 32} onChange={(e) => { setSaved(false); setErr(null); setDraft(e.target.value.toLowerCase().replace(/\s+/g, "_")); }} />
          <button className="btn small primary" onClick={save} disabled={!changed || busy || held || !current?.ok}>Save</button>
        </div>
        <div className="small acct-state" role="status">
          {err ? <span className="err">{err}</span>
            : held && me?.nextChangeAt ? <span className="muted">You can change it again after {when(me.nextChangeAt)}.</span>
            : saved ? <span className="muted">Saved.</span>
            : changed ? (current ? (current.ok ? <span className="acct-ok">Available</span> : <span className="err">{current.reason}</span>) : <span className="muted">Checking…</span>)
            : null}
        </div>
      </div>
    </div>
  );
}

function XRow() {
  const on = usePrivyOn();
  const [x, setX] = useState<X | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<X>("/api/me/x").then(setX).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const setPublic = async (v: boolean) => {
    setErr(null);
    try { setX(await api<X>("/api/me/x/public", { body: { public: v } })); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <>
      <div className="setting acct-row">
        <div className="grow">
          <div style={{ fontWeight: 500 }}>X</div>
          <div className="muted small">
            {x?.linked ? <>Connected as <b>@{x.username}</b>.</> : "Connect your X account to put your handle beside your username on the leaderboard. tome reads only your handle."}
            {!on && x ? <> Local test mode has no X sign-in.</> : null}
          </div>
        </div>
        {on && x ? <XButtons x={x} onChange={setX} onError={setErr} /> : x ? <button className={x.linked ? "btn small" : "btn small primary"} disabled title="Local test mode has no X sign-in">{x.linked ? "Disconnect" : "Connect X"}</button> : null}
      </div>
      {x?.linked ? (
        <div className="setting acct-row">
          <div className="grow">
            <div style={{ fontWeight: 500 }}>Show my X on the leaderboard</div>
            <div className="muted small">{x.public ? `Anyone can see @${x.username} next to your username.` : "Off: the leaderboard shows your username only."}</div>
          </div>
          <button type="button" className="switch" role="switch" aria-checked={x.public} aria-label="Show my X on the leaderboard" onClick={() => void setPublic(!x.public)} />
        </div>
      ) : null}
      {err ? <div className="card-b small" style={{ borderTop: "1px solid var(--line-soft)" }}><span className="err" role="alert">{err}</span></div> : null}
    </>
  );
}

const LINKING = "tome-x-linking";

/** Privy hooks live here, rendered only under PrivyProvider. */
function XButtons({ x, onChange, onError }: { x: X; onChange: (x: X) => void; onError: (e: string | null) => void }) {
  const { user, unlinkTwitter } = usePrivy();
  const [busy, setBusy] = useState(false);
  const synced = useRef(false);
  const sync = async () => {
    setBusy(true); onError(null);
    try { onChange(await api<X>("/api/me/x/link", { body: {} })); }
    catch (e) { onError((e as Error).message); }
    finally { setBusy(false); try { sessionStorage.removeItem(LINKING); } catch {} }
  };
  const { linkTwitter } = useLinkAccount({
    onSuccess: ({ linkMethod }) => { if (linkMethod === "twitter") void sync(); },
    onError: (code) => {
      try { sessionStorage.removeItem(LINKING); } catch {}
      setBusy(false);
      const c = String(code);
      if (c === "exited_link_flow" || c === "oauth_user_denied") return;
      onError(c === "linked_to_another_user"
        ? "That X account is already connected to another tome account."
        : "X could not be connected. Connecting X may not be switched on for tome yet; try again later.");
    },
  });
  // back from X's own page: Privy now lists the account, so ask the server to read it (only after a link started here)
  useEffect(() => {
    let linking = false;
    try { linking = sessionStorage.getItem(LINKING) === "1"; } catch {}
    if (linking && user?.twitter && !x.linked && !synced.current) { synced.current = true; void sync(); }
  }, [user?.twitter, x.linked]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!x.configured) return <span className="muted small">Not set up on this server yet</span>;
  const connect = () => {
    onError(null);
    if (user?.twitter) return void sync(); // already linked at Privy, the server just has not read it
    try { sessionStorage.setItem(LINKING, "1"); } catch {}
    setBusy(true);
    try { linkTwitter(); } catch { setBusy(false); onError("X could not be connected. Try again."); }
  };
  const disconnect = async () => {
    setBusy(true); onError(null);
    try {
      onChange(await api<X>("/api/me/x/unlink", { body: {} }));
      // also take it off the sign-in account (Privy refuses when it is the only way in; the server has forgotten it either way)
      if (user?.twitter?.subject) await unlinkTwitter(user.twitter.subject).catch(() => {});
    } catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return x.linked
    ? <button className="btn small" onClick={() => void disconnect()} disabled={busy}>Disconnect</button>
    : <button className="btn small primary" onClick={connect} disabled={busy}>{busy ? "Connecting…" : "Connect X"}</button>;
}
