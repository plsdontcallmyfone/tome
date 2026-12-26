// Every trade is live (owner 2026-12-26): a venue is ready when a key is on for it on a mainnet and its switch is
// on; otherwise one plain reason (a key to turn on in Keys, or a market not open yet). Real Postgres (tome_test), no
// venue calls, no config changes (other suites share the database). Nothing is signed or sent.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/venue-ready.it.test.ts
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import { venueReady, readyVenues, defaultModeForDraft, notReadyBecause } from "../src/index.ts";

let userId = "";
const HL = "0x2222222222222222222222222222222222222222";
const SOL = "So1aNaTestAddre55111111111111111111111111111";

/** A registered signer and its account, as trade-keys.ts registers them (public data only). */
async function key(network: string, address: string, enabled: boolean, kind = "hl_api") {
  const k = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled) values ($1,$2,'test',$3,$4,'web',$5) returning id", [userId, kind, network, address, enabled]))!;
  const [venue, net] = network.split(":");
  await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,$2,$3,$4,$4,$5)", [userId, venue, net, address, k.id]);
  return k.id;
}

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`dm${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
});

test("no key: nothing ready, each with the reason and a pointer to Keys", async () => {
  const v = await readyVenues(userId);
  expect(v.hyperliquid).toMatchObject({ ready: false, network: "mainnet", reason: notReadyBecause.noKey("Hyperliquid"), fixInKeys: true });
  expect(v.solana).toMatchObject({ ready: false, reason: notReadyBecause.noKey("Solana") });
  expect(v.evm).toMatchObject({ ready: false, network: "arbitrum", reason: notReadyBecause.noKey("Arbitrum") });
  expect(v.hyperliquid.reason).toBe("Turn on a trading key for Hyperliquid on the Keys page.");
  for (const c of Object.values(v)) expect(c.reason).not.toMatch(/[\u2014\u2013]/);
});

test("a Hyperliquid key that is on: Hyperliquid ready, the others still say why not", async () => {
  await key("hyperliquid:mainnet", HL, true);
  expect(await venueReady(userId, "hyperliquid")).toMatchObject({ ready: true, network: "mainnet", reason: null });
  expect((await venueReady(userId, "solana")).ready).toBe(false);
});

test("a key that is switched off: told to turn it on", async () => {
  await key("hyperliquid:mainnet", HL, false);
  expect(await venueReady(userId, "hyperliquid")).toMatchObject({ ready: false, reason: notReadyBecause.keyOff("Hyperliquid"), fixInKeys: true });
});

test("a removed key does not count", async () => {
  const id = await key("solana:mainnet", SOL, true, "sol_pk");
  expect((await venueReady(userId, "solana")).ready).toBe(true);
  await q("update trade_keys set removed_at = now() where id = $1", [id]);
  expect((await venueReady(userId, "solana")).ready).toBe(false);
});

test("a testnet key never makes a venue ready: live is mainnet only", async () => {
  await key("hyperliquid:testnet", HL, true);
  expect((await venueReady(userId, "hyperliquid")).ready).toBe(false);
  expect(await venueReady(userId, "hyperliquid", "testnet")).toMatchObject({ ready: false, reason: notReadyBecause.notMainnet("Hyperliquid"), fixInKeys: false });
});

test("a strategy opens on live only when every venue it trades on is ready, else alerts; a watch only alerts", async () => {
  await key("hyperliquid:mainnet", HL, true);
  expect(await defaultModeForDraft(userId, { actions: [{ venue: "hyperliquid" }] })).toEqual({ mode: "live", reason: null });
  expect(await defaultModeForDraft(userId, { actions: [{ venue: "hyperliquid" }, { venue: "evm", network: "base" }] })).toEqual({ mode: "alerts", reason: notReadyBecause.noKey("Base") });
  expect(await defaultModeForDraft(userId, { actions: [], watch: true })).toEqual({ mode: "alerts", reason: null });
});
