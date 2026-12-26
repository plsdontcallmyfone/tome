"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { PrivyProvider, useLoginWithEmail, useLoginWithSiwe, usePrivy } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";
import { signTextWithPhrase } from "@tome/vault";
import { keepPhraseKeys, registerPending } from "@/lib/wallet-setup";
import { Onboarding, clearDraft, readDraft, type Addresses, type WalletActions } from "@/components/onboarding";
import { api, configure, devUser, setDevUser, setTokenGetter } from "@/lib/api";
import { Notifications } from "@/components/notifications";
import { PendingTrades } from "@/components/pending-trades";
import { CashPill, Logo, PixelField, SignerContext, TomeFace, usePracticeBalance, useTradeMode } from "@tome/ui-chat";
import { useVault } from "@tome/vault/react";
import { signerFor, vault } from "@/lib/vault";
import { PrivyOn } from "@/components/privy-on";

// The sidebar shows the four places people work in. Everything else is one click away under the name at
// the bottom (owner 2026-11-11: the sidebar had far too much going on).
const NAV = [
  { href: "/chat", label: "New chat" },
  { href: "/strategies", label: "Strategies" },
  { href: "/agents", label: "Agents" },
  { href: "/ideas", label: "Ideas" },
];
// Menu icons: Lucide (ISC licence, lucide.dev), inlined so the web app needs no icon package.
const ICON: Record<string, React.ReactNode> = {
  "/portfolio": <><path d="M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z" /><path d="M21.21 15.89A10 10 0 1 1 8 2.83" /></>,
  "/keys": <><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></>,
  "/coach": <><path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" /><path d="M22 10v6" /><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5" /></>,
  "/royalties": <><circle cx="8" cy="8" r="6" /><path d="M18.09 10.37A6 6 0 1 1 10.34 18" /><path d="M7 6h1v4" /><path d="m16.71 13.88.7.71-2.82 2.82" /></>,
  "/data": <><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5V19A9 3 0 0 0 21 19V5" /><path d="M3 12A9 3 0 0 0 21 12" /></>,
  "/settings": <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>,
  "/flows": <><rect width="7" height="9" x="3" y="3" rx="1" /><rect width="7" height="5" x="14" y="3" rx="1" /><rect width="7" height="9" x="14" y="12" rx="1" /><rect width="7" height="5" x="3" y="16" rx="1" /></>,
  out: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></>,
};
const Icon = ({ k }: { k: string }) => <svg className="acct-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICON[k]}</svg>;

const MORE = [
  { href: "/portfolio", label: "Portfolio" },
  { href: "/keys", label: "Keys" },
  { href: "/coach", label: "Coach" },
  { href: "/royalties", label: "Royalties" },
  { href: "/data", label: "Data" },
  { href: "/settings", label: "Settings" },
];

function Recent() {
  const [chats, setChats] = useState<{ id: string; title: string | null }[]>([]);
  const path = usePathname();
  const params = useSearchParams();
  useEffect(() => { api<any[]>("/api/chats").then((c) => setChats(c.slice(0, 5))).catch(() => {}); }, [path, params]);
  if (chats.length === 0) return null;
  return (
    <div className="recent">
      <div className="recent-h">Recent</div>
      {chats.map((c) => <Link key={c.id} href={`/chat?c=${c.id}`} aria-current={params.get("c") === c.id ? "page" : undefined} title={c.title ?? ""}>{c.title ?? "Untitled"}</Link>)}
    </div>
  );
}

// links inside the small note under the account menu (the menu's own `a` rule makes full-height rows)
const NOTE_LINK = { display: "inline", height: "auto", padding: 0, borderRadius: 0, fontSize: "inherit", color: "inherit", textDecoration: "underline", textUnderlineOffset: 2 } as const;

