// The Circle CCTP V2 move to Hyperliquid (withdraw.ts): what the device signs, what it refuses, approve before burn.
// No real transaction is sent: every network call goes to a stub, and the stub records each raw transaction.
import { afterEach, describe, expect, test } from "vitest";
import { decodeFunctionData, parseAbi, parseTransaction, recoverTransactionAddress, toFunctionSelector, type Hex } from "viem";
import {
  CCTP_PINNED,
  HYPERCORE_DEX,
  assertCctpPlanMatches,
  cctpBurnData,
  cctpFee,
  cctpHookData,
  describeCctpBurn,
  quoteHlDeposit,
  quoteWithdrawal,
  readCctpHookData,
  type WalletConfig,
  type WithdrawPlan,
} from "../src/index";
import { signWithdrawPlan } from "../src/withdraw";
import { createVaultUi } from "../src/ui";
import { PASSWORD, codeOf, newEvmKey, newVault } from "./helpers";

const USDC = {
  arbitrum: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  base: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  ethereum: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
} as const;
// Circle's published addresses (developers.circle.com/cctp/evm-smart-contracts and /references/hypercore-contract-addresses)
const TM = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d";
const FWD = "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757";
const MINTER = "0xfd78EE919681417d192449715b2594ab58f5D002";
const STRANGER = "0x5e9ee1089755c3435139848e47e6635505d5a13a";

const CFG: WalletConfig = {
  hyperliquid: { exchangeUrl: "https://api.hyperliquid.xyz/exchange", infoUrl: "https://api.hyperliquid.xyz/info", bridge2: "0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7", minDepositUsdc: 5, withdrawFeeUsd: 1, signatureChainId: "0xa4b1", explorer: "https://app.hyperliquid.xyz/explorer", depositRoute: "cctp", activationFeeUsdc: 1 },
  evm: {
    arbitrum: { chainId: 42161, rpc: "https://arb.example/rpc", usdc: USDC.arbitrum, explorer: "https://arbiscan.io", name: "Arbitrum" },
    base: { chainId: 8453, rpc: "https://base.example/rpc", usdc: USDC.base, explorer: "https://basescan.org", name: "Base" },
    ethereum: { chainId: 1, rpc: "https://eth.example/rpc", usdc: USDC.ethereum, explorer: "https://etherscan.io", name: "Ethereum" },
  },
  solana: { rpc: "https://sol.example/rpc", usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", explorer: "https://solscan.io" },
  cctp: {
    feeApi: "https://iris-api.circle.com/v2/burn/USDC/fees",
    finalityThreshold: 1000,
    feeBufferPct: 20,
    forwardFeeLevel: "high",
    hypercoreDomain: 19,
    forwarder: FWD,
    destinationDex: 0,
    chains: {
      arbitrum: { domain: 3, tokenMessenger: TM, etaSecs: 8 },
      base: { domain: 6, tokenMessenger: TM, etaSecs: 8 },
      ethereum: { domain: 0, tokenMessenger: TM, etaSecs: 20 },
    },
  },
};

// The fee answers Circle's Iris API gave on 2026-12-27 (GET /v2/burn/USDC/fees/<src>/19?forward=true&hyperCoreDeposit=true)
const IRIS: Record<string, unknown> = {
  "3": [{ finalityThreshold: 1000, minimumFee: 0, forwardFee: { low: 200000, med: 200000, high: 200000 } }, { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 200000, med: 200000, high: 200000 } }],
  "6": [{ finalityThreshold: 1000, minimumFee: 1.3, forwardFee: { low: 228949, med: 241579, high: 254208 } }, { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 228949, med: 241579, high: 254208 } }],
  "0": [{ finalityThreshold: 1000, minimumFee: 1, forwardFee: { low: 228949, med: 241579, high: 254208 } }, { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 228949, med: 241579, high: 254208 } }],
};

