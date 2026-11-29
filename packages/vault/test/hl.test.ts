// The vault's Hyperliquid signature must be byte for byte what packages/hl produces (and so what
// its ExchangeClient sends) for the same key, action and nonce. Every expected value here comes
// from packages/hl called with the raw key, or from the vendor's published vectors.
import { describe, test, expect } from "vitest";
import {
  type Action,
  actionHash,
  cancelAction,
  floatToIntForHashing,
  l1Digest,
  limitOrderWire,
  orderAction,
  packb as hlPackb,
  recoverAddress,
  signL1Action,
  updateLeverageAction,
} from "@tome/hl";
import { hlActionHash, hlL1Digest, recoverEvmAddress, type HlAction, type Vault } from "../src/index";
import { packb } from "../src/hl-sign";
import { MAIN, codeOf, newEvmKey, newSolKey, newVault } from "./helpers";

// The vendor SDK's public test key (hyperliquid-python-sdk tests/signing_test.py). Not a secret.
const VENDOR_TEST_KEY = "0x0123456789012345678901234567890123456789012345678901234567890123";

const trigger = (tpsl: "tp" | "sl", px: string) => ({
  a: 3,
  b: false,
  p: px,
  s: "0.25",
  r: true,
  t: { trigger: { isMarket: true, triggerPx: px, tpsl } },
});

const ACTIONS: Array<[string, Action]> = [
  ["limit order", orderAction([limitOrderWire({ asset: 1, isBuy: true, px: 100, sz: 100, tif: "Gtc" })])],
  ["ioc order with cloid", orderAction([limitOrderWire({ asset: 4, isBuy: true, px: 1670.1, sz: 0.0147, tif: "Ioc", cloid: "0x00000000000000000000000000000001" })])],
  ["reduce-only sell", orderAction([limitOrderWire({ asset: 12, isBuy: false, px: 0.012345, sz: 150000, tif: "Alo", reduceOnly: true })])],
  [
    "order with builder fee",
    orderAction([limitOrderWire({ asset: 0, isBuy: true, px: 64250, sz: 0.001, tif: "Ioc" })], "na", { b: MAIN.toUpperCase().replace("0X", "0x"), f: 10 }),
  ],
  [
    "entry with stop and target in one grouped action",
    orderAction(
      [limitOrderWire({ asset: 3, isBuy: true, px: 2500.5, sz: 0.25, tif: "Ioc" }), trigger("sl", "2400"), trigger("tp", "2700.5")] as any,
      "normalTpsl"
    ),
  ],
  ["twenty orders (array header past 15)", orderAction(Array.from({ length: 20 }, (_, i) => limitOrderWire({ asset: i, isBuy: i % 2 === 0, px: 10 + i, sz: 1 + i / 8, tif: "Gtc" })))],
  ["cancel", cancelAction([{ a: 1, o: 82382 }, { a: 4, o: 4_294_967_296 }])],
  ["cancel by cloid", { type: "cancelByCloid", cancels: [{ asset: 1, cloid: "0x00000000000000000000000000000001" }] }],
  ["update leverage", updateLeverageAction(1, true, 20)],
  ["schedule cancel", { type: "scheduleCancel", time: 1_762_000_000_000 }],
  ["schedule cancel with no time", { type: "scheduleCancel" }],
];

async function vaultWith(network = "hyperliquid:testnet") {
  const { vault } = await newVault();
  const key = newEvmKey();
  const pub = await vault.importKey({ kind: "hl_api", secret: key.hex0x, label: "api", network, mainAddress: MAIN });
  return { vault, key, pub };
}

