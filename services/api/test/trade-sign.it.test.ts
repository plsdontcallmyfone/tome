// Approve, sign, submit through the API routes (docs/VAULT.md V2), against tome_test. The key is made
// here (the "device") and only its address is registered. Hyperliquid's testnet endpoints are replaced
// at the network edge: /info answers from a table and /exchange records what the server relayed, so the
// whole server path runs (routes, executor, packages/hl) and nothing reaches the exchange.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test
import { test, expect, beforeAll, afterAll, vi } from "vitest";
import crypto from "node:crypto";
import { q, one } from "@tome/db";
import { TESTNET_API_URL, privateKeyToAddress, signL1Action } from "@tome/hl";
import { requestTrade } from "@tome/executor";
import { tradeRoutes } from "../src/trade-routes.ts";
import { limitsRoutes } from "../src/limits-routes.ts";

const PX = 2500;
const device = (() => { const privateKey = "0x" + crypto.randomBytes(32).toString("hex"); return { privateKey, address: privateKeyToAddress(privateKey).toLowerCase() }; })();
let userId = "", otherId = "";
const events: any[] = [];
const notify = (u: string, e: any) => { if (u === userId) events.push(e); };
const json = (res: any, code: number, body: unknown) => { res.code = code; res.body = body; };
const readBody = async (req: any) => req.payload ?? {};
const routes = [...tradeRoutes(json, readBody, notify), ...limitsRoutes(json, readBody, notify)];

