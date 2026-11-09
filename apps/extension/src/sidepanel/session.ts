// Signing in to tome from the side panel: the wallet signs tome's sign-in text with the selected Solana
// account (after its own approval window), the API checks it and returns a session token, stored under
// tome:session where the wallet's Hyperliquid tab also reads it.
import type { PublicAccount } from '@shared/tome/types';

import { call } from '@app/query/tome/api';

export interface Session {
  token: string;
  address: string;
}
const KEY = 'tome:session';
const DEV = 'tome:dev-user';

export async function apiBase(): Promise<string> {
  const s = await call<{ network: { tomeApi: string } }>('state');
  return s.network.tomeApi.replace(/\/$/, '');
}

/** The web app that goes with this API (cards link to idea and strategy pages there). */
export function webBaseFor(api: string): string {
  const u = new URL(api);
  if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.port === '12201')
    return `${u.protocol}//${u.hostname}:12200`;
  return u.origin.replace('://api.', '://');
}

export async function loadSession(): Promise<Session | null> {
  const r = await chrome.storage.local.get(KEY);
  return (r[KEY] as Session | undefined) ?? null;
}
export async function devUserName(): Promise<string | null> {
  const r = await chrome.storage.local.get(DEV);
  return (r[DEV] as string | undefined) ?? null;
}
export async function setDevUserName(name: string | null) {
  if (name) await chrome.storage.local.set({ [DEV]: name });
  else await chrome.storage.local.remove(DEV);
}
export async function signOut() {
  await chrome.storage.local.remove([KEY, DEV]);
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export async function signIn(api: string): Promise<Session> {
  const acct = await call<PublicAccount | null>('selectedAccount');
  if (!acct) throw new Error('Unlock your wallet first (Wallet tab).');
  const nr = await fetch(`${api}/api/auth/nonce`);
  if (!nr.ok) throw new Error(`tome is not reachable at ${api}`);
  const n = (await nr.json()) as {
    nonce: string;
    issuedAt: string;
    expiresAt: string;
    template: string;
  };
  const text = n.template.replace('<address>', acct.address);
  const signed = await call<{ address: string; signature: string }>('signLoginMessage', { text });
  const r = await fetch(`${api}/api/auth/wallet`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      address: signed.address,
      nonce: n.nonce,
      issuedAt: n.issuedAt,
      expiresAt: n.expiresAt,
      signature: base58(fromB64(signed.signature)),
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j.error === 'string' ? j.error : 'sign-in failed');
  const s: Session = { token: j.token, address: signed.address };
  await chrome.storage.local.set({ [KEY]: s });
  return s;
}
