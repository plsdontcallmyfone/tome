// Hyperliquid websocket: live mids (allMids, per dex) and a user's fills. Read-only and public.
// Reconnects with backoff and resubscribes; callers treat it as a faster source next to REST:
// `mids()` returns null when the socket is down or its last update is stale, and they fall back.
import type { Network } from "./client";

export const wsUrlFor = (n: Network) => (n === "mainnet" ? "wss://api.hyperliquid.xyz/ws" : "wss://api.hyperliquid-testnet.xyz/ws");

export interface HlWsOptions {
  url: string;
  /** mids older than this are not served (default 10 s) */
  staleMs?: number;
  /** reconnect delay doubles from min to max (defaults 500 ms, 30 s) */
  backoffMinMs?: number;
  backoffMaxMs?: number;
  /** ping interval; Hyperliquid drops idle sockets after 60 s (default 30 s) */
  pingMs?: number;
  log?: (s: string) => void;
}

export interface WsFill { coin: string; px: string; sz: string; side: string; time: number; tid: number; oid: number; dir?: string; closedPnl?: string; hash?: string; [k: string]: unknown }
type Sub = { type: "allMids"; dex?: string } | { type: "userFills"; user: string };
const keyOf = (s: Sub) => (s.type === "allMids" ? `allMids:${s.dex ?? ""}` : `userFills:${s.user.toLowerCase()}`);

export class HlWs {
  private ws: WebSocket | null = null;
  private subs = new Map<string, Sub>();
  private fillHandlers = new Map<string, Set<(fills: WsFill[], snapshot: boolean) => void>>();
  private midsByDex = new Map<string, { at: number; mids: Record<string, string> }>();
  private stopped = true;
  private delay: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  /** how many times the socket has opened; tests and health checks read it */
  opens = 0;

  constructor(private readonly o: HlWsOptions) {
    this.delay = o.backoffMinMs ?? 500;
  }

  static forNetwork(n: Network, o: Omit<HlWsOptions, "url"> = {}) {
    return new HlWs({ url: wsUrlFor(n), ...o });
  }

  get connected() { return this.ws?.readyState === WebSocket.OPEN; }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.ping) clearInterval(this.ping);
    this.timer = this.ping = null;
    try { this.ws?.close(); } catch { /* already closed */ }
    this.ws = null;
  }

  /** Live mids for a dex ("" is the main exchange). Subscribes on first use. */
  subscribeMids(dex = "") {
    this.add({ type: "allMids", ...(dex ? { dex } : {}) });
  }

  /** Fresh mids for a dex, or null when there is nothing recent enough to trust. */
  mids(dex = ""): Record<string, string> | null {
    const m = this.midsByDex.get(dex);
    if (!m || !this.connected) return null;
    return Date.now() - m.at <= (this.o.staleMs ?? 10_000) ? m.mids : null;
  }

  /** A user's fills as they happen. The first message after (re)connecting is a snapshot of recent fills. Returns an unsubscribe. */
  subscribeUserFills(user: string, on: (fills: WsFill[], snapshot: boolean) => void): () => void {
    const sub: Sub = { type: "userFills", user: user.toLowerCase() };
    const k = keyOf(sub);
    const set = this.fillHandlers.get(k) ?? new Set();
    set.add(on);
    this.fillHandlers.set(k, set);
    this.add(sub);
    return () => {
      set.delete(on);
      if (set.size === 0) {
        this.fillHandlers.delete(k);
        this.subs.delete(k);
        this.send({ method: "unsubscribe", subscription: sub });
      }
    };
  }

  private add(s: Sub) {
    const k = keyOf(s);
    if (this.subs.has(k)) return;
    this.subs.set(k, s);
    this.send({ method: "subscribe", subscription: s });
  }

  private send(msg: unknown) {
    if (this.connected) this.ws!.send(JSON.stringify(msg));
  }

  private open() {
    if (this.stopped) return;
    let ws: WebSocket;
    try { ws = new WebSocket(this.o.url); } catch (e) { this.o.log?.(`ws open failed: ${(e as Error).message}`); return this.retry(); }
    this.ws = ws;
    ws.onopen = () => {
      this.opens++;
      this.delay = this.o.backoffMinMs ?? 500;
      for (const s of this.subs.values()) ws.send(JSON.stringify({ method: "subscribe", subscription: s }));
      if (this.ping) clearInterval(this.ping);
      this.ping = setInterval(() => this.send({ method: "ping" }), this.o.pingMs ?? 30_000);
    };
    ws.onmessage = (ev) => {
      let j: any;
      try { j = JSON.parse(String(ev.data)); } catch { return; }
      if (j?.channel === "allMids" && j.data?.mids) this.midsByDex.set(String(j.data.dex ?? ""), { at: Date.now(), mids: j.data.mids });
      else if (j?.channel === "userFills" && j.data?.user && Array.isArray(j.data.fills)) {
        const hs = this.fillHandlers.get(`userFills:${String(j.data.user).toLowerCase()}`);
        if (hs) for (const h of hs) { try { h(j.data.fills, Boolean(j.data.isSnapshot)); } catch (e) { this.o.log?.(`fill handler: ${(e as Error).message}`); } }
      }
    };
    // a refused connection may report only an error, a dropped one only a close: either ends this socket once
    const ended = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.ping) clearInterval(this.ping);
      this.ping = null;
      try { ws.close(); } catch { /* never opened */ }
      this.retry();
    };
    ws.onerror = ended;
    ws.onclose = ended;
  }

  private retry() {
    if (this.stopped) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, this.o.backoffMaxMs ?? 30_000);
    this.o.log?.(`ws closed, reconnecting in ${wait} ms`);
    this.timer = setTimeout(() => this.open(), wait);
  }
}