async function call(method: string, path: string, payload?: unknown, as = userId): Promise<{ code: number; body: any }> {
  const url = new URL(path, "http://x");
  for (const [m, re, h] of routes) {
    const match = url.pathname.match(re);
    if (m !== method || !match) continue;
    const res: any = { setHeader() {} };
    await (h as any)({ url: path, payload }, res, { userId: as }, match);
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}

/** Everything the server posted to Hyperliquid's exchange endpoint. */
const exchange: any[] = [];
const realFetch = globalThis.fetch;
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  process.env.TOME_TELEGRAM_ENV = "/nonexistent/telegram.env";
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = String(typeof input === "string" ? input : input?.url ?? input);
    if (!url.startsWith(TESTNET_API_URL)) return realFetch(input, init);
    const b = JSON.parse(String(init?.body ?? "{}"));
    const answer = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url.endsWith("/exchange")) {
      exchange.push(b);
      if (b.action.type !== "order") return answer({ status: "ok", response: { type: "default" } });
      return answer({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: b.action.orders[0].s, avgPx: String(PX), oid: 9000 + exchange.length } }, ...b.action.orders.slice(1).map(() => "waitingForFill")] } } });
    }
    switch (b.type) {
      case "meta": return answer({ universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, { name: "ETH", szDecimals: 4, maxLeverage: 25 }] });
      case "allMids": return answer({ ETH: String(PX), BTC: "60000" });
      case "activeAssetData": return answer({ leverage: { type: "cross", value: 2 } });
      case "frontendOpenOrders": return answer([]);
      default: return answer(null);
    }
  });
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ts${Date.now()}`]))!.id;
  otherId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`to${Date.now()}`]))!.id;
  const key = await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Route test key','hyperliquid:testnet',$2,'extension',true,now()) returning id", [userId, device.address]);
  await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3)", [userId, device.address, key!.id]);
});
afterAll(() => { vi.unstubAllGlobals(); });

const ask = (id: string) => requestTrade({
  userId, source: "chat", mode: "live", limits: { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 5, maxRuns: 1 },
  action: { id, venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, targetPct: 20, label: "Long ETH 2x with $20", network: "testnet" },
  plan: "ETH held its range low twice today. Long with a stop and a target.",
}, { notify });
const signIt = (s: { action: any; nonce: number }, key = device) => signL1Action(key.privateKey, s.action, null, s.nonce, null, false);

test("approve returns the payload to sign, submit relays it with the device's signature, and the fill is recorded", async () => {
  const r = await ask("route-1");
  const a = await call("POST", `/api/trades/${r.id}/approve`, {});
  expect(a.code).toBe(200);
  expect(Object.keys(a.body).sort()).toEqual(["sign", "status", "summary", "trade"]);
  expect(a.body.status).toBe("sign");
  expect(Object.keys(a.body.sign).sort()).toEqual(["action", "expiresAt", "keyAddress", "network", "nonce", "vaultAddress", "venue"]);
  expect(a.body.sign).toMatchObject({ venue: "hyperliquid", network: "testnet", keyAddress: device.address, vaultAddress: null });
  expect(a.body.sign.action.grouping).toBe("normalTpsl");
  expect(a.body.sign.action.orders.map((o: any) => Object.keys(o.t)[0])).toEqual(["limit", "trigger", "trigger"]);
  expect(a.body.sign.action.orders.slice(1).map((o: any) => [o.t.trigger.tpsl, o.t.trigger.triggerPx, o.r, o.b])).toEqual([["sl", "2375", true, false], ["tp", "2750", true, false]]);
  expect(a.body.summary.every((l: unknown) => typeof l === "string")).toBe(true);
  expect(a.body.trade).toMatchObject({ id: r.id, status: "approved", awaitingSignature: true, keyAddress: device.address });
  expect((await call("GET", `/api/trades/${r.id}`)).body).toMatchObject({ status: "approved", awaitingSignature: true });
  expect(exchange).toEqual([]);

  // what a device does: the payload arrived as JSON; sign it and post the signature
  const sign = JSON.parse(JSON.stringify(a.body.sign));
  // wrong key, junk and somebody else's session are refused and nothing is sent
  const thief = { privateKey: "0x" + crypto.randomBytes(32).toString("hex") };
  const bad = await call("POST", `/api/trades/${r.id}/submit`, { signature: signIt(sign, thief as any) });
  expect(bad.code).toBe(400);
  expect(bad.body.error).toMatch(/was not signed by .* the key registered for this account/);
  expect((await call("POST", `/api/trades/${r.id}/submit`, {})).code).toBe(400);
  expect((await call("POST", `/api/trades/${r.id}/submit`, { signature: signIt(sign) }, otherId)).code).toBe(404);
  expect(exchange).toEqual([]);

  const sig = signIt(sign);
  const done = await call("POST", `/api/trades/${r.id}/submit`, { signature: sig });
  expect(done.code, JSON.stringify(done.body)).toBe(200);
  expect(done.body).toMatchObject({ id: r.id, status: "executed", awaitingSignature: false, result: { ok: true, status: "filled", fill_px: PX, fill_sz: 0.016, stop_px: 2375, target_px: 2750, exits_on_venue: true } });
  expect(typeof done.body.latencyMs).toBe("number");
  // the exchange got exactly the prepared action, the device's signature, and no vault address
  expect(exchange.length).toBe(1);
  expect(JSON.stringify(exchange[0])).toBe(JSON.stringify({ action: a.body.sign.action, nonce: a.body.sign.nonce, signature: sig, vaultAddress: null, expiresAfter: null }));
  const pos = await one<any>("select * from positions where id = $1", [done.body.result.positionId]);
  expect(pos).toMatchObject({ mode: "live", venue: "hyperliquid", market: "ETH", exits_on_venue: true });
  // twice is safe
  expect((await call("POST", `/api/trades/${r.id}/submit`, { signature: sig })).body.status).toBe("executed");
  expect(exchange.length).toBe(1);
});

test("an expired payload answers 410, a request that is not awaiting a signature 409", async () => {
  const r = await ask("route-2");
  const pending = await call("POST", `/api/trades/${r.id}/submit`, { signature: { r: "0x1", s: "0x1", v: 27 } });
  expect(pending.code).toBe(409);
  expect(pending.body.error).toBe("This request is not waiting for a signature.");
  const a = await call("POST", `/api/trades/${r.id}/approve`, {});
  await q("update trade_requests set prepared = jsonb_set(prepared, '{expiresAt}', to_jsonb((now() - interval '1 second')::text)) where id = $1", [r.id]);
  const late = await call("POST", `/api/trades/${r.id}/submit`, { signature: signIt(a.body.sign) });
  expect(late.code).toBe(410);
  expect(late.body.error).toBe("This signature request expired. Approve again to get a fresh one.");
  // reject still works on a request that was approved but never signed
  expect((await call("POST", `/api/trades/${r.id}/reject`, {})).body.status).toBe("rejected");
  expect((await call("POST", `/api/trades/${r.id}/submit`, { signature: signIt(a.body.sign) })).code).toBe(409);
  expect(exchange.length).toBe(1);
});

test("POST /api/kill says how many live positions still need a device signature and hands back the requests to sign", async () => {
  const k = await call("POST", "/api/kill", {});
  expect(k.code).toBe(200);
  expect(k.body).toMatchObject({ needsSignature: 1, closed: [], failed: [], solana: null });
  expect(k.body.signRequests.length).toBe(1);
  expect(k.body.detail).toMatch(/1 live position is still open: it needs a signature from a device that holds the key/);
  expect(exchange.length).toBe(1); // nothing was sent: the server cannot sign a close
  const req = (await call("GET", `/api/trades/${k.body.signRequests[0]}`)).body;
  expect(req).toMatchObject({ kind: "close", urgent: true, status: "pending", keyAddress: device.address });
  expect(events.some((e) => e.type === "trade_request" && e.urgent && e.requestId === req.id)).toBe(true);
  // the device approves and signs the close
  const a = await call("POST", `/api/trades/${req.id}/approve`, {});
  expect(a.body.status).toBe("sign");
  expect(a.body.sign.action.orders).toEqual([{ a: 1, b: false, p: "2475", s: "0.016", r: true, t: { limit: { tif: "Ioc" } } }]);
  const done = await call("POST", `/api/trades/${req.id}/submit`, { signature: signIt(a.body.sign) });
  expect(done.body.status, JSON.stringify(done.body)).toBe("executed");
  expect((await q("select 1 from positions p join accounts a on a.id = p.account_id where a.user_id = $1 and p.closed_at is null", [userId])).length).toBe(0);
  expect((await call("POST", "/api/kill", {})).body).toMatchObject({ needsSignature: 0, detail: "Stopped 0 strategies, closed 0 positions." });
});