/** Circle's own reference encoder, copied from developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore. */
function circleEncodeForwardHookData(hyperCoreMintRecipient?: `0x${string}`, hyperCoreDestinationDex: number = 0): `0x${string}` {
  const magic = "cctp-forward";
  const magicHex = Buffer.from(magic, "utf-8").toString("hex").padEnd(48, "0");
  const version = "00000000";
  if (!hyperCoreMintRecipient) return `0x${magicHex}${version}00000000`;
  const dataLength = "00000018";
  const address = hyperCoreMintRecipient.slice(2).toLowerCase();
  const dex = (hyperCoreDestinationDex >>> 0).toString(16).padStart(8, "0");
  return `0x${magicHex}${version}${dataLength}${address}${dex}`;
}

// An ABI written separately from withdraw.ts, from Circle's TokenMessengerV2.sol (evm-cctp-contracts src/v2)
const CIRCLE_ABI = parseAbi([
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
]);
const ERC20_ABI = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);

const pad32 = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;

/** A chain stub: JSON-RPC by method (per RPC host), Circle's fee API by path; records every raw transaction sent. */
function chainStub(o: { usdc?: bigint; allowance?: bigint | (() => bigint); eth?: bigint; limit?: bigint; receipt?: unknown } = {}) {
  const sent: { url: string; raw: Hex }[] = [];
  const estimates: any[] = [];
  const urls: string[] = [];
  const f = (async (url: string, init: RequestInit) => {
    urls.push(url);
    if (url.startsWith("https://iris-api.circle.com/")) {
      const m = url.match(/fees\/(\d+)\/(\d+)\?forward=true&hyperCoreDeposit=true$/);
      if (!m || m[2] !== "19") return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(IRIS[m[1]!]), { status: 200 });
    }
    const body = JSON.parse(String(init.body));
    const p = body.params;
    let result: unknown;
    switch (body.method) {
      case "eth_call": {
        const data: string = p[0].data, to: string = p[0].to.toLowerCase();
        if (data.startsWith("0x313ce567")) result = "0x6"; // decimals
        else if (data.startsWith("0x70a08231")) result = "0x" + (o.usdc ?? 100_000_000n).toString(16); // balanceOf
        else if (data.startsWith("0xdd62ed3e")) result = "0x" + (typeof o.allowance === "function" ? o.allowance() : o.allowance ?? 0n).toString(16); // allowance
        else if (to === TM.toLowerCase() && data.startsWith(toFunctionSelector("localMinter()"))) result = pad32(MINTER);
        else if (to === MINTER.toLowerCase()) result = "0x" + (o.limit ?? 10_000_000_000_000n).toString(16);
        else if (to === "0x420000000000000000000000000000000000000f") result = "0x64"; // Base L1 data fee
        else throw new Error(`unexpected eth_call ${to} ${data.slice(0, 10)}`);
        break;
      }
      case "eth_getBalance": result = "0x" + (o.eth ?? 10n ** 16n).toString(16); break;
      case "eth_getTransactionCount": result = "0x" + sent.length.toString(16); break;
      case "eth_getBlockByNumber": result = { baseFeePerGas: "0x989680" }; break;
      case "eth_maxPriorityFeePerGas": result = "0x0"; break;
      case "eth_estimateGas": estimates.push(p[0]); result = "0x30d40"; break;
      case "eth_sendRawTransaction": sent.push({ url, raw: p[0] }); result = "0x" + "ab".repeat(32); break;
      case "eth_getTransactionReceipt": result = o.receipt ?? { status: "0x1" }; break;
      default: throw new Error(`unexpected ${body.method}`);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, sent, estimates, urls };
}

describe("the forwarder hook", () => {
  test("equals Circle's reference encoder, for perps and spot, and reads back", () => {
    const me = newEvmKey().address as `0x${string}`;
    expect(cctpHookData(me, 0)).toBe(circleEncodeForwardHookData(me, 0));
    expect(cctpHookData(me, HYPERCORE_DEX.spot)).toBe(circleEncodeForwardHookData(me, 4294967295));
    expect(readCctpHookData(cctpHookData(me, 0))).toEqual({ recipient: me.toLowerCase(), destinationDex: 0 });
  });

  test("reads as the forwarder contract reads it (CctpForwarderHookData.sol: version at 24, recipient 32-51, dex 52-55)", () => {
    const me = newEvmKey().address;
    const b = Buffer.from(cctpHookData(me, 0).slice(2), "hex");
    expect(b.length).toBe(56);
    expect(b.subarray(0, 12).toString("utf-8")).toBe("cctp-forward");
    expect(b.readUInt32BE(24)).toBe(0); // HOOK_VERSION
    expect(b.readUInt32BE(28)).toBe(24);
    expect(`0x${b.subarray(32, 52).toString("hex")}`).toBe(me.toLowerCase());
    expect(b.readUInt32BE(52)).toBe(0);
  });
});

describe("the burn calldata", () => {
  test("decodes against Circle's ABI: domain 19, forwarder as mintRecipient and destinationCaller, own address in the hook", () => {
    const me = newEvmKey().address;
    const data = cctpBurnData({ amountRaw: 25_000_000n, destinationDomain: 19, forwarder: FWD, burnToken: USDC.base, maxFee: 269_808n, minFinalityThreshold: 1000, recipient: me, destinationDex: 0 });
    expect(data.slice(0, 10)).toBe(toFunctionSelector("depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"));
    const d = decodeFunctionData({ abi: CIRCLE_ABI, data });
    const [amount, domain, mintRecipient, burnToken, destinationCaller, maxFee, minFinality, hook] = d.args;
    expect(amount).toBe(25_000_000n);
    expect(domain).toBe(19);
    expect(mintRecipient).toBe(pad32(FWD));
    expect(destinationCaller).toBe(pad32(FWD));
    expect(burnToken.toLowerCase()).toBe(USDC.base.toLowerCase());
    expect(maxFee).toBe(269_808n);
    expect(minFinality).toBe(1000);
    expect(hook).toBe(circleEncodeForwardHookData(me.toLowerCase() as `0x${string}`, 0));
    expect(describeCctpBurn(data)).toMatchObject({ recipient: me.toLowerCase(), destinationDomain: 19, mintRecipient: FWD.toLowerCase(), destinationCaller: FWD.toLowerCase() });
  });

  test("the pinned contracts are Circle's published ones", () => {
    expect(CCTP_PINNED.forwarder).toBe(FWD);
    expect(CCTP_PINNED.hypercoreDomain).toBe(19);
    expect(CCTP_PINNED.chains).toEqual({ arbitrum: { domain: 3, tokenMessenger: TM }, base: { domain: 6, tokenMessenger: TM }, ethereum: { domain: 0, tokenMessenger: TM } });
  });
});

describe("Circle's fee", () => {
  test("Arbitrum: no fast fee, the flat forwarding fee; Base: 1.3 bps plus 20 percent, plus the high forwarding fee", async () => {
    const { f, urls } = chainStub();
    expect((await cctpFee(CFG, "arbitrum", 25_000_000n, f)).maxFee).toBe(200_000n);
    // 100 USDC at 1.3 bps = 13000; plus 20 percent = 15600; plus 254208
    const base = await cctpFee(CFG, "base", 100_000_000n, f);
    expect(base).toEqual({ protocolBps: 1.3, forwardFee: 254_208n, maxFee: 269_808n });
    expect(urls).toContain("https://iris-api.circle.com/v2/burn/USDC/fees/3/19?forward=true&hyperCoreDeposit=true");
    expect(urls).toContain("https://iris-api.circle.com/v2/burn/USDC/fees/6/19?forward=true&hyperCoreDeposit=true");
  });

  test("no fee from Circle means no move", async () => {
    const f = (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;
    await expect(cctpFee(CFG, "arbitrum", 25_000_000n, f)).rejects.toThrow(/did not give a fee/);
  });
});

describe("quote: approve first, then the burn", () => {
  test("allowance short: the plan is approve(TokenMessengerV2, exactly the amount); then the burn to the own address", async () => {
    const me = newEvmKey().address;
    let allowance = 0n;
    const { f, estimates } = chainStub({ allowance: () => allowance });
    const q1 = await quoteHlDeposit({ chain: "arbitrum", from: me, amount: "25" }, CFG, f);
    expect(q1.step).toBe("approve");
    expect(q1.plan).toMatchObject({ kind: "evm_approve", chain: "arbitrum", chainId: 42161, to: TM, token: USDC.arbitrum, amountRaw: "25000000" });
    expect(estimates[0].to).toBe(USDC.arbitrum);
    expect(decodeFunctionData({ abi: ERC20_ABI, data: estimates[0].data }).args).toEqual([TM, 25_000_000n]);
    expect(q1.fee).toMatchObject({ value: "0.2", unit: "USDC" });
    expect(q1.receive).toEqual({ value: "24.8", unit: "USDC" });
    expect(q1.etaSecs).toBe(8);
    allowance = 25_000_000n;
    const q2 = await quoteHlDeposit({ chain: "arbitrum", from: me, amount: "25" }, CFG, f);
    expect(q2.step).toBe("burn");
    expect(q2.plan).toMatchObject({ kind: "evm_cctp_burn", to: TM, recipient: me, forwarder: FWD, destinationDomain: 19, destinationDex: 0, maxFee: "200000", minFinalityThreshold: 1000 });
    expect(describeCctpBurn(estimates[1].data).recipient).toBe(me.toLowerCase());
  });

  test("Ethereum and Base quote too, with their own domain and time", async () => {
    const me = newEvmKey().address;
    const { f, urls } = chainStub({ allowance: 10n ** 12n });
    const e = await quoteHlDeposit({ chain: "ethereum", from: me, amount: "100" }, CFG, f);
    expect(e.etaSecs).toBe(20);
    expect(e.plan).toMatchObject({ kind: "evm_cctp_burn", chainId: 1, token: USDC.ethereum });
    const b = await quoteHlDeposit({ chain: "base", from: me, amount: "100" }, CFG, f);
    expect(b.plan).toMatchObject({ kind: "evm_cctp_burn", chainId: 8453, maxFee: "269808" });
    expect(urls.some((u) => u.includes("/fees/0/19"))).toBe(true);
  });

  test("refuses: more than the wallet, a fee not below the amount, above Circle's per-transfer limit, no ETH for gas", async () => {
    const me = newEvmKey().address;
    await expect(quoteHlDeposit({ chain: "arbitrum", from: me, amount: "101" }, CFG, chainStub().f)).rejects.toThrow(/holds 100 USDC/);
    await expect(quoteHlDeposit({ chain: "arbitrum", from: me, amount: "0.2" }, CFG, chainStub().f)).rejects.toThrow(/more than Circle's fee/);
    await expect(quoteHlDeposit({ chain: "arbitrum", from: me, amount: "50" }, CFG, chainStub({ limit: 10_000_000n }).f)).rejects.toThrow(/at most 10 USDC/);
    await expect(quoteHlDeposit({ chain: "arbitrum", from: me, amount: "50" }, CFG, chainStub({ eth: 0n }).f)).rejects.toThrow(/Not enough ETH/);
  });

  test("settings that differ from the pinned contracts are refused before anything is read", async () => {
    const me = newEvmKey().address;
    const bad: WalletConfig = { ...CFG, cctp: { ...CFG.cctp!, forwarder: STRANGER } };
    await expect(quoteHlDeposit({ chain: "arbitrum", from: me, amount: "25" }, bad, chainStub().f)).rejects.toThrow(/do not match/);
    const bad2: WalletConfig = { ...CFG, cctp: { ...CFG.cctp!, chains: { ...CFG.cctp!.chains, base: { domain: 6, tokenMessenger: STRANGER, etaSecs: 8 } } } };
    await expect(quoteHlDeposit({ chain: "base", from: me, amount: "25" }, bad2, chainStub().f)).rejects.toThrow(/do not match/);
    const bad3: WalletConfig = { ...CFG, cctp: { ...CFG.cctp!, hypercoreDomain: 3 } };
    await expect(quoteHlDeposit({ chain: "arbitrum", from: me, amount: "25" }, bad3, chainStub().f)).rejects.toThrow(/do not match/);
  });

  test("a plain withdrawal to Circle's CCTP contract is refused (it would be lost)", async () => {
    const me = newEvmKey().address;
    await expect(quoteWithdrawal({ chain: "base", asset: "USDC", from: me, to: TM, amount: "5" }, CFG, chainStub().f)).rejects.toThrow(/CCTP contract/);
  });
});

describe("signing a CCTP move", () => {
  const burnPlan = (from: string, over: Partial<Extract<WithdrawPlan, { kind: "evm_cctp_burn" }>> = {}): WithdrawPlan => ({
    kind: "evm_cctp_burn", chain: "base", chainId: 8453, from, to: TM, token: USDC.base, amountRaw: "25000000", destinationDomain: 19, forwarder: FWD, recipient: from, destinationDex: 0, maxFee: "269808", minFinalityThreshold: 1000,
    nonce: 4, gas: "240000", maxFeePerGas: "20000000", maxPriorityFeePerGas: "0", rpc: CFG.evm.base.rpc, ...over,
  });

  test("the vault signs the burn with an evm:base key; the transaction recovers to the key and decodes to its own address", async () => {
    const { vault } = await newVault();
    const k = newEvmKey();
    const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "b", network: "evm:base" });
    const signed = await vault.signWithdrawal({ keyId: pub.id, password: PASSWORD, plan: burnPlan(pub.address) });
    if (signed.kind !== "evm") throw new Error("not evm");
    const tx = parseTransaction(signed.raw as Hex);
    expect(tx.chainId).toBe(8453);
    expect(tx.to?.toLowerCase()).toBe(TM.toLowerCase());
    expect(tx.value ?? 0n).toBe(0n);
    expect((await recoverTransactionAddress({ serializedTransaction: signed.raw as any })).toLowerCase()).toBe(k.address.toLowerCase());
    const d = decodeFunctionData({ abi: CIRCLE_ABI, data: tx.data! });
    expect(d.args[1]).toBe(19);
    expect(d.args[2]).toBe(pad32(FWD));
    expect(d.args[4]).toBe(pad32(FWD));
    expect(readCctpHookData(d.args[7]).recipient).toBe(k.address.toLowerCase());
  });

  test("a foreign recipient is refused by the signer and by the vault", async () => {
    const k = newEvmKey();
    expect(() => signWithdrawPlan(burnPlan(k.address, { recipient: STRANGER }), k.bytes, k.address)).toThrow(/own address only/);
    const { vault } = await newVault();
    const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "b", network: "evm:base" });
    expect(await codeOf(vault.signWithdrawal({ keyId: pub.id, password: PASSWORD, plan: burnPlan(pub.address, { recipient: STRANGER }) }))).toBe("bad_input");
    expect(() => assertCctpPlanMatches(burnPlan(k.address, { recipient: STRANGER }), CFG)).toThrow(/own address only/);
  });

  test("another forwarder, TokenMessenger, domain, dex or a fee at the amount is refused", () => {
    const k = newEvmKey();
    const sign = (over: Partial<Extract<WithdrawPlan, { kind: "evm_cctp_burn" }>>) => () => signWithdrawPlan(burnPlan(k.address, over), k.bytes, k.address);
    expect(sign({ forwarder: STRANGER })).toThrow(/forwarder/);
    expect(sign({ to: STRANGER })).toThrow(/TokenMessengerV2/);
    expect(sign({ destinationDomain: 3 })).toThrow(/HyperEVM/);
    expect(sign({ destinationDex: 7 })).toThrow(/balance to credit/);
    expect(sign({ maxFee: "25000000" })).toThrow(/below the amount/);
    expect(sign({})).not.toThrow();
  });

  test("an approve goes only to TokenMessengerV2, for exactly the amount", () => {
    const k = newEvmKey();
    const approve: WithdrawPlan = { kind: "evm_approve", chain: "arbitrum", chainId: 42161, from: k.address, to: TM, token: USDC.arbitrum, amountRaw: "25000000", nonce: 0, gas: "60000", maxFeePerGas: "20000000", maxPriorityFeePerGas: "0", rpc: CFG.evm.arbitrum.rpc };
    const signed = signWithdrawPlan(approve, k.bytes, k.address);
    if (signed.kind !== "evm") throw new Error("not evm");
    const tx = parseTransaction(signed.raw as Hex);
    expect(tx.to?.toLowerCase()).toBe(USDC.arbitrum.toLowerCase());
    expect(decodeFunctionData({ abi: ERC20_ABI, data: tx.data! }).args).toEqual([TM, 25_000_000n]);
    expect(() => signWithdrawPlan({ ...approve, to: STRANGER }, k.bytes, k.address)).toThrow(/TokenMessengerV2/);
  });
});

