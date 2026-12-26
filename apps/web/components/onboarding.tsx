"use client";
// Sign-up as a short conversation with tome (owner 2026-12-23, after a reference flow, made simpler):
// hello, then a username and an optional email, then connect a wallet or let tome make them, then pick the
// Chrome extension or the web app. A bar at the top shows how far along you are.
//
// The flow is the same with Privy and in local test mode; only the wallet step's actions differ, so they
// come in as `WalletActions`. The step and the answers live in sessionStorage, so signing in through
// Privy's own window (or a reload) carries on where you were, and the shell keeps showing the last step
// after sign-in until you pick where to go.
import { useEffect, useRef, useState } from "react";
import { TomeFace, api, usd } from "@tome/ui-chat";
import { MIN_PASSWORD_LENGTH, makeMnemonic } from "@tome/vault";
import { vault } from "@/lib/vault";
import "@/app/(app)/onboarding.css";

const KEY = "tome-onboarding";
export type Draft = { step: number; name: string; email: string };

export function readDraft(): Draft | null {
  try { const d = JSON.parse(sessionStorage.getItem(KEY) ?? "null"); return d && typeof d.step === "number" ? d : null; } catch { return null; }
}
const writeDraft = (d: Draft) => { try { sessionStorage.setItem(KEY, JSON.stringify(d)); } catch {} };
export const clearDraft = () => { try { sessionStorage.removeItem(KEY); } catch {} };
/** Signed in through the flow and still to pick extension or web: the shell shows the last step, not the app. */
export const choosingApp = () => readDraft()?.step === 3;

