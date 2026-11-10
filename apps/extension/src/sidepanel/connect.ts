// Connect this browser. The panel makes a secret (the verifier) and sends only its hash (the
// challenge); the API answers with a short code. The user approves that code on the web app, signed in
// there, and the panel trades the secret for its access token. The secret stays in
// chrome.storage.session, so a panel that is closed and reopened picks the same request up again.
import { type Session, saveSession } from './session';

const KEY = 'tome:connect';
export const CONNECT_TTL_MS = 10 * 60 * 1000;
export const CONNECT_POLL_MS = 2000;

export interface PendingConnect {
  verifier: string;
  challenge: string;
  code: string;
  startedAt: number;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** 32 random bytes, base64url. */
export function newVerifier(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Lowercase hex sha256 of the verifier text: what the API and the connect page see. */
export async function challengeFor(verifier: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export const connectUrl = (webBase: string, challenge: string) =>
  `${webBase.replace(/\/$/, '')}/connect?c=${challenge}`;

export const connectExpired = (p: PendingConnect, now = Date.now()) =>
  now - p.startedAt >= CONNECT_TTL_MS;

export async function pendingConnect(): Promise<PendingConnect | null> {
  const r = await chrome.storage.session.get(KEY);
  const p = (r[KEY] as PendingConnect | undefined) ?? null;
  if (p && connectExpired(p)) {
    await clearConnect();
    return null;
  }
  return p;
}
export async function clearConnect() {
  await chrome.storage.session.remove(KEY);
}

/** Registers a new request with the API and remembers it. The caller opens the connect page. */
export async function startConnect(api: string): Promise<PendingConnect> {
  const verifier = newVerifier();
  const challenge = await challengeFor(verifier);
  let r: Response;
  try {
    r = await fetch(`${api}/api/auth/connect/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ challenge }),
    });
  } catch {
    throw new Error('tome is not reachable. Try again.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || typeof j.code !== 'string')
    throw new Error(typeof j.error === 'string' ? j.error : 'tome could not start connecting.');
  const p: PendingConnect = { verifier, challenge, code: j.code, startedAt: Date.now() };
  await chrome.storage.session.set({ [KEY]: p });
  return p;
}

export type ClaimResult =
  | { status: 'ok'; session: Session }
  | { status: 'pending' }
  | { status: 'gone'; error: string };

/** One poll. Anything but a clear yes (200) or a clear no (410) means keep waiting. */
export async function claimConnect(api: string, p: PendingConnect): Promise<ClaimResult> {
  let r: Response;
  try {
    r = await fetch(`${api}/api/auth/connect/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verifier: p.verifier }),
    });
  } catch {
    return { status: 'pending' };
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 200 && typeof j.token === 'string') {
    const session: Session = { token: j.token, who: typeof j.who === 'string' ? j.who : '' };
    await saveSession(session);
    await clearConnect();
    return { status: 'ok', session };
  }
  if (r.status === 410) {
    await clearConnect();
    return {
      status: 'gone',
      error:
        typeof j.error === 'string'
          ? j.error
          : 'This connect request expired. Press Connect again.',
    };
  }
  return { status: 'pending' };
}
