"use client";
// Sign-up as a short conversation with tome (owner 2026-12-23, after a reference flow, made simpler):
// hello, then your name and an optional email, then connect a wallet or let tome make them, then pick the
// Chrome extension or the web app. A bar at the top shows how far along you are.
//
// The flow is the same with Privy and in local test mode; only the wallet step's actions differ, so they
// come in as `WalletActions`. The step and the answers live in sessionStorage, so signing in through
// Privy's own window (or a reload) carries on where you were, and the shell keeps showing the last step
// after sign-in until you pick where to go.
import { useEffect, useState } from "react";
import { TomeFace } from "@tome/ui-chat";
import "@/app/onboarding.css";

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
  /** Make an EVM and a Solana wallet for them. With an email, a code goes to it first. */
  generate: (email: string) => Promise<"code" | "done">;
  /** Finish the email path with the code that arrived. */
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

export function Onboarding({ actions, signedIn, addresses, extensionUrl, onOpenWeb }: {
  actions: WalletActions; signedIn: boolean; addresses: Addresses; extensionUrl: string; onOpenWeb: () => void;
}) {
  const [d, setD] = useState<Draft>({ step: 0, name: "", email: "" });
  const [loaded, setLoaded] = useState(false);
  const [login, setLogin] = useState(false);
  useEffect(() => { const saved = readDraft(); if (saved) setD(saved); setLoaded(true); }, []);
  // the flow never scrolls: every step fits the window
  useEffect(() => {
    const el = document.documentElement, prev = el.style.overflow;
    el.style.overflow = "hidden";
    return () => { el.style.overflow = prev; };
  }, []);
  const go = (next: Partial<Draft>) => setD((cur) => { const n = { ...cur, ...next }; writeDraft(n); return n; });
  // signing in finishes the wallet step, wherever it happened (Privy's window, the email code, a guest account)
  useEffect(() => { if (loaded && signedIn && d.step === 2) go({ step: 3 }); }, [loaded, signedIn, d.step]);
  if (!loaded) return null;
  if (login) return <div className="ob"><LogIn actions={actions} onSignUp={() => setLogin(false)} /></div>;
  return (
    <div className="ob">
      <Bar step={d.step} />
      {d.step === 0 && <Hello onNext={() => go({ step: 1 })} onLogIn={() => { clearDraft(); setLogin(true); }} />}
      {d.step === 1 && <About draft={d} onBack={() => go({ step: 0 })} onNext={(name, email) => go({ step: 2, name, email })} />}
      {d.step === 2 && <Wallets draft={d} actions={actions} onBack={() => go({ step: 1 })} />}
      {d.step === 3 && <Where name={d.name} addresses={addresses} extensionUrl={extensionUrl} onOpenWeb={() => { clearDraft(); onOpenWeb(); }} />}
    </div>
  );
}

function Page({ children, foot, onBack }: { children: React.ReactNode; foot: React.ReactNode; onBack?: () => void }) {
  return (
    <div className="ob-page">
      {onBack ? <button type="button" className="ob-back" onClick={onBack}>Back</button> : null}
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
      <p className="ob-say">Hi, I&rsquo;m tome.</p>
      <p className="ob-say">Tell me the trade you want and I&rsquo;ll plan it, show you the cost and ask before every order.</p>
      <p className="ob-say">Three quick steps and you&rsquo;re in.</p>
    </Page>
  );
}

function About({ draft, onBack, onNext }: { draft: Draft; onBack: () => void; onNext: (name: string, email: string) => void }) {
  const [name, setName] = useState(draft.name);
  const [email, setEmail] = useState(draft.email);
  const n = name.trim(), e = email.trim();
  const ok = n.length >= 1 && n.length <= 40 && (!e || EMAIL.test(e));
  return (
    <form className="ob-form" onSubmit={(ev) => { ev.preventDefault(); if (ok) onNext(n, e); }}>
      <Page onBack={onBack} foot={<button className="ob-go" disabled={!ok}>Continue <Arrow /></button>}>
        <p className="ob-say">What should I call you?</p>
        <label className="ob-field"><span>Name</span><input value={name} onChange={(x) => setName(x.target.value)} autoFocus autoComplete="given-name" maxLength={40} /></label>
        <label className="ob-field"><span>Email <em>optional</em></span><input type="email" value={email} onChange={(x) => setEmail(x.target.value)} autoComplete="email" inputMode="email" /></label>
        <p className="ob-note">With an email you can sign back in on any device. Without one, this browser is your way in.</p>
      </Page>
    </form>
  );
}

