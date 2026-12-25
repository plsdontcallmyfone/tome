// The fake exchange answers like the real one for the reads tome makes, and the base URL switch is loopback only.
import { afterAll, beforeAll, expect, test } from "vitest";
import { InfoClient, baseUrlFor } from "../src/index";
import { outcomeAsset, startFakeHl, type FakeHl } from "./fake-hl";

let fake: FakeHl;
beforeAll(async () => { fake = await startFakeHl({ port: 12240 }); process.env.TOME_HL_API_URL = fake.url; });
afterAll(async () => { delete process.env.TOME_HL_API_URL; await fake.close(); });

test("the testnet points at the fake; mainnet never does; only loopback is accepted", () => {
  expect(baseUrlFor("testnet")).toBe(fake.url);
  expect(baseUrlFor("mainnet")).toBe("https://api.hyperliquid.xyz");
  process.env.TOME_HL_API_URL = "https://evil.example";
  expect(() => baseUrlFor("testnet")).toThrow(/127\.0\.0\.1/);
  process.env.TOME_HL_API_URL = fake.url;
});

test("info reads: perps, HIP-3 dex, outcomes and books", async () => {
  const info = InfoClient.forNetwork("testnet");
  expect((await info.post({ type: "meta" })).universe[0].name).toBe("BTC");
  expect((await info.post({ type: "meta", dex: "xyz" })).universe[0].name).toBe("xyz:NVDA");
  // metaAndAssetCtxs per dex, as the market reader asks it for a HIP-3 stock perp
  const [xm, xc] = await info.post({ type: "metaAndAssetCtxs", dex: "xyz" });
  expect(xm.universe.map((u: any) => u.name)).toEqual(["xyz:NVDA", "xyz:TSLA"]);
  expect(Number(xc[0].markPx)).toBe(180);
  const [mm] = await info.post({ type: "metaAndAssetCtxs" });
  expect(mm.universe[0].name).toBe("BTC");
  const mids = await info.post({ type: "allMids" });
  expect(Number(mids["#90010"]) + Number(mids["#90011"])).toBeCloseTo(1, 6);
  expect((await info.post({ type: "outcomeMeta" })).outcomes).toHaveLength(2);
  expect((await info.post({ type: "l2Book", coin: "#90010" })).levels[1][0].px).toBeTruthy();
});

test("an outcome order fills at its limit and shows as a spot balance", async () => {
  const user = "0x" + "ab".repeat(20);
  const r = await fetch(`${fake.url}/exchange`, { method: "POST", body: JSON.stringify({ action: { type: "order", orders: [{ a: outcomeAsset(9001, 0), b: true, p: "0.63", s: "10", r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" }, nonce: 1, signature: {}, vaultAddress: user }) }).then((x) => x.json());
  expect(r.response.data.statuses[0].filled).toMatchObject({ totalSz: "10", avgPx: "0.63" });
  const bal = await InfoClient.forNetwork("testnet").post({ type: "spotClearinghouseState", user });
  expect(bal.balances.find((x: any) => x.coin === "+90010")).toMatchObject({ total: "10" });
  expect(fake.posts).toHaveLength(1);
});