export type WalletActions = {
  /** Sign in with a wallet the person already has (Privy's wallet window). Absent in local test mode. */
  connect?: () => Promise<void>;
  /** Keep the recovery phrase's keys in this browser's vault (locked by `password`) and sign in: with the email
   *  when there is one (a code goes to it first), else with the phrase's own EVM key. */
  fromPhrase: (phrase: string, password: string, email: string) => Promise<"code" | "done">;
  /** Send a sign-in code to an email (Log in). Absent in local test mode. */
  sendCode?: (email: string) => Promise<void>;
  /** Finish an email sign-in with the code that arrived. */
  verify?: (code: string) => Promise<void>;
  /** Privy's own sign-in window with every method (fallback). */
  logIn: () => void;
  /** Log in with Google (Privy). Absent in local test mode. */
  google?: () => void;
  /** Local test mode: log in as a name. */
  devLogIn?: (name: string) => void;
};
export type Addresses = { evm?: string; sol?: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STEPS = 4;

function Bar({ step }: { step: number }) {
  return <div className="ob-bar" role="progressbar" aria-valuemin={1} aria-valuemax={STEPS} aria-valuenow={step + 1}><span style={{ width: `${((step + 1) / STEPS) * 100}%` }} /></div>;
}

/** Where the flows page (/flows) opens a screen. A preview starts there and never stores anything. */
export type Start = { step?: number; login?: boolean; wallet?: WalletPhase; logIn?: LogInPhase; name?: string; email?: string };
export type WalletPhase = "pick" | "phrase" | "password" | "code";
export type LogInPhase = "pick" | "email" | "code" | "phrase" | "name";

export function Onboarding({ actions, signedIn, addresses, extensionUrl, onOpenWeb, preview }: {
  actions: WalletActions; signedIn: boolean; addresses: Addresses; extensionUrl: string; onOpenWeb: () => void; preview?: Start;
}) {
  const [d, setD] = useState<Draft>({ step: 0, name: "", email: "" });
  const [loaded, setLoaded] = useState(false);
  const [login, setLogin] = useState(!!preview?.login);
  useEffect(() => {
    if (preview) setD({ step: preview.step ?? 0, name: preview.name ?? "", email: preview.email ?? "" });
    else { const saved = readDraft(); if (saved) setD(saved); }
    setLoaded(true);
  }, []);
  // the flow never scrolls: every step fits the window
  useEffect(() => {
    const el = document.documentElement, prev = el.style.overflow;
    el.style.overflow = "hidden";
    return () => { el.style.overflow = prev; };
  }, []);
  const go = (next: Partial<Draft>) => setD((cur) => { const n = { ...cur, ...next }; if (!preview) writeDraft(n); return n; });
  // signing in finishes the wallet step, wherever it happened (Privy's window, the email code, a guest account)
  useEffect(() => { if (loaded && signedIn && d.step === 2) go({ step: 3 }); }, [loaded, signedIn, d.step]);
  if (!loaded) return null;
  if (login) return <div className="ob"><LogIn actions={actions} onSignUp={() => setLogin(false)} start={preview?.logIn} /></div>;
  return (
    <div className="ob">
      <Bar step={d.step} />
      {d.step === 0 && <Hello onNext={() => go({ step: 1 })} onLogIn={() => { if (!preview) clearDraft(); setLogin(true); }} />}
      {d.step === 1 && <About draft={d} onBack={() => go({ step: 0 })} onNext={(name, email) => go({ step: 2, name, email })} />}
      {d.step === 2 && <Wallets draft={d} actions={actions} onBack={() => go({ step: 1 })} start={preview?.wallet} />}
      {d.step === 3 && <Where name={d.name} addresses={addresses} extensionUrl={extensionUrl} onOpenWeb={() => { if (!preview) clearDraft(); onOpenWeb(); }} />}
    </div>
  );
}

type Line = string | { text: string; dim?: boolean };
const TYPE_MS = 18;        // per character
const PAUSE = 14;          // characters' worth of pause between lines

/**
 * tome's lines, written out a character at a time, one line after the other (owner 2026-12-23, after the
 * reference flow). The whole text is laid out from the start (the rest is transparent), so nothing moves as it
 * types. A click shows everything at once; with reduced motion it is all there from the start.
 */
function Said({ lines }: { lines: Line[] }) {
  const items = lines.map((l) => (typeof l === "string" ? { text: l, dim: false } : { text: l.text, dim: !!l.dim }));
  const key = items.map((l) => l.text).join("\n");
  const total = items.reduce((n, l) => n + l.text.length + PAUSE, 0);
  const [n, setN] = useState(0);
  const at = useRef(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { at.current = total; setN(total); return; }
    at.current = 0;
    setN(0);
    const id = window.setInterval(() => { at.current = Math.min(total, at.current + 1); setN(at.current); if (at.current >= total) window.clearInterval(id); }, TYPE_MS);
    return () => window.clearInterval(id);
  }, [key]);
  let left = n;
  return (
    <div className="ob-said" onClick={() => { at.current = total; setN(total); }}>
      {items.map((l, k) => {
        const shown = Math.max(0, Math.min(l.text.length, left));
        left -= l.text.length + PAUSE;
        return (
          <p key={k} className={l.dim ? "ob-say ob-say--dim" : "ob-say"} aria-label={l.text}>
            <span aria-hidden>{l.text.slice(0, shown)}</span><span aria-hidden className="ob-ghost">{l.text.slice(shown)}</span>
          </p>
        );
      })}
    </div>
  );
}

