// The side panel's sign-in: a tome access token and the name it belongs to, kept in
// chrome.storage.local. The token comes from connecting this browser (connect.ts) or from an access
// key the user pastes.
//
// Where the API lives is decided when the panel starts, not only when it is built, so a store copy can
// be pointed at a new server without a new upload. First match wins:
//   1. the user's own choice (Settings > Server), chrome.storage.local `tome:server`
//   2. the pointer file at TOME_CONFIG_URL (a build constant, https only, may be empty): {"api": "...", "web": "..."}
//      The last good answer is kept in `tome:server-remote`, so a pointer that is down changes nothing.
//   3. the build default TOME_API
// Whoever controls the pointer decides where every copy connects, so host it somewhere only the owner can edit.
declare const TOME_API: string;
declare const TOME_CONFIG_URL: string;

export interface Server {
  api: string;
  web: string;
}
const OVERRIDE = 'tome:server';
const REMOTE = 'tome:server-remote';
const trim = (u: string) => u.trim().replace(/\/+$/, '');

export const BUILD_API: string = trim(TOME_API);
export const CONFIG_URL: string = trim(TOME_CONFIG_URL);
/** The API in use. A live binding: resolveServer() and setServer() change it. */
export let API_BASE: string = BUILD_API;
/** The web app that goes with API_BASE (connect page, Keys page, links on cards). */
export let WEB_BASE: string = webBaseFor(BUILD_API);
/** Where API_BASE came from: 'user', 'pointer' or 'build'. */
export let SERVER_SOURCE: 'user' | 'pointer' | 'build' = 'build';

/** A usable server from untrusted input, or null. http is only allowed for this machine. */
export function parseServer(v: unknown): Server | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.api !== 'string') return null;
  try {
    const api = new URL(trim(o.api));
    const local = api.hostname === '127.0.0.1' || api.hostname === 'localhost';
    if (api.protocol !== 'https:' && !(local && api.protocol === 'http:')) return null;
    const apiS = trim(api.origin + api.pathname);
    let web = webBaseFor(apiS);
    if (typeof o.web === 'string' && o.web.trim()) {
      const w = new URL(trim(o.web));
      if (w.protocol !== 'https:' && !(local && w.protocol === 'http:')) return null;
      web = w.origin;
    }
    return { api: apiS, web };
  } catch {
    return null;
  }
}

function use(s: Server, source: typeof SERVER_SOURCE) {
  API_BASE = s.api;
  WEB_BASE = s.web;
  SERVER_SOURCE = source;
}

/** Decide which server to talk to. Call once when the panel starts, before any API call. */
export async function resolveServer(fetcher: typeof fetch = fetch): Promise<Server> {
  const r = await chrome.storage.local.get([OVERRIDE, REMOTE]);
  const mine = parseServer(r[OVERRIDE]);
  if (mine) {
    use(mine, 'user');
    return mine;
  }
  if (CONFIG_URL.startsWith('https://')) {
    try {
      const res = await fetcher(CONFIG_URL, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      const got = res.ok ? parseServer(await res.json()) : null;
      if (got) {
        await chrome.storage.local.set({ [REMOTE]: got });
        use(got, 'pointer');
        return got;
      }
    } catch {
      /* pointer down: fall back to the last good answer */
    }
    const kept = parseServer(r[REMOTE]);
    if (kept) {
      use(kept, 'pointer');
      return kept;
    }
  }
  const b = { api: BUILD_API, web: webBaseFor(BUILD_API) };
  use(b, 'build');
  return b;
}

/** The user picks a server (null goes back to the pointer or the build default). Signs out: a token belongs to one server. */
export async function setServer(s: Server | null) {
  if (s) await chrome.storage.local.set({ [OVERRIDE]: s });
  else await chrome.storage.local.remove(OVERRIDE);
  await signOut();
}

/** Is there a tome API at this address? */
export async function checkServer(api: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await fetcher(`${api}/api/health`, { signal: AbortSignal.timeout(5000) });
    return r.ok && (await r.json()).ok === true;
  } catch {
    return false;
  }
}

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
