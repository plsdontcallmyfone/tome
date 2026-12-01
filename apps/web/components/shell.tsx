"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { api, configure, devUser, setDevUser, setTokenGetter } from "@/lib/api";
import { Notifications } from "@/components/notifications";
import { PendingTrades } from "@/components/pending-trades";
import { Logo, PixelField, SignerContext, TomeFace } from "@tome/ui-chat";
import { useVault } from "@tome/vault/react";
import { signerFor, vault } from "@/lib/vault";

// The sidebar shows the four places people work in. Everything else is one click away under the name at
// the bottom (owner 2026-11-11: the sidebar had far too much going on).
const NAV = [
  { href: "/", label: "New chat" },
  { href: "/strategies", label: "Strategies" },
  { href: "/agents", label: "Agents" },
  { href: "/ideas", label: "Ideas" },
];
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
      {chats.map((c) => <Link key={c.id} href={`/?c=${c.id}`} aria-current={params.get("c") === c.id ? "page" : undefined} title={c.title ?? ""}>{c.title ?? "Untitled"}</Link>)}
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
          {MORE.map((m) => <Link key={m.href} href={m.href} role="menuitem" aria-current={path.startsWith(m.href) ? "page" : undefined}>{m.label}</Link>)}
          <button role="menuitem" onClick={onSignOut}>Sign out</button>
          <div className="acct-note">Testnet. Practice by default. <a href="/terms" style={NOTE_LINK}>Terms</a> and <a href="/privacy" style={NOTE_LINK}>Privacy</a>.</div>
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
  const cur = (href: string) => ((href === "/" ? path === "/" && !params.get("c") : path.startsWith(href)) ? "page" : undefined);
  return (
    <aside className="side">
      <div className="brand"><Logo live /><Notifications /></div>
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

function DevGate({ children }: { children: (who: string, out: () => void) => React.ReactNode }) {
  const [who, setWho] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => { setWho(devUser()); setReady(true); }, []);
  if (!ready) return null;
  if (!who) {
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
  return <>{children(who, () => { setDevUser(null); setWho(null); })}</>;
}

function PrivyGate({ children }: { children: (who: string, out: () => void) => React.ReactNode }) {
  const { ready, authenticated, login, logout, getAccessToken, user } = usePrivy();
  useEffect(() => { setTokenGetter(authenticated ? () => getAccessToken() : null); }, [authenticated, getAccessToken]);
  useEffect(() => {
    if (!authenticated || !user) return;
    const evm = user.wallet?.chainType === "ethereum" ? user.wallet.address : (user.linkedAccounts as any[]).find((a) => a.type === "wallet" && a.chainType === "ethereum")?.address;
    const sol = (user.linkedAccounts as any[]).find((a) => a.type === "wallet" && a.chainType === "solana")?.address;
    api("/api/me/wallets", { body: { evm, sol } }).catch(() => {});
  }, [authenticated, user]);
  if (!ready) return null;
  if (!authenticated) {
    return (
      <div className="open open-page">
        <PixelField />
        <div className="open-box" data-pixel-clear>
          <TomeFace size={132} />
          <div className="open-mark">tome</div>
          <div className="open-line" aria-hidden />
          <p className="open-say">&nbsp;</p>
          <button className="open-go" onClick={login}>Continue with Google</button>
          <div className="open-links"><a href="/terms">Terms</a><a href="/privacy">Privacy</a></div>
        </div>
      </div>
    );
  }
  return <>{children(user?.google?.email ?? user?.email?.address ?? "signed in", logout)}</>;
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

// pages anyone can open without signing in: they render outside the sign-in gate and the sidebar
const PUBLIC = new Set(["/verify", "/privacy", "/terms"]);

// apiBase and privyAppId come from the server at request time (lib/runtime.ts via app/layout.tsx), so a
// built image can be pointed at another API or sign-in app by changing its environment and restarting.
export function Shell({ children, apiBase, privyAppId }: { children: React.ReactNode; apiBase: string; privyAppId: string }) {
  // set before any child renders or runs an effect, on the server and in the browser
  configure({ apiBase });
  const path = usePathname();
  if (PUBLIC.has(path)) return <>{children}</>;
  const body = (who: string, out: () => void) => <Frame who={who} out={out}>{children}</Frame>;
  if (!privyAppId) return <DevGate>{body}</DevGate>;
  return (
    <PrivyProvider appId={privyAppId} config={{ loginMethods: ["google", "email"], embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" }, solana: { createOnLogin: "users-without-wallets" } } }}>
      <PrivyGate>{body}</PrivyGate>
    </PrivyProvider>
  );
}
