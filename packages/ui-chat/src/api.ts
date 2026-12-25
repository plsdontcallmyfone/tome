// Talks to the tome API. Shared by the web app and the extension side panel. Auth is a bearer token
// (Privy on the web, a tome access token in the extension) when one is set, else the local dev user
// name (the API only accepts that on 127.0.0.1 with TOME_DEV_AUTH=1).
let API = "http://127.0.0.1:12201";
let WEB = "";
/** Where the API lives, and (extension only) where the web app lives so cards can link to it. */
export function configure(c: { apiBase?: string; webBase?: string }) {
  if (c.apiBase) API = c.apiBase.replace(/\/$/, "");
  if (c.webBase !== undefined) WEB = c.webBase.replace(/\/$/, "");
}
export const apiBase = () => API;
/** Props for a link to a web app page: same tab on the web, a new tab from the extension. */
export function webLink(path: string): { href: string; target?: string; rel?: string } {
  return WEB ? { href: WEB + path, target: "_blank", rel: "noreferrer" } : { href: path };
}

let tokenGetter: (() => Promise<string | null>) | null = null;
export function setTokenGetter(fn: (() => Promise<string | null>) | null) { tokenGetter = fn; }

export function devUser(): string | null {
  try { return localStorage.getItem("tome.dev.user"); } catch { return null; }
}
export function setDevUser(name: string | null) {
  try { if (name) localStorage.setItem("tome.dev.user", name); else localStorage.removeItem("tome.dev.user"); } catch { /* private mode */ }
}

async function headers(): Promise<Record<string, string>> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const t = tokenGetter ? await tokenGetter() : null;
  if (t) h.authorization = `Bearer ${t}`;
  else { const d = devUser(); if (d) h["x-tome-user"] = d; }
  return h;
}

/** fetch, but a network failure says which server could not be reached instead of the browser's "Failed to fetch". */
async function reach(url: string, init: RequestInit): Promise<Response> {
  try { return await fetch(url, init); } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    let host = API; try { host = new URL(API).host; } catch {}
    throw new Error(`Can't reach tome's server (${host || "not set"}). Check your connection${WEB ? ", or the server in Settings" : ""}.`);
  }
}
export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await reach(API + path, { method: init.method ?? (init.body ? "POST" : "GET"), headers: await headers(), body: init.body ? JSON.stringify(init.body) : undefined });
  const j = await r.json().catch(() => ({}));
  // the answer rides along (`body`, `status`) so a caller can read fields beside the message (a refusal's numbers)
  if (!r.ok) throw Object.assign(new Error(typeof j.error === "string" ? j.error : JSON.stringify(j.error ?? r.statusText)), { body: j, status: r.status });
  return j as T;
}

export type SseHandler = (event: string, data: any) => void;

/** POST with a streamed text/event-stream reply (EventSource cannot POST). */
export async function postStream(path: string, body: unknown, on: SseHandler, signal?: AbortSignal): Promise<void> {
  const r = await reach(API + path, { method: "POST", headers: await headers(), body: JSON.stringify(body), signal });
  if (!r.ok || !r.body) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error ?? r.statusText);
  }
  await readSse(r.body, on);
}

export async function getStream(path: string, on: SseHandler, signal?: AbortSignal): Promise<void> {
  const r = await reach(API + path, { headers: await headers(), signal });
  if (!r.ok || !r.body) throw new Error(r.statusText);
  await readSse(r.body, on);
}

async function readSse(body: ReadableStream<Uint8Array>, on: SseHandler) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let ev = "message", data = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event: ")) ev = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (data) { try { on(ev, JSON.parse(data)); } catch { on(ev, data); } }
    }
  }
}

export const usd = (n: number, d = 2) => (Number.isFinite(n) ? n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) }) : "n/a");
export const compactUsd = (n: number) => (Number.isFinite(n) ? "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n) : "n/a");
export const pct = (n: number, d = 2) => (Number.isFinite(n) ? `${n > 0 ? "+" : ""}${n.toFixed(d)}%` : "n/a");
export function price(n: number) {
  if (!Number.isFinite(n)) return "n/a";
  const d = n >= 1000 ? 2 : n >= 1 ? 3 : 5;
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
