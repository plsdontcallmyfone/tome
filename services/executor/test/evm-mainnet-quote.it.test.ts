// Base and Ethereum (migration 0036) quote against the REAL mainnet Uniswap v3 QuoterV2, read only: eth_call and
// eth_chainId through public RPCs, no transaction is built for a key, signed or sent. Also: an EVM buy that
// leaves the network out goes to evm.default_network (Arbitrum): the request is quoted for real, nothing is prepared.
// ETH is priced at the real Hyperliquid mainnet ETH mark (a public read), as in production.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/evm-mainnet-quote.it.test.ts
import { beforeAll, afterAll, expect, test } from "vitest";
import { one, q } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { evmNet, evmQuote, requestTrade, setEvmEthUsd } from "../src/index.ts";

let userId = "";

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  setEvmEthUsd(null);
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`em${Date.now()}`]))!.id;
});
afterAll(async () => {
  // leave nothing open in tome_test: the engine's watcher prices every open position
  await q("update positions set closed_at = now() where closed_at is null and account_id in (select id from accounts where user_id = $1)", [userId]);
});

for (const network of ["base", "ethereum"] as const) {
  test(`${network}: the configured addresses answer on chain and a USDC buy quotes through QuoterV2 (read only)`, async () => {
    const net = await evmNet(network);
    expect(net.chainId).toBe(network === "base" ? 8453 : 1);
    const qd = await evmQuote({ network, token: net.usdc, side: "buy", usd: 100 });
    expect(qd.network).toBe(network);
    expect(qd.pay).toBe("ETH");
    // $100 of ETH buys about 100 USDC (the pool fee and impact are small at this size)
    expect(qd.tokens).toBeGreaterThan(95);
    expect(qd.tokens).toBeLessThan(105);
    expect(net.feeTiers).toContain(qd.feeTier);
    const qs = await evmQuote({ network, token: net.usdc, side: "sell", amount: 50 });
    expect(qs.receive).toBe("ETH");
    expect(qs.usd).toBeGreaterThan(45);
  }, 60_000);
}

test("an EVM buy that leaves the network out goes to Arbitrum (evm.default_network); asking quotes it and writes nothing", async () => {
  const arb = await evmNet("arbitrum");
  const address = "0x" + "ab".repeat(20);
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled) values ($1,'evm_pk','Test key','evm:arbitrum',$2,'web',true) returning id", [userId, address]))!.id;
  await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'evm','arbitrum',$2,$2,$3)", [userId, address, keyId]);
  const action: Action = { id: `e-${Date.now()}`, venue: "evm", kind: "buy", market: arb.usdc, size: { usd: 20 }, label: "Buy USDC" };
  const limits: Limits = { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 1, maxRuns: 1 };
  const r = await requestTrade({ userId, source: "chat", action, limits, plan: "a buy with no network named" });
  expect(r.order).toMatchObject({ venue: "evm", network: "arbitrum", plugin: "uniswap", mode: "live", key_address: address });
  expect(r.status).toBe("pending");
}, 60_000);