describe("the device's move: approve, wait, then burn", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  async function setup(o: Parameters<typeof chainStub>[0] = {}, cfg: WalletConfig = CFG) {
    const { vault } = await newVault();
    const k = newEvmKey();
    const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "a", network: "evm:arbitrum" });
    const stub = chainStub(o);
    globalThis.fetch = stub.f;
    const api = (async (path: string) => { if (path === "/api/wallet-config") return cfg; throw new Error(`unexpected ${path}`); }) as any;
    const ui = createVaultUi({ vault, api, location: "web" });
    return { ...stub, me: pub.address, w: ui.withdrawer, k };
  }

  test("allowance short: the approve is sent and mined first, the burn after it, both from the device", async () => {
    let allowance = 0n;
    const s = await setup({ allowance: () => allowance });
    // the approve lands once it is sent: the next quote sees the allowance
    const origSent = s.sent;
    const push = origSent.push.bind(origSent);
    origSent.push = (...items) => { allowance = 25_000_000n; return push(...items); };
    const r = await s.w.moveToHyperliquid({ chain: "arbitrum", from: s.me, amount: "25", password: PASSWORD });
    expect(s.sent).toHaveLength(2);
    const [first, second] = s.sent.map((x) => parseTransaction(x.raw));
    expect(first!.to?.toLowerCase()).toBe(USDC.arbitrum.toLowerCase());
    expect(decodeFunctionData({ abi: ERC20_ABI, data: first!.data! }).functionName).toBe("approve");
    expect(second!.to?.toLowerCase()).toBe(TM.toLowerCase());
    expect(readCctpHookData(decodeFunctionData({ abi: CIRCLE_ABI, data: second!.data! }).args[7]).recipient).toBe(s.me.toLowerCase());
    expect(second!.nonce).toBe(first!.nonce! + 1);
    expect(r.approval).toBeTruthy();
    // every request went to the chain's RPC or Circle's fee API, nothing to tome's server
    expect(s.urls.every((u) => u.startsWith("https://arb.example/") || u.startsWith("https://iris-api.circle.com/"))).toBe(true);
  });

  test("allowance already there: one transaction, the burn", async () => {
    const s = await setup({ allowance: 10n ** 12n });
    await s.w.moveToHyperliquid({ chain: "arbitrum", from: s.me, amount: "25", password: PASSWORD });
    expect(s.sent).toHaveLength(1);
    expect(parseTransaction(s.sent[0]!.raw).to?.toLowerCase()).toBe(TM.toLowerCase());
  });

  test("a failed approval stops before the burn", async () => {
    const s = await setup({ allowance: 0n, receipt: { status: "0x0" } });
    await expect(s.w.moveToHyperliquid({ chain: "arbitrum", from: s.me, amount: "25", password: PASSWORD })).rejects.toThrow(/approval failed/);
    expect(s.sent).toHaveLength(1);
  });

  test("hl.deposit_route 'bridge2': the legacy transfer to Bridge2, Arbitrum only", async () => {
    const cfg: WalletConfig = { ...CFG, hyperliquid: { ...CFG.hyperliquid, depositRoute: "bridge2" } };
    const s = await setup({}, cfg);
    expect(await s.w.moveChains()).toEqual(["arbitrum"]);
    await expect(s.w.moveToHyperliquid({ chain: "base", from: s.me, amount: "25", password: PASSWORD })).rejects.toThrow(/Arbitrum only/);
    await s.w.moveToHyperliquid({ chain: "arbitrum", from: s.me, amount: "25", password: PASSWORD });
    const tx = parseTransaction(s.sent[0]!.raw);
    expect(tx.to?.toLowerCase()).toBe(USDC.arbitrum.toLowerCase());
    expect(decodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]), data: tx.data! }).args[0].toLowerCase()).toBe(cfg.hyperliquid.bridge2.toLowerCase());
  });

  test("cctp route: the move starts from Arbitrum, Base and Ethereum", async () => {
    const s = await setup();
    expect(await s.w.moveChains()).toEqual(["arbitrum", "base", "ethereum"]);
  });
});