function Wallets({ draft, actions, onBack }: { draft: Draft; actions: WalletActions; onBack: () => void }) {
  const [busy, setBusy] = useState<"connect" | "generate" | "verify" | null>(null);
  const [err, setErr] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const run = async (what: "connect" | "generate" | "verify", f: () => Promise<unknown>) => {
    setBusy(what); setErr("");
    try { await f(); } catch (e: any) { setErr(e?.message && !/closed|cancel/i.test(e.message) ? e.message : what === "connect" ? "No wallet connected. Try again or let tome make one." : "That did not work. Try again."); }
    finally { setBusy(null); }
  };
  if (code !== null) {
    const ok = /^\d{6}$/.test(code.trim());
    return (
      <form className="ob-form" onSubmit={(e) => { e.preventDefault(); if (ok && actions.verify) void run("verify", () => actions.verify!(code.trim())); }}>
        <Page onBack={() => setCode(null)} foot={<button className="ob-go" disabled={!ok || busy !== null}>{busy ? "Checking…" : <>Continue <Arrow /></>}</button>}>
          <p className="ob-say">I sent a code to {draft.email}.</p>
          <label className="ob-field"><span>Code</span><input value={code} onChange={(x) => setCode(x.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus inputMode="numeric" autoComplete="one-time-code" /></label>
          {err ? <p className="ob-err" role="alert">{err}</p> : null}
        </Page>
      </form>
    );
  }
  return (
    <Page onBack={onBack} foot={err ? <p className="ob-err" role="alert">{err}</p> : <p className="ob-note ob-note--center">Your keys stay yours. tome asks before every trade.</p>}>
      <p className="ob-say">Nice to meet you, {draft.name}. Now your wallets.</p>
      <p className="ob-say ob-say--dim">Use one you already have, or I&rsquo;ll make an EVM wallet and a Solana wallet for you.</p>
      <div className="ob-choices">
        <button type="button" className="ob-choice" disabled={!actions.connect || busy !== null} onClick={() => actions.connect && void run("connect", actions.connect)}>
          <strong>{busy === "connect" ? "Waiting for your wallet…" : "Connect a wallet"}</strong>
          <span>{actions.connect ? "MetaMask, Phantom, Rabby, Coinbase Wallet and others." : "Needs the sign-in service, which local test mode does not run."}</span>
        </button>
        <button type="button" className="ob-choice" disabled={busy !== null} onClick={() => void run("generate", async () => { if ((await actions.generate(draft.email)) === "code") setCode(""); })}>
          <strong>{busy === "generate" ? "Making your wallets…" : "Make wallets for me"}</strong>
          <span>{draft.email ? "An EVM and a Solana wallet, tied to your email." : "An EVM and a Solana wallet, kept in this browser."}</span>
        </button>
      </div>
    </Page>
  );
}

/** "Already signed up? Log in": the same quiet page, the ways back in, nothing else. */
function LogIn({ actions, onSignUp }: { actions: WalletActions; onSignUp: () => void }) {
  const [email, setEmail] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setErr("");
    try { await f(); } catch (e: any) { setErr(e?.message && !/closed|cancel/i.test(e.message) ? e.message : "That did not work. Try again."); }
    finally { setBusy(false); }
  };
  const foot = <>{err ? <p className="ob-err" role="alert">{err}</p> : null}<p className="ob-alt">New here? <button type="button" onClick={onSignUp}>Sign up</button></p></>;

  if (actions.devLogIn) {
    const ok = /^[a-z0-9_]{2,24}$/.test(name.trim().toLowerCase());
    return (
      <form className="ob-form" onSubmit={(e) => { e.preventDefault(); if (ok) actions.devLogIn!(name.trim().toLowerCase()); }}>
        <Page onBack={onSignUp} foot={<><button className="ob-go" disabled={!ok}>Log in <Arrow /></button>{foot}</>}>
          <p className="ob-say">Welcome back.</p>
          <label className="ob-field"><span>Name <em>local test mode</em></span><input value={name} onChange={(x) => setName(x.target.value)} autoFocus autoComplete="username" /></label>
        </Page>
      </form>
    );
  }
  if (code !== null) {
    const ok = /^\d{6}$/.test(code.trim());
    return (
      <form className="ob-form" onSubmit={(e) => { e.preventDefault(); if (ok && actions.verify) void run(() => actions.verify!(code.trim())); }}>
        <Page onBack={() => setCode(null)} foot={<><button className="ob-go" disabled={!ok || busy}>{busy ? "Checking…" : <>Log in <Arrow /></>}</button>{foot}</>}>
          <p className="ob-say">I sent a code to {email}.</p>
          <label className="ob-field"><span>Code</span><input value={code} onChange={(x) => setCode(x.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus inputMode="numeric" autoComplete="one-time-code" /></label>
        </Page>
      </form>
    );
  }
  if (email !== null) {
    const ok = EMAIL.test(email.trim());
    return (
      <form className="ob-form" onSubmit={(e) => { e.preventDefault(); if (ok) void run(async () => { await actions.generate(email.trim()); setCode(""); }); }}>
        <Page onBack={() => setEmail(null)} foot={<><button className="ob-go" disabled={!ok || busy}>{busy ? "Sending…" : <>Send me a code <Arrow /></>}</button>{foot}</>}>
          <p className="ob-say">Welcome back. What&rsquo;s your email?</p>
          <label className="ob-field"><span>Email</span><input type="email" value={email} onChange={(x) => setEmail(x.target.value)} autoFocus autoComplete="email" inputMode="email" /></label>
        </Page>
      </form>
    );
  }
  return (
    <Page onBack={onSignUp} foot={foot}>
      <p className="ob-say">Welcome back.</p>
      <p className="ob-say ob-say--dim">Log in the way you signed up.</p>
      <div className="ob-choices">
        <button type="button" className="ob-choice ob-choice--row" disabled={busy} onClick={() => setEmail("")}><strong>Continue with email</strong></button>
        <button type="button" className="ob-choice ob-choice--row" disabled={busy || !actions.connect} onClick={() => actions.connect && void run(actions.connect)}><strong>Connect a wallet</strong></button>
        {actions.google ? <button type="button" className="ob-choice ob-choice--row" disabled={busy} onClick={actions.google}><strong>Continue with Google</strong></button> : null}
      </div>
    </Page>
  );
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function Where({ name, extensionUrl, onOpenWeb }: { name: string; addresses: Addresses; extensionUrl: string; onOpenWeb: () => void }) {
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
        <p className="ob-say">You&rsquo;re in{name ? `, ${name}` : ""}. Where do you want to use tome?</p>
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
