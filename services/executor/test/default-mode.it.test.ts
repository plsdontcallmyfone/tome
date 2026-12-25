// Live by default (owner 2026-12-25): a key that is on for the venue and network -> live; no key, a key that is off,
// or a network that is not a mainnet -> practice with one plain reason. Real Postgres (tome_test), no venue calls,
// no config changes (other suites share the database). Nothing is signed or sent.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/default-mode.it.test.ts
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import { defaultModeFor, defaultModes, defaultModeForDraft, practiceBecause } from "../src/index.ts";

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

test("no key: practice everywhere, each with the reason and a pointer to Keys", async () => {
  const d = await defaultModes(userId);
  expect(d.mode).toBe("practice");
  expect(d.venues.hyperliquid).toMatchObject({ mode: "practice", network: "mainnet", reason: practiceBecause.noKey("Hyperliquid"), fixInKeys: true });
  expect(d.venues.solana).toMatchObject({ mode: "practice", reason: practiceBecause.noKey("Solana") });
  expect(d.venues.evm).toMatchObject({ mode: "practice", network: "arbitrum", reason: practiceBecause.noKey("Arbitrum") });
  expect(d.reason).toBe("Practice, because no wallet is switched on for Hyperliquid. Turn one on in Keys.");
  for (const c of Object.values(d.venues)) expect(c.reason).not.toMatch(/[\u2014\u2013]/);
});

test("a Hyperliquid key that is on: live on Hyperliquid, still practice where no key is on; the page opens on live", async () => {
  await key("hyperliquid:mainnet", HL, true);
  expect(await defaultModeFor(userId, "hyperliquid")).toMatchObject({ mode: "live", network: "mainnet", reason: null });
  expect((await defaultModeFor(userId, "solana")).mode).toBe("practice");
  const d = await defaultModes(userId);
  expect(d.mode).toBe("live");
  expect(d.reason).toBeNull();
});

test("a key that is switched off: practice, told to turn it on", async () => {
  await key("hyperliquid:mainnet", HL, false);
  expect(await defaultModeFor(userId, "hyperliquid")).toMatchObject({ mode: "practice", reason: practiceBecause.keyOff("Hyperliquid"), fixInKeys: true });
});

test("a removed key does not count", async () => {
  const id = await key("solana:mainnet", SOL, true, "sol_pk");
  expect((await defaultModeFor(userId, "solana")).mode).toBe("live");
  await q("update trade_keys set removed_at = now() where id = $1", [id]);
  expect((await defaultModeFor(userId, "solana")).mode).toBe("practice");
});

test("a testnet key never makes live the default: live is mainnet only", async () => {
  await key("hyperliquid:testnet", HL, true);
  expect((await defaultModeFor(userId, "hyperliquid")).mode).toBe("practice");
  expect(await defaultModeFor(userId, "hyperliquid", "testnet")).toMatchObject({ mode: "practice", reason: practiceBecause.notMainnet("Hyperliquid"), fixInKeys: false });
});

test("a strategy is live only when every venue it trades on is live; a watch only alerts", async () => {
  await key("hyperliquid:mainnet", HL, true);
  expect(await defaultModeForDraft(userId, { actions: [{ venue: "hyperliquid" }] })).toEqual({ mode: "live", reason: null });
  expect(await defaultModeForDraft(userId, { actions: [{ venue: "hyperliquid" }, { venue: "evm", network: "base" }] })).toEqual({ mode: "practice", reason: practiceBecause.noKey("Base") });
  expect(await defaultModeForDraft(userId, { actions: [], watch: true })).toEqual({ mode: "alerts", reason: null });
});