describe("signHlAction equals packages/hl signL1Action", () => {
  test.each(ACTIONS)("%s", async (_name, action) => {
    const testnet = await vaultWith("hyperliquid:testnet");
    const mainnet = await vaultWith("hyperliquid:mainnet");
    for (const nonce of [0, 1, 1_762_771_200_123, Number.MAX_SAFE_INTEGER]) {
      for (const vaultAddress of [null, MAIN]) {
        for (const expiresAfter of [null, 1_762_771_260_000]) {
          for (const { vault, key, pub } of [testnet, mainnet]) {
            const isMainnet = pub.network === "hyperliquid:mainnet";
            const want = signL1Action(key.hex0x, action, vaultAddress, nonce, expiresAfter, isMainnet);
            const got = await vault.signHlAction({ keyId: pub.id, action: action as HlAction, nonce, vaultAddress, expiresAfter });
            expect(got).toEqual(want);
            // And it recovers to the address the vault reported at import.
            const digest = l1Digest(action, vaultAddress, nonce, expiresAfter, isMainnet);
            expect(recoverAddress(digest, got)).toBe(pub.address);
            expect(recoverEvmAddress(hlL1Digest(action as HlAction, vaultAddress, nonce, expiresAfter, isMainnet), got)).toBe(key.address);
          }
        }
      }
    }
  });

  test("many fresh keys and prices", async () => {
    const { vault } = await newVault();
    for (let i = 0; i < 40; i++) {
      const key = newEvmKey();
      const pub = await vault.importKey({ kind: "evm_pk", secret: key.hex, label: `k${i}`, network: "evm:sepolia" });
      const px = Math.round(Math.random() * 1e7) / 100;
      const sz = Math.round(Math.random() * 1e6) / 1e4 + 0.0001;
      const action = orderAction([limitOrderWire({ asset: i, isBuy: i % 2 === 0, px, sz: Math.round(sz * 1e4) / 1e4, tif: "Ioc" })]);
      const nonce = Date.now() + i;
      for (const network of ["testnet", "mainnet"]) {
        const got = await vault.signHlAction({ keyId: pub.id, action: action as HlAction, nonce, network });
        expect(got).toEqual(signL1Action(key.hex, action, null, nonce, null, network === "mainnet"));
      }
    }
  });

  test("the vendor's published vectors", async () => {
    const { vault } = await newVault();
    const test_ = await vault.importKey({ kind: "evm_pk", secret: VENDOR_TEST_KEY, label: "vendor", network: "hyperliquid:testnet" });
    // the same key added for mainnet signs the mainnet vectors: a key added for the testnet never signs mainnet
    const main_ = await vault.importKey({ kind: "evm_pk", secret: VENDOR_TEST_KEY, label: "vendor main", network: "hyperliquid:mainnet" });
    const order = orderAction([limitOrderWire({ asset: 1, isBuy: true, px: 100, sz: 100, tif: "Gtc" })]) as HlAction;
    await expect(vault.signHlAction({ keyId: test_.id, action: order, nonce: 0, network: "mainnet" })).rejects.toThrow(/different network/);
    // test_l1_action_signing_order_matches
    expect(await vault.signHlAction({ keyId: main_.id, action: order, nonce: 0, network: "mainnet" })).toEqual({
      r: "0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e",
      s: "0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e",
      v: 28,
    });
    expect(await vault.signHlAction({ keyId: test_.id, action: order, nonce: 0, network: "testnet" })).toEqual({
      r: "0x82b2ba28e76b3d761093aaded1b1cdad4960b3af30212b343fb2e6cdfa4e3d54",
      s: "0x6b53878fc99d26047f4d7e8c90eb98955a109f44209163f52d8dc4278cbbd9f5",
      v: 27,
    });
    // test_l1_action_signing_order_with_cloid_matches: r is 63 hex digits, not padded to 64.
    const withCloid = orderAction([
      limitOrderWire({ asset: 1, isBuy: true, px: 100, sz: 100, tif: "Gtc", cloid: "0x00000000000000000000000000000001" }),
    ]) as HlAction;
    expect(await vault.signHlAction({ keyId: main_.id, action: withCloid, nonce: 0, network: "mainnet" })).toEqual({
      r: "0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3",
      s: "0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da",
      v: 27,
    });
    // test_phantom_agent_creation_matches_production
    const ioc = orderAction([limitOrderWire({ asset: 4, isBuy: true, px: 1670.1, sz: 0.0147, tif: "Ioc" })]) as HlAction;
    expect(Buffer.from(hlActionHash(ioc, null, 1677777606040, null)).toString("hex")).toBe(
      "0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908"
    );
  });
});