function Account({ who, onSignOut }: { who: string; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const here = MORE.find((m) => path.startsWith(m.href));
  return (
    <div className="side-foot" ref={box}>
      {open && (
        <div className="acct-menu" role="menu">
          {MORE.map((m) => <Link key={m.href} href={m.href} role="menuitem" aria-current={path.startsWith(m.href) ? "page" : undefined}><Icon k={m.href} />{m.label}</Link>)}
          <Link href="/flows" role="menuitem"><Icon k="/flows" />Sign-up flows</Link>
          <button role="menuitem" onClick={onSignOut}><Icon k="out" />Sign out</button>
          <div className="acct-note">Practice by default. Live trades use real money. <a href="/terms" style={NOTE_LINK}>Terms</a> and <a href="/privacy" style={NOTE_LINK}>Privacy</a>.</div>
        </div>
      )}
      <button className="acct" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="acct-who">{who}</span>
        {here && !open ? <span className="acct-here">{here.label}</span> : null}
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m7 15 5 5 5-5" /><path d="m7 9 5-5 5 5" /></svg>
      </button>
    </div>
  );
}

function Side({ who, onSignOut }: { who: string; onSignOut: () => void }) {
  const path = usePathname();
  const params = useSearchParams();
  const cur = (href: string) => ((href === "/chat" ? path === "/chat" && !params.get("c") : path.startsWith(href)) ? "page" : undefined);
  // live by default: the live wallets' total when a wallet is on (hidden when it cannot be read), else the
  // practice USDC cash; both read again on every fill, close and reset (events stream) and on focus
  const { balance } = usePracticeBalance();
  const { view } = useTradeMode();
  return (
    <aside className="side">
      <div className="brand"><Logo live /><Notifications /><CashPill balance={balance} view={view} className="brand-cash" /></div>
      <nav className="nav">
        {NAV.map((n) => <Link key={n.href} href={n.href} aria-current={cur(n.href)}>{n.label}</Link>)}
        {MORE.map((n) => <Link key={n.href} href={n.href} className="nav-more" aria-current={cur(n.href)}>{n.label}</Link>)}
      </nav>
      <PendingTrades />
      <Suspense><Recent /></Suspense>
      <Account who={who} onSignOut={onSignOut} />
    </aside>
  );
}

/** In the sign-up flow past the "about you" step: the gate keeps showing the flow until a place is picked.
 *  Not on /connect: someone who came from the extension's Connect goes straight to approving it once signed in. */
const inFlow = () => (readDraft()?.step ?? 0) >= 2 && !(typeof location !== "undefined" && location.pathname === "/connect");

/** Local test mode's user name from the username given at sign-up (dev sign-in wants 2 to 24 of a-z, 0-9, _). */
const devName = (name: string) => {
  const n = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
  return n.length >= 2 ? n : `${n || "me"}_1`;
};

function DevGate({ children, extensionUrl }: { children: (who: string, out: () => void) => React.ReactNode; extensionUrl: string }) {
  const [who, setWho] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [ready, setReady] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [, rerender] = useState(0);
  useEffect(() => { setWho(devUser()); setReady(true); }, []);
  useEffect(() => {
    if (!who) return;
    const n = readDraft()?.name;
    // the username picked at sign-up (if someone took it meanwhile, the autogenerated one stays; Settings can change it)
    if (n) api("/api/me/username", { body: { username: n } }).catch(() => {});
    registerPending().catch(() => {});
    if (location.pathname === "/connect") clearDraft();
  }, [who]);
  if (!ready) return null;
  if (!who && legacy) {
    return (
      <div className="open open-page">
        <PixelField />
        <div className="open-box" data-pixel-clear>
          <TomeFace size={132} />
          <div className="open-mark">tome</div>
          <div className="open-line" aria-hidden />
          <p className="open-say">Local test mode. Pick a name to continue.</p>
          <form className="open-field" onSubmit={(e) => { e.preventDefault(); const n = name.trim().toLowerCase(); if (/^[a-z0-9_]{2,24}$/.test(n)) { setDevUser(n); setWho(n); } }}>
            <input placeholder="name" value={name} autoFocus onChange={(e) => setName(e.target.value)} aria-label="Local user name" />
            <button disabled={!/^[a-z0-9_]{2,24}$/.test(name.trim().toLowerCase())}>Continue</button>
          </form>
        </div>
      </div>
    );
  }
  if (!who || inFlow()) {
    const actions: WalletActions = {
      fromPhrase: async (phrase, password) => {
        const { evm } = await keepPhraseKeys(phrase, password);
        // local test mode has no wallet sign-in: the sign-up name, or (logging back in) a name from the address
        const n = devName(readDraft()?.name ?? `w_${evm.slice(2, 10)}`); setDevUser(n); setWho(n);
        return "done";
      },
      logIn: () => setLegacy(true),
      devLogIn: (n) => { clearDraft(); setDevUser(n); setWho(n); },
    };
    return <Onboarding actions={actions} signedIn={!!who} addresses={{}} extensionUrl={extensionUrl} onOpenWeb={() => rerender((x) => x + 1)} />;
  }
  return <>{children(who, () => { setDevUser(null); setWho(null); })}</>;
}

const evmOf = (user: any): string | undefined =>
  user?.wallet?.chainType === "ethereum" ? user.wallet.address : (user?.linkedAccounts as any[] | undefined)?.find((a) => a.type === "wallet" && a.chainType === "ethereum")?.address;
const solOf = (user: any): string | undefined => (user?.linkedAccounts as any[] | undefined)?.find((a) => a.type === "wallet" && a.chainType === "solana")?.address;

function PrivyGate({ children, extensionUrl }: { children: (who: string, out: () => void) => React.ReactNode; extensionUrl: string }) {
  const { ready, authenticated, login, logout, getAccessToken, user } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail();
  const { generateSiweMessage, loginWithSiwe } = useLoginWithSiwe();
  const [, rerender] = useState(0);
  const named = useRef(false);
  // Set during render, not in an effect: a page's own effects run before this component's, so a page's first
  // request (the extension's /connect asks at once) would otherwise go out without the token and read "sign in first".
  setTokenGetter(ready && authenticated ? getAccessToken : null);
  useEffect(() => {
    if (!authenticated || !user) return;
    api("/api/me/wallets", { body: { evm: evmOf(user), sol: solOf(user) } }).catch(() => {});
    const n = readDraft()?.name;
    // the username picked at sign-up (if someone took it meanwhile, the autogenerated one stays; Settings can change it)
    if (n && !named.current) { named.current = true; api("/api/me/username", { body: { username: n } }).catch((e) => { if (!(e as any)?.status || (e as any).status >= 500) named.current = false; }); }
    registerPending().catch(() => {});
    if (location.pathname === "/connect") clearDraft();
  }, [authenticated, user]);
  if (!ready) return null;
  if (!authenticated || inFlow()) {
    const actions: WalletActions = {
      connect: async () => { login({ loginMethods: ["wallet"] }); },
      fromPhrase: async (phrase, password, email) => {
        const { evm } = await keepPhraseKeys(phrase, password);
        if (email) { await sendCode({ email }); return "code"; }
        // no email: the phrase's EVM key signs in (Sign-In with Ethereum), no wallet window needed
        const message = await generateSiweMessage({ address: evm, chainId: "eip155:1" });
        const { signature } = await signTextWithPhrase(phrase, message);
        await loginWithSiwe({ signature, message });
        return "done";
      },
      sendCode: async (email) => { await sendCode({ email }); },
      verify: async (code) => { await loginWithCode({ code }); },
      logIn: () => { clearDraft(); login(); },
      google: () => { clearDraft(); login({ loginMethods: ["google"] }); },
    };
    const addresses: Addresses = { evm: evmOf(user), sol: solOf(user) };
    return <Onboarding actions={actions} signedIn={authenticated} addresses={addresses} extensionUrl={extensionUrl} onOpenWeb={() => rerender((x) => x + 1)} />;
  }
  return <>{children(user?.google?.email ?? user?.email?.address ?? readDraft()?.name ?? "signed in", logout)}</>;
}

// pages that fill the whole window themselves (the opening-screen look), so no sidebar around them
const BARE = new Set(["/connect"]);

function Frame({ who, out, children }: { who: string; out: () => void; children: React.ReactNode }) {
  const path = usePathname();
  // live trades are signed in this browser, by the vault, when it holds the key (cards read SignerContext)
  const vaultState = useVault(vault);
  const signer = useMemo(() => signerFor(vaultState), [vaultState]);
  if (BARE.has(path)) return <>{children}</>;
  return (
    <SignerContext.Provider value={signer}>
      <div className="shell">
        <Suspense><Side who={who} onSignOut={out} /></Suspense>
        <main className="main">{children}</main>
      </div>
    </SignerContext.Provider>
  );
}

// Solana browser wallets (Phantom, Solflare, Backpack) for "Connect a wallet" at sign-up
const SOLANA_CONNECTORS = toSolanaWalletConnectors();

// pages anyone can open without signing in: they render outside the sign-in gate and the sidebar
const PUBLIC = new Set(["/verify", "/privacy", "/terms", "/flows"]);

// apiBase and privyAppId come from the server at request time (lib/runtime.ts via app/layout.tsx), so a
// built image can be pointed at another API or sign-in app by changing its environment and restarting.
export function Shell({ children, apiBase, privyAppId, extensionUrl = "" }: { children: React.ReactNode; apiBase: string; privyAppId: string; extensionUrl?: string }) {
  // set before any child renders or runs an effect, on the server and in the browser
  configure({ apiBase });
  const path = usePathname();
  if (PUBLIC.has(path)) return <>{children}</>;
  const body = (who: string, out: () => void) => <Frame who={who} out={out}>{children}</Frame>;
  if (!privyAppId) return <DevGate extensionUrl={extensionUrl}>{body}</DevGate>;
  return (
    <PrivyProvider appId={privyAppId} config={{
      loginMethods: ["google", "email", "wallet"],
      appearance: { walletChainType: "ethereum-and-solana" },
      externalWallets: { solana: { connectors: SOLANA_CONNECTORS } },
      // tome makes no embedded wallets: new people bring a wallet or get a recovery phrase at sign-up
      embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "off" } },
    }}>
      <PrivyOn.Provider value={true}><PrivyGate extensionUrl={extensionUrl}>{body}</PrivyGate></PrivyOn.Provider>
    </PrivyProvider>
  );
}
