// The side panel's sign-in: a tome access token and the name it belongs to, kept in
// chrome.storage.local. The token comes from connecting this browser (connect.ts) or from an access
// key the user pastes. Where the API lives is fixed when the extension is built (TOME_API).
declare const TOME_API: string;

export const API_BASE: string = TOME_API.replace(/\/$/, '');

export interface Session {
  token: string;
  who: string;
}
const KEY = 'tome:session';
const DEV = 'tome:dev-user';

/** The web app that goes with this API (the connect page, and the pages cards link to). */
export function webBaseFor(api: string): string {
  const u = new URL(api);
  if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.port === '12201')
    return `${u.protocol}//${u.hostname}:12200`;
  return u.origin.replace('://api.', '://');
}

export async function loadSession(): Promise<Session | null> {
  const r = await chrome.storage.local.get(KEY);
  const s = r[KEY] as Partial<Session> | undefined;
  return s && typeof s.token === 'string' ? { token: s.token, who: s.who ?? '' } : null;
}
export async function saveSession(s: Session) {
  await chrome.storage.local.set({ [KEY]: s });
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

/** Does the API still accept this token? Only a clear "no" (401) counts; an API that is down does not. */
export async function tokenRejected(api: string, token: string): Promise<boolean> {
  try {
    const r = await fetch(`${api}/api/me`, { headers: { authorization: `Bearer ${token}` } });
    return r.status === 401;
  } catch {
    return false;
  }
}

export const looksLikeKey = (s: string) => /^tome_[A-Za-z0-9_-]{20,}$/.test(s);

/** Sign in with an access key made on the web app's Keys page. */
export async function signInWithKey(api: string, key: string): Promise<Session> {
  const token = key.trim();
  if (!looksLikeKey(token)) throw new Error('An access key starts with tome_');
  let r: Response;
  try {
    r = await fetch(`${api}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    throw new Error('tome is not reachable. Try again.');
  }
  if (r.status === 401) throw new Error('That key is not valid, or it was revoked.');
  if (!r.ok) throw new Error('tome could not check that key. Try again.');
  const j = (await r.json().catch(() => ({}))) as {
    user?: { id?: string; username?: string | null };
  };
  const who = j.user?.username ?? (j.user?.id ? `user ${j.user.id.slice(0, 8)}` : '');
  const s: Session = { token, who };
  await saveSession(s);
  return s;
}
