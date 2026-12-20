#!/usr/bin/env node
// Does Privy allow Google sign-in on the web address the pointer names? Privy lists the domains allowed to embed
// its sign-in in a frame-ancestors header; a web origin missing there means "Continue with Google" does nothing.
//   node scripts/privy-check.mjs            (web address from the live pointer; or pass one: https://tome.example)
import { readFileSync } from 'node:fs';
import os from 'node:os';

const POINTER = 'https://plsdontcallmyfone.github.io/tome/tome.json';
let web = process.argv[2];
if (!web) {
  const p = await (await fetch(POINTER, { cache: 'no-store' })).json();
  web = p.web ?? p.api.replace('://api.', '://');
}
web = new URL(web).origin;
const env = readFileSync(`${os.homedir()}/.config/tome/privy.env`, 'utf8');
const app = /^PRIVY_APP_ID=(.+)$/m.exec(env)?.[1]?.trim();
if (!app) throw new Error('no PRIVY_APP_ID in ~/.config/tome/privy.env');
const res = await fetch(`https://auth.privy.io/apps/${app}/embedded-wallets`);
const csp = res.headers.get('content-security-policy') ?? '';
const allowed = (/frame-ancestors([^;]*)/.exec(csp)?.[1] ?? '').trim().split(/\s+/).filter(s => s.startsWith('http'));
if (!allowed.length) { console.log(`privy-check: could not read Privy's allowed domains (HTTP ${res.status})`); process.exit(2); }
const ok = allowed.includes(web);
console.log(ok ? `privy-check: OK, ${web} is allowed: Google sign-in can open there`
  : `privy-check: NOT ALLOWED, add ${web} in the Privy dashboard (allowed domains). Allowed now: ${allowed.filter(a => a.includes('tome')).join(', ') || 'no tome domain'}`);
process.exit(ok ? 0 : 1);