function Page({ children, foot, onBack }: { children: React.ReactNode; foot: React.ReactNode; onBack?: () => void }) {
  return (
    <div className="ob-page">
      {onBack ? <button type="button" className="ob-back" onClick={onBack}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 12H5" /><path d="m11 18-6-6 6-6" /></svg>Back</button> : null}
      <div className="ob-body">
        <TomeFace size={64} zoom={3.4} className="ob-face" />
        {children}
      </div>
      <div className="ob-foot">{foot}</div>
    </div>
  );
}

function Hello({ onNext, onLogIn }: { onNext: () => void; onLogIn: () => void }) {
  return (
    <Page foot={<>
      <button className="ob-go" onClick={onNext} autoFocus>Get started <Arrow /></button>
      <p className="ob-alt">Already signed up? <button type="button" onClick={onLogIn}>Log in</button></p>
    </>}>
      <Said lines={["Hi, I’m tome.", "Tell me the trade you want and I’ll plan it, show you the cost and ask before every order.", "Three quick steps and you’re in."]} />
    </Page>
  );
}

/** The sign-up username: a free autogenerated one is filled in, and every change is checked live (GET
 *  /api/username/check, no sign-in). The shell takes it once signed in (POST /api/me/username). */
function About({ draft, onBack, onNext }: { draft: Draft; onBack: () => void; onNext: (name: string, email: string) => void }) {
  const [name, setName] = useState(draft.name);
  const [email, setEmail] = useState(draft.email);
  const [check, setCheck] = useState<{ for: string; ok: boolean; reason?: string } | null>(null);
  const [rules, setRules] = useState<{ min: number; max: number } | null>(null);
  const n = name.trim().toLowerCase(), e = email.trim();
  const suggest = () => api<{ username: string }>("/api/username/suggest").then((r) => setName(r.username)).catch(() => {});
  useEffect(() => { if (!draft.name) void suggest(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!n) { setCheck(null); return; }
    const t = setTimeout(() => {
      api<{ ok: boolean; reason?: string; min: number; max: number }>(`/api/username/check?u=${encodeURIComponent(n)}`)
        .then((r) => { setCheck({ for: n, ok: r.ok, reason: r.reason }); setRules({ min: r.min, max: r.max }); })
        .catch(() => setCheck({ for: n, ok: false, reason: "Could not check that name right now. Try again in a moment." }));
    }, 250);
    return () => clearTimeout(t);
  }, [n]);
  const current = check?.for === n ? check : null;
  const ok = Boolean(current?.ok) && (!e || EMAIL.test(e));
  return (
    <form className="ob-form" onSubmit={(ev) => { ev.preventDefault(); if (ok) onNext(n, e); }}>
      <Page onBack={onBack} foot={<button className="ob-go" disabled={!ok}>Continue <Arrow /></button>}>
        <Said lines={["Pick a username.", { text: "It is how you show up on the rewards leaderboard. You can change it later in Settings.", dim: true }]} />
        <label className="ob-field">
          <span>Username {rules ? <em>{rules.min} to {rules.max} characters: a to z, 0 to 9, _</em> : null}</span>
          <span className="ob-handle">
            <span className="ob-handle__at" aria-hidden>@</span>
            <input value={name} onChange={(x) => setName(x.target.value.toLowerCase().replace(/\s+/g, "_"))} autoFocus autoComplete="username" spellCheck={false} autoCapitalize="none" maxLength={rules?.max ?? 32} aria-describedby="ob-handle-state" />
          </span>
        </label>
        <div className="ob-handle-row">
          <p id="ob-handle-state" className={`ob-handle-state${current ? (current.ok ? " is-ok" : " is-bad") : ""}`} role="status">
            {!n ? "Pick a name, or take the one tome made up." : !current ? "Checking…" : current.ok ? "Available" : current.reason}
          </p>
          <button type="button" className="ob-link" onClick={() => void suggest()}>Make one up</button>
        </div>
        <label className="ob-field"><span>Email <em>optional</em></span><input type="email" value={email} onChange={(x) => setEmail(x.target.value)} autoComplete="email" inputMode="email" /></label>
        <p className="ob-note">With an email you can sign back in on any device. Without one, this browser is your way in.</p>
      </Page>
    </form>
  );
}

function Wallets({ draft, actions, onBack, start }: { draft: Draft; actions: WalletActions; onBack: () => void; start?: WalletPhase }) {
  const [phase, setPhase] = useState<WalletPhase>(start ?? "pick");
  // made once per visit to this step and held in memory only: never stored, never sent
  const [phrase, setPhrase] = useState(() => (start && start !== "pick" ? makeMnemonic() : ""));
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // a vault already in this browser (an earlier account): its password adds the new keys beside the old ones,
  // or the person starts fresh (the old keys are deleted here; that account's recovery phrase brings them back)
  const [existing, setExisting] = useState<"none" | "locked" | "unlocked">("none");
  const [keepOld, setKeepOld] = useState(false); // the person knows the old vault password and keeps those keys
  useEffect(() => {
    if (phase !== "password") return;
    void vault.status().then((st) => setExisting(!st.exists ? "none" : st.unlocked ? "unlocked" : "locked")).catch(() => {});
  }, [phase]);
  const run = async (f: () => Promise<unknown>, fallback = "That did not work. Try again.") => {
    setBusy(true); setErr("");
    try { await f(); } catch (e: any) { setErr(e?.message && !/closed|cancel/i.test(e.message) ? e.message : fallback); }
    finally { setBusy(false); }
  };

  if (phase === "phrase") {
    const words = phrase.split(" ");
    return (
      <Page onBack={() => setPhase("pick")} foot={<button className="ob-go" disabled={!saved} onClick={() => setPhase("password")}>Continue <Arrow /></button>}>
        <Said lines={["Your recovery phrase."]} />
        <p className="ob-note">Write these 12 words down in order and keep them somewhere safe. They are the only way to get your wallets back, and tome never sees them.</p>
        <ol className="ob-words">{words.map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
        <div className="ob-row">
          <button type="button" className="ob-link" onClick={() => { void navigator.clipboard?.writeText(phrase).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy words"}</button>
          <label className="ob-check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I saved my recovery phrase</label>
        </div>
      </Page>
    );
  }
  if (phase === "password") {
    const locked = existing === "locked";
    const ok = existing === "unlocked" || password.length >= (locked ? 1 : MIN_PASSWORD_LENGTH);
    const startFresh = () => run(async () => { await vault.reset(); setExisting("none"); setKeepOld(false); setPassword(""); });
    // a locked vault from another account: the main path is a fresh vault (then the normal new-password screen)
    const choosing = locked && !keepOld;
    return (
      <form className="ob-form" onSubmit={(e) => { e.preventDefault(); if (choosing) { if (!busy) void startFresh(); return; } if (ok && !busy) void run(async () => { if ((await actions.fromPhrase(phrase, password, draft.email)) === "code") setPhase("code"); }); }}>
        <Page onBack={() => setPhase("phrase")} foot={<>{err ? <p className="ob-err" role="alert">{err === "Wrong password." && locked ? "That is not the password of the old keys. Try again, or start fresh." : err}</p> : null}{choosing ? <button className="ob-go" disabled={busy}>Start fresh <Arrow /></button> : <button className="ob-go" disabled={!ok || busy}>{busy ? "Setting up your accounts…" : <>Create my accounts <Arrow /></>}</button>}</>}>
          {choosing ? (
            <>
              <Said lines={["This browser has keys from another account."]} />
              <p className="ob-note">Your new account gets its own. Starting fresh clears the old keys from this browser, and that account&rsquo;s recovery phrase brings them back any time. Next you choose a password for the new one.</p>
              <div className="ob-row"><button type="button" className="ob-link" onClick={() => setKeepOld(true)}>Keep the old keys too, I know their password</button></div>
            </>
          ) : locked ? (
            <>
              <Said lines={["The password of the old keys."]} />
              <p className="ob-note">Your new wallets go in beside the old keys, under that same password.</p>
              <label className="ob-field"><span>Password of the old keys</span><input type="password" value={password} onChange={(x) => setPassword(x.target.value)} autoFocus autoComplete="current-password" /></label>
              <div className="ob-row"><button type="button" className="ob-link" onClick={() => { setKeepOld(false); setPassword(""); setErr(""); }}>Start fresh instead</button></div>
            </>
          ) : existing === "unlocked" ? (
            <>
              <Said lines={["Your vault here is open."]} />
              <p className="ob-note">This browser already has an unlocked vault, so your new wallets go straight into it under its current password.</p>
            </>
          ) : (
            <>
              <Said lines={["Now a password for this browser."]} />
              <p className="ob-note">It unlocks your wallets here so you can approve trades. Forget it and your recovery phrase brings everything back.</p>
              <label className="ob-field"><span>Password <em>at least {MIN_PASSWORD_LENGTH} characters</em></span><input type="password" value={password} onChange={(x) => setPassword(x.target.value)} autoFocus autoComplete="new-password" /></label>
            </>
          )}
        </Page>
      </form>
    );
  }
  if (phase === "code") {
    const ok = /^\d{6}$/.test(code.trim());
    return (
      <form className="ob-form" onSubmit={(e) => { e.preventDefault(); if (ok && actions.verify) void run(() => actions.verify!(code.trim())); }}>
        <Page foot={<>{err ? <p className="ob-err" role="alert">{err}</p> : null}<button className="ob-go" disabled={!ok || busy}>{busy ? "Checking…" : <>Continue <Arrow /></>}</button></>}>
          <Said lines={[`I sent a code to ${draft.email}.`]} />
          <label className="ob-field"><span>Code</span><input value={code} onChange={(x) => setCode(x.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus inputMode="numeric" autoComplete="one-time-code" /></label>
        </Page>
      </form>
    );
  }
  return (
    <Page onBack={onBack} foot={err ? <p className="ob-err" role="alert">{err}</p> : <p className="ob-note ob-note--center">Your keys stay yours. tome asks before every trade.</p>}>
      <Said lines={[`Nice to meet you, @${draft.name}. Now your wallets.`, { text: "Use one you already have, or I’ll make new ones you can trade with right away.", dim: true }]} />
      <div className="ob-choices">
        <button type="button" className="ob-choice" disabled={!actions.connect || busy} onClick={() => actions.connect && void run(actions.connect, "No wallet connected. Try again or let tome make one.")}>
          <strong>Connect a wallet</strong>
          <span>{actions.connect ? "MetaMask, Phantom, Rabby, Coinbase Wallet and others." : "Needs the sign-in service, which local test mode does not run."}</span>
        </button>
        <button type="button" className="ob-choice" disabled={busy} onClick={() => { setPhrase(makeMnemonic()); setSaved(false); setCopied(false); setPhase("phrase"); }}>
          <strong>Make wallets for me</strong>
          <span>One recovery phrase for an EVM and a Solana wallet, ready on Hyperliquid, Solana, Arbitrum, Base and Ethereum. Trades go live from these wallets with real money; practice USDC is there when you want to try first.</span>
        </button>
      </div>
    </Page>
  );
}

/** "Already signed up? Log in": the same quiet page, the ways back in, nothing else. */
function LogIn({ actions, onSignUp, start }: { actions: WalletActions; onSignUp: () => void; start?: LogInPhase }) {
  const [phase, setPhase] = useState<LogInPhase>(start ?? "pick");
  const [email, setEmail] = useState(start === "code" ? "you@example.com" : "");
  const [code, setCode] = useState("");
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setErr("");
    try { await f(); } catch (e: any) { setErr(e?.message && !/closed|cancel/i.test(e.message) ? e.message : "That did not work. Try again."); }
    finally { setBusy(false); }
  };
  const back = () => { setErr(""); setPhase("pick"); };
  const foot = (button?: React.ReactNode) => <>{err ? <p className="ob-err" role="alert">{err}</p> : null}{button}<p className="ob-alt">New here? <button type="button" onClick={onSignUp}>Sign up</button></p></>;
  const go = (label: string, ok: boolean, wait = "One moment…") => <button className="ob-go" disabled={!ok || busy}>{busy ? wait : <>{label} <Arrow /></>}</button>;
  const submit = (ok: boolean, f: () => Promise<unknown>) => (e: React.FormEvent) => { e.preventDefault(); if (ok && !busy) void run(f); };

  if (phase === "name") {
    const ok = /^[a-z0-9_]{2,24}$/.test(name.trim().toLowerCase());
    return (
      <form className="ob-form" onSubmit={submit(ok, async () => actions.devLogIn!(name.trim().toLowerCase()))}>
        <Page onBack={back} foot={foot(go("Log in", ok))}>
          <Said lines={["Welcome back."]} />
          <label className="ob-field"><span>Name <em>local test mode</em></span><input value={name} onChange={(x) => setName(x.target.value)} autoFocus autoComplete="username" /></label>
        </Page>
      </form>
    );
  }
  if (phase === "phrase") {
    const words = phrase.trim().split(/\s+/).filter(Boolean).length;
    const ok = (words === 12 || words === 24) && password.length >= MIN_PASSWORD_LENGTH;
    return (
      <form className="ob-form" onSubmit={submit(ok, () => actions.fromPhrase(phrase, password, ""))}>
        <Page onBack={back} foot={foot(go("Log in", ok, "Restoring your accounts…"))}>
          <Said lines={["Enter your recovery phrase."]} />
          <label className="ob-field"><span>Recovery phrase <em>12 or 24 words</em></span><textarea className="ob-area" value={phrase} onChange={(x) => setPhrase(x.target.value)} autoFocus rows={3} autoComplete="off" spellCheck={false} /></label>
          <label className="ob-field"><span>Password for this browser <em>at least {MIN_PASSWORD_LENGTH} characters</em></span><input type="password" value={password} onChange={(x) => setPassword(x.target.value)} autoComplete="current-password" /></label>
        </Page>
      </form>
    );
  }
  if (phase === "code") {
    const ok = /^\d{6}$/.test(code.trim());
    return (
      <form className="ob-form" onSubmit={submit(ok, () => actions.verify!(code.trim()))}>
        <Page onBack={() => setPhase("email")} foot={foot(go("Log in", ok, "Checking…"))}>
          <Said lines={[`I sent a code to ${email}.`]} />
          <label className="ob-field"><span>Code</span><input value={code} onChange={(x) => setCode(x.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus inputMode="numeric" autoComplete="one-time-code" /></label>
        </Page>
      </form>
    );
  }
  if (phase === "email") {
    const ok = EMAIL.test(email.trim());
    return (
      <form className="ob-form" onSubmit={submit(ok, async () => { await actions.sendCode!(email.trim()); setCode(""); setPhase("code"); })}>
        <Page onBack={back} foot={foot(go("Send me a code", ok, "Sending…"))}>
          <Said lines={["Welcome back. What’s your email?"]} />
          <label className="ob-field"><span>Email</span><input type="email" value={email} onChange={(x) => setEmail(x.target.value)} autoFocus autoComplete="email" inputMode="email" /></label>
        </Page>
      </form>
    );
  }
  const choice = (label: string, onClick: () => void) => <button type="button" className="ob-choice ob-choice--row" disabled={busy} onClick={onClick}><strong>{label}</strong></button>;
  return (
    <Page onBack={onSignUp} foot={foot()}>
      <Said lines={["Welcome back.", { text: "Log in the way you signed up.", dim: true }]} />
      <div className="ob-choices">
        {actions.sendCode ? choice("Continue with email", () => setPhase("email")) : null}
        {actions.connect ? choice("Connect a wallet", () => void run(actions.connect!)) : null}
        {choice("Use my recovery phrase", () => setPhase("phrase"))}
        {actions.google ? choice("Continue with Google", actions.google) : null}
        {actions.devLogIn ? choice("Local test name", () => setPhase("name")) : null}
      </div>
    </Page>
  );
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The practice USDC the user starts with, read from the API once they are signed in; null until then (and in previews). */
function usePracticeCash(): number | null {
  const [cash, setCash] = useState<number | null>(null);
  useEffect(() => {
    let on = true;
    api<{ cashUsd: number }>("/api/practice/balance").then((b) => { if (on && Number.isFinite(b.cashUsd)) setCash(b.cashUsd); }).catch(() => {});
    return () => { on = false; };
  }, []);
  return cash;
}

function Where({ name, extensionUrl, onOpenWeb }: { name: string; addresses: Addresses; extensionUrl: string; onOpenWeb: () => void }) {
  const cash = usePracticeCash();
  const chrome = (
    <>
      <img src="/brand/chrome.svg" alt="" width={44} height={44} />
      <strong>Chrome extension</strong>
      <span>{extensionUrl ? "Add to Chrome" : "Coming soon"}</span>
    </>
  );
  return (
    <div className="ob-page">
      <div className="ob-body">
        <TomeFace size={64} zoom={3.4} className="ob-face" />
        <Said lines={[`You’re in${name ? `, ${name}` : ""}. Where do you want to use tome?`]} />
        <div className="ob-apps">
          {extensionUrl
            ? <a className="ob-app" href={extensionUrl} target="_blank" rel="noreferrer">{chrome}</a>
            : <div className="ob-app ob-app--soon" aria-disabled="true">{chrome}</div>}
          <button type="button" className="ob-app" onClick={onOpenWeb}>
            <Globe />
            <strong>Web app</strong>
            <span>Open in this tab</span>
          </button>
        </div>
        {/* the amount is the user's own practice balance from the API, never a constant; left out until it is read */}
        {cash !== null ? <p className="ob-note">Trades go live from your own wallet once it is switched on. You also have {usd(cash)} in practice USDC to try trades at real prices.</p> : null}
        {/* the incentives program in one line; the reasoning is docs/INCENTIVES.md */}
        <p className="ob-note">Trade with the extension and earn rewards for the trading data you choose to share.</p>
      </div>
    </div>
  );
}

function Globe() {
  return <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>;
}

function Arrow() {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>;
}
