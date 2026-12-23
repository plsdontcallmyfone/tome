"use client";
// Every sign-up and log-in screen, whatever your sign-in state (owner 2026-12-23: "need to be able to manage and
// see all flows"). A preview: the buttons move between screens, but nothing is stored, sent or signed in, and
// no wallet or vault is touched. Linkable: /flows?s=phrase. Renders outside the sign-in gate (PUBLIC in shell.tsx).
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Onboarding, type Start, type WalletActions } from "@/components/onboarding";
import "./flows.css";

const SCREENS: { id: string; group: string; label: string; start: Start }[] = [
  { id: "hello", group: "Sign up", label: "1. Hello", start: { step: 0 } },
  { id: "about", group: "Sign up", label: "2. Name and email", start: { step: 1 } },
  { id: "wallets", group: "Sign up", label: "3. Wallets", start: { step: 2, name: "Sam" } },
  { id: "phrase", group: "Sign up", label: "3a. Recovery phrase", start: { step: 2, name: "Sam", wallet: "phrase" } },
  { id: "password", group: "Sign up", label: "3b. Password", start: { step: 2, name: "Sam", wallet: "password" } },
  { id: "signup-code", group: "Sign up", label: "3c. Email code", start: { step: 2, name: "Sam", email: "sam@example.com", wallet: "code" } },
  { id: "where", group: "Sign up", label: "4. Extension or web", start: { step: 3, name: "Sam" } },
  { id: "login", group: "Log in", label: "Ways to log in", start: { login: true } },
  { id: "login-email", group: "Log in", label: "Email", start: { login: true, logIn: "email" } },
  { id: "login-code", group: "Log in", label: "Email code", start: { login: true, logIn: "code" } },
  { id: "login-phrase", group: "Log in", label: "Recovery phrase", start: { login: true, logIn: "phrase" } },
];

function Flows() {
  const router = useRouter();
  const id = useSearchParams().get("s") ?? "hello";
  const at = Math.max(0, SCREENS.findIndex((s) => s.id === id));
  const screen = SCREENS[at]!;
  const [signedIn, setSignedIn] = useState(false);
  const [round, setRound] = useState(0);
  const open = (i: number) => { setSignedIn(false); setRound((r) => r + 1); router.replace(`/flows?s=${SCREENS[(i + SCREENS.length) % SCREENS.length]!.id}`); };
  // pretend actions: they only move the preview along
  const pause = () => new Promise((r) => setTimeout(r, 500));
  const actions: WalletActions = {
    connect: async () => { await pause(); setSignedIn(true); },
    fromPhrase: async (_p, _pw, email) => { await pause(); if (email) return "code"; setSignedIn(true); return "done"; },
    sendCode: async () => { await pause(); },
    verify: async () => { await pause(); setSignedIn(true); },
    logIn: () => {},
    google: () => {},
  };
  return (
    <>
      <Onboarding key={`${screen.id}-${round}`} preview={screen.start} actions={actions} signedIn={signedIn} addresses={{}} extensionUrl="" onOpenWeb={() => open(0)} />
      <nav className="fl-bar" aria-label="Flow screens">
        <span className="fl-tag">Preview</span>
        <button type="button" onClick={() => open(at - 1)} aria-label="Previous screen">‹</button>
        <select value={screen.id} onChange={(e) => open(SCREENS.findIndex((s) => s.id === e.target.value))} aria-label="Screen">
          {["Sign up", "Log in"].map((g) => (
            <optgroup key={g} label={g}>{SCREENS.filter((s) => s.group === g).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</optgroup>
          ))}
        </select>
        <button type="button" onClick={() => open(at + 1)} aria-label="Next screen">›</button>
        <a href="/chat">Exit</a>
      </nav>
    </>
  );
}

export default function FlowsPage() {
  return <Suspense><Flows /></Suspense>;
}
