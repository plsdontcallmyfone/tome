// The websocket client against a local mock server (port 12230): mids arrive, go stale, and the client
// reconnects and resubscribes after the server drops it.
import { test, expect, afterAll } from "vitest";
import { WebSocketServer } from "ws";
import { HlWs } from "../src/ws";

const PORT = 12230;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let subs: any[] = [];
function serve() {
  const wss = new WebSocketServer({ port: PORT, host: "127.0.0.1" });
  wss.on("connection", (s) => {
    s.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.method === "ping") return s.send(JSON.stringify({ channel: "pong" }));
      if (m.method !== "subscribe") return;
      subs.push(m.subscription);
      s.send(JSON.stringify({ channel: "subscriptionResponse", data: m }));
      if (m.subscription.type === "allMids") s.send(JSON.stringify({ channel: "allMids", data: { mids: { BTC: "100.5" }, ...(m.subscription.dex ? { dex: m.subscription.dex } : {}) } }));
      if (m.subscription.type === "userFills") s.send(JSON.stringify({ channel: "userFills", data: { isSnapshot: true, user: m.subscription.user, fills: [{ coin: "ETH", px: "1", sz: "2", side: "B", time: 1, tid: 7, oid: 9 }] } }));
    });
  });
  return wss;
}
const close = (wss: WebSocketServer) => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); });

let wss = serve();
const client = new HlWs({ url: `ws://127.0.0.1:${PORT}`, staleMs: 400, backoffMinMs: 50, backoffMaxMs: 200, pingMs: 100 });
afterAll(async () => { client.stop(); await close(wss); });

test("mids and fills arrive, then mids go stale", async () => {
  const fills: any[] = [];
  client.start();
  client.subscribeMids();
  client.subscribeMids("xyz");
  client.subscribeUserFills("0xAbC", (f, snap) => fills.push({ f, snap }));
  await expect.poll(() => client.mids()?.BTC).toBe("100.5");
  expect(client.mids("xyz")?.BTC).toBe("100.5");
  await expect.poll(() => fills.length).toBe(1);
  expect(fills[0].snap).toBe(true);
  expect(fills[0].f[0].tid).toBe(7);
  await sleep(450);
  expect(client.mids()).toBeNull(); // nothing fresh: callers fall back to REST
});

test("reconnects with backoff and resubscribes everything", async () => {
  const before = client.opens;
  subs = [];
  await close(wss);
  await sleep(120);
  expect(client.connected).toBe(false);
  expect(client.mids()).toBeNull();
  wss = serve();
  await expect.poll(() => client.opens, { timeout: 3000 }).toBe(before + 1);
  await expect.poll(() => subs.length, { timeout: 2000 }).toBe(3);
  expect(subs.map((s) => s.type).sort()).toEqual(["allMids", "allMids", "userFills"]);
  await expect.poll(() => client.mids()?.BTC).toBe("100.5");
});

test("stop ends reconnecting", async () => {
  client.stop();
  const n = client.opens;
  await sleep(300);
  expect(client.opens).toBe(n);
  expect(client.connected).toBe(false);
});