describe("the digest and msgpack match packages/hl on awkward values", () => {
  const big: Record<string, number> = {};
  for (let i = 0; i < 20; i++) big[`k${i}`] = i;
  const VALUES: any[] = [
    null,
    true,
    false,
    0,
    127,
    128,
    255,
    256,
    65535,
    65536,
    4294967295,
    4294967296,
    Number.MAX_SAFE_INTEGER,
    -1,
    -32,
    -33,
    -128,
    -129,
    -32768,
    -32769,
    -2147483648,
    -2147483649,
    2n ** 64n - 1n,
    -(2n ** 63n),
    1.5,
    -0.000001,
    1.5e-300,
    "",
    "a".repeat(31),
    "a".repeat(32),
    "a".repeat(255),
    "a".repeat(256),
    "a".repeat(70000),
    "price in € and é",
    [],
    Array.from({ length: 15 }, (_, i) => i),
    Array.from({ length: 16 }, (_, i) => i),
    {},
    big,
    { a: undefined, b: [null, { c: [1.25, "x", false] }] },
    { type: "dummy", num: floatToIntForHashing(1000) },
  ];

  test("packb", () => {
    for (const v of VALUES) expect(Buffer.from(packb(v)).equals(hlPackb(v))).toBe(true);
    expect(() => packb(2 ** 53)).toThrow();
    expect(() => packb(2n ** 64n)).toThrow();
  });

  test("action hash and digest", () => {
    for (const v of VALUES) {
      const action = { type: "order", payload: v } as any;
      for (const vaultAddress of [null, MAIN]) {
        for (const expires of [null, 0, 1_762_771_260_000]) {
          expect(Buffer.from(hlActionHash(action, vaultAddress, 1_762_771_200_123n, expires)).equals(actionHash(action, vaultAddress, 1_762_771_200_123n, expires))).toBe(true);
          for (const isMainnet of [true, false]) {
            expect(Buffer.from(hlL1Digest(action, vaultAddress, 7, expires, isMainnet)).equals(l1Digest(action, vaultAddress, 7, expires, isMainnet))).toBe(true);
          }
        }
      }
    }
  });
});

describe("what the vault refuses to sign for Hyperliquid", () => {
  const order = orderAction([limitOrderWire({ asset: 1, isBuy: true, px: 100, sz: 1, tif: "Gtc" })]) as HlAction;

  test("anything that is not an order, cancel or leverage change", async () => {
    const { vault, pub } = await vaultWith();
    const refused: HlAction[] = [
      { type: "usdSend", destination: MAIN, amount: "1", time: 1 },
      { type: "withdraw3", destination: MAIN, amount: "1", time: 1 },
      { type: "subAccountTransfer", subAccountUser: MAIN, isDeposit: true, usd: 1_000_000 },
      { type: "vaultTransfer", vaultAddress: MAIN, isDeposit: true, usd: 1_000_000 },
      { type: "usdClassTransfer", amount: "1", toPerp: true, nonce: 1 },
      { type: "spotSend", destination: MAIN, token: "USDC", amount: "1", time: 1 },
      { type: "sendAsset", destination: MAIN, amount: "1" },
      { type: "approveAgent", agentAddress: MAIN, agentName: "x", nonce: 1 },
      { type: "createSubAccount", name: "x" },
      { type: "dummy" },
      { type: 7 },
      {},
    ];
    for (const action of refused) {
      const err = await vault.signHlAction({ keyId: pub.id, action, nonce: 1 }).catch((e) => e);
      expect(err.code).toBe("bad_input");
      expect(err.message).toMatch(/only signs orders, cancels and leverage changes/);
    }
    expect(await codeOf(vault.signHlAction({ keyId: pub.id, action: null as any, nonce: 1 }))).toBe("bad_input");
  });

  test("a Solana key, a network that does not match the key, bad addresses and nonces", async () => {
    const { vault, pub } = await vaultWith("hyperliquid:testnet");
    const sol = await vault.importKey({ kind: "sol_pk", secret: newSolKey().base58, label: "s", network: "solana:devnet" });
    const sign = (over: Partial<Parameters<Vault["signHlAction"]>[0]>) => codeOf(vault.signHlAction({ keyId: pub.id, action: order, nonce: 1, ...over }));
    expect(await sign({ keyId: sol.id })).toBe("bad_input");
    expect(await sign({ keyId: "nope" })).toBe("not_found");
    // A testnet API key never produces a mainnet signature, whatever the request says.
    expect(await sign({ network: "hyperliquid:mainnet" })).toBe("bad_input");
    expect(await sign({ network: "mainnet" })).toBe("bad_input");
    expect(await sign({ network: "testnet" })).toBe("resolved");
    expect(await sign({ vaultAddress: "0x1234" })).toBe("bad_input");
    expect(await sign({ nonce: -1 })).toBe("bad_input");
    expect(await sign({ nonce: 1.5 })).toBe("bad_input");
    expect(await sign({ nonce: -1n })).toBe("bad_input");
    expect(await sign({ action: { type: "order", n: 2 ** 60 } })).toBe("bad_input");
  });
});
