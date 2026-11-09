// Calls from the background to the tome API (Hyperliquid connect, status). Auth: the wallet
// sign-in token the side panel stores under tome:session, else the local dev user
// (tome:dev-user, honoured only by an API started with TOME_DEV_AUTH=1).
import { activeNetwork } from './store';

export async function tomeAuthHeaders(): Promise<Record<string, string>> {
  const r = await chrome.storage.local.get(['tome:session', 'tome:dev-user']);
  const token = (r['tome:session'] as { token?: string } | undefined)?.token;
  if (token) return { authorization: `Bearer ${token}` };
  const dev = r['tome:dev-user'];
  return typeof dev === 'string' && dev ? { 'x-tome-user': dev } : {};
}

export async function tomeApi<T = any>(path: string, body?: unknown): Promise<T> {
  const net = await activeNetwork();
  const r = await fetch(`${net.tomeApi}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(await tomeAuthHeaders()),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let j: any = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!r.ok) throw new Error(j?.error ?? (text.slice(0, 200) || `tome API ${r.status}`));
  return j as T;
}
