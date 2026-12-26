// Withdrawals (withdraw.ts + Vault.signWithdrawal): what the device signs when the person withdraws, and proof that the
// trade signer still refuses every transfer. No real transaction is sent: every network call goes to a stub.
import { describe, expect, test } from "vitest";
import { parseTransaction, recoverTransactionAddress, type Hex } from "viem";
import { PublicKey, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import {
  signUserSignedAction,
  typedDataDigest,
  recoverAddress,
  WITHDRAW_SIGN_TYPES,
  withdraw3Spec,
  userSignedTypedData,
} from "@tome/hl";
import {
  associatedTokenAddress,
  broadcastWithdrawal,
  checkDestination,
  erc20TransferData,
  fromRaw,
  hlWithdrawDigest,
  quoteWithdrawal,
  recoverEvmAddress,
  toRaw,
  type WalletConfig,
  type WithdrawPlan,
} from "../src/index";
import { signDigestBytes } from "../src/hl-sign";
import { signWithdrawPlan } from "../src/withdraw";
import { PASSWORD, codeOf, newEvmKey, newSolKey, newVault } from "./helpers";

// The vendor SDK's public test key (hyperliquid-python-sdk tests/signing_test.py). Not a secret.
const VENDOR_TEST_KEY = "0x0123456789012345678901234567890123456789012345678901234567890123";
const DEST = "0x5e9ee1089755c3435139848e47e6635505d5a13a";
const USDC_ARB = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const USDC_SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BRIDGE2 = "0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7";
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

const CFG: WalletConfig = {
  hyperliquid: { exchangeUrl: "https://api.hyperliquid.xyz/exchange", infoUrl: "https://api.hyperliquid.xyz/info", bridge2: BRIDGE2, minDepositUsdc: 5, withdrawFeeUsd: 1, signatureChainId: "0xa4b1", explorer: "https://app.hyperliquid.xyz/explorer" },
  evm: {
    arbitrum: { chainId: 42161, rpc: "https://arb.example/rpc", usdc: USDC_ARB, explorer: "https://arbiscan.io", name: "Arbitrum" },
    base: { chainId: 8453, rpc: "https://base.example/rpc", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", explorer: "https://basescan.org", name: "Base" },
    ethereum: { chainId: 1, rpc: "https://eth.example/rpc", usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", explorer: "https://etherscan.io", name: "Ethereum" },
  },
  solana: { rpc: "https://sol.example/rpc", usdcMint: USDC_SOL, explorer: "https://solscan.io" },
};

/** A fetch stub: answers JSON-RPC by method and Hyperliquid info by type, and records every request. */
function stub(answers: Record<string, unknown | ((params: any) => unknown)>) {
  const calls: { url: string; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body });
    const key = body.method ?? body.type ?? (body.action ? "exchange" : "?");
    const a = answers[key];
    if (a === undefined) throw new Error(`unexpected call ${key}`);
    const v = typeof a === "function" ? (a as (p: any) => unknown)(body.params ?? body) : a;
    const payload = body.method ? { jsonrpc: "2.0", id: 1, result: v } : v;
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("Hyperliquid withdraw3", () => {
  test("digest matches packages/hl and the vendor's own withdraw vector (signing_test.py)", () => {
    // vendor vector: chain 0x66eee, testnet, amount "1", time 1687816341423
    const vendor = signUserSignedAction(VENDOR_TEST_KEY.slice(2), { destination: DEST, amount: "1", time: 1687816341423 }, WITHDRAW_SIGN_TYPES, "HyperliquidTransaction:Withdraw", false);
    const digest = hlWithdrawDigest({ to: DEST, amount: "1", time: 1687816341423, signatureChainId: "0x66eee", mainnet: false });
    const key = Uint8Array.from(Buffer.from(VENDOR_TEST_KEY.slice(2), "hex"));
    const mine = signDigestBytes(digest, key);
    expect(mine.r).toBe("0x8363524c799e90ce9bc41022f7c39b4e9bdba786e5f9c72b20e43e1462c37cf9");
    expect(mine.s).toBe("0x58b1411a775938b83e29182e8ef74975f9054c8e97ebf5ec2dc8d51bfc893881");
    expect(mine.v).toBe(28);
    expect(mine).toEqual({ r: vendor.signature.r, s: vendor.signature.s, v: vendor.signature.v });
  });

  test("mainnet with signatureChainId 0xa4b1: same digest as packages/hl's typed data, recovers to the key", () => {
    const spec = withdraw3Spec(DEST, "12.5", 1735200000000);
    const td = userSignedTypedData(spec.action, spec.types, spec.primaryType, true);
    const domain = { ...td.domain, chainId: 42161 }; // the docs' mainnet example signs under Arbitrum One
    const msg = { ...td.message, time: 1735200000000 };
    const hlDigest = typedDataDigest(domain, spec.primaryType, spec.types, msg);
    const digest = hlWithdrawDigest({ to: DEST, amount: "12.5", time: 1735200000000, signatureChainId: "0xa4b1" });
    expect(Buffer.from(digest).toString("hex")).toBe(Buffer.from(hlDigest).toString("hex"));
    const k = newEvmKey();
    const sig = signDigestBytes(digest, k.bytes);
    expect(recoverEvmAddress(digest, sig)).toBe(k.address.toLowerCase());
    expect(recoverAddress(Buffer.from(hlDigest), sig).toLowerCase()).toBe(k.address.toLowerCase());
  });

  test("the vault signs it only with the password, and the body is Hyperliquid's documented shape", async () => {
    const { vault } = await newVault();
    const k = newEvmKey();
    const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "h", network: "hyperliquid:mainnet" });
    const plan: WithdrawPlan = { kind: "hl_withdraw3", chain: "hyperliquid", from: pub.address, to: DEST, amount: "12.5", time: 1735200000000, signatureChainId: "0xa4b1", exchangeUrl: CFG.hyperliquid.exchangeUrl };
    expect(await codeOf(vault.signWithdrawal({ keyId: pub.id, password: "wrong password!!", plan }))).toBe("wrong_password");
    const signed = await vault.signWithdrawal({ keyId: pub.id, password: PASSWORD, plan });
    expect(signed.kind).toBe("hl");
    if (signed.kind !== "hl") return;
    expect(signed.url).toBe("https://api.hyperliquid.xyz/exchange");
    const body = JSON.parse(signed.body);
    expect(body.action).toEqual({ type: "withdraw3", signatureChainId: "0xa4b1", hyperliquidChain: "Mainnet", destination: DEST, amount: "12.5", time: 1735200000000 });
    expect(body.nonce).toBe(1735200000000);
    expect(body.vaultAddress).toBeUndefined();
    const digest = hlWithdrawDigest({ to: DEST, amount: "12.5", time: 1735200000000, signatureChainId: "0xa4b1" });
    expect(recoverEvmAddress(digest, body.signature)).toBe(k.address.toLowerCase());
  });

  test("an API wallet, a key of another network, or another wallet's plan is refused", async () => {
    const { vault } = await newVault();
    const k = newEvmKey();
    const api = await vault.importKey({ kind: "hl_api", secret: k.hex0x, label: "a", network: "hyperliquid:mainnet", mainAddress: "0x1719884eb866cb12b2287399b15f7db5e7d775ea" });
    const plan = (from: string): WithdrawPlan => ({ kind: "hl_withdraw3", chain: "hyperliquid", from, to: DEST, amount: "2", time: 1, signatureChainId: "0xa4b1", exchangeUrl: CFG.hyperliquid.exchangeUrl });
    await expect(vault.signWithdrawal({ keyId: api.id, password: PASSWORD, plan: plan(api.address) })).rejects.toThrow(/API wallet/);
    const base = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex0x, label: "b", network: "evm:base" });
    await expect(vault.signWithdrawal({ keyId: base.id, password: PASSWORD, plan: plan(base.address) })).rejects.toThrow(/not hyperliquid:mainnet/);
    const hl = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex0x, label: "c", network: "hyperliquid:mainnet" });
    await expect(vault.signWithdrawal({ keyId: hl.id, password: PASSWORD, plan: plan(DEST) })).rejects.toThrow(/another wallet/);
  });
});

describe("EVM transfers", () => {
  test("ERC20 transfer calldata is transfer(to, amount) exactly", () => {
    const data = erc20TransferData(DEST, 12_500_000n);
    expect(data).toBe(
      "0xa9059cbb" + DEST.slice(2).padStart(64, "0") + (12_500_000).toString(16).padStart(64, "0"),
    );
  });

  test("the signed USDC transfer on Arbitrum decodes to the token, the calldata, chain 42161, and recovers to the key", async () => {
    const { vault } = await newVault();
    const k = newEvmKey();
    const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "a", network: "evm:arbitrum" });
    const plan: WithdrawPlan = { kind: "evm_erc20", chain: "arbitrum", chainId: 42161, from: pub.address, to: DEST, token: USDC_ARB, amountRaw: "12500000", nonce: 3, gas: "60000", maxFeePerGas: "20000000", maxPriorityFeePerGas: "0", rpc: CFG.evm.arbitrum.rpc };
    const signed = await vault.signWithdrawal({ keyId: pub.id, password: PASSWORD, plan });
    if (signed.kind !== "evm") throw new Error("not evm");
    const tx = parseTransaction(signed.raw as Hex);
    expect(tx.chainId).toBe(42161);
    expect(tx.to?.toLowerCase()).toBe(USDC_ARB.toLowerCase());
    expect(tx.value ?? 0n).toBe(0n);
    expect(tx.data).toBe(erc20TransferData(DEST, 12_500_000n));
    expect(tx.nonce).toBe(3);
    expect((await recoverTransactionAddress({ serializedTransaction: signed.raw as any })).toLowerCase()).toBe(k.address.toLowerCase());
  });

  test("a native ETH send on Base is a plain value transfer to the destination", async () => {
    const k = newEvmKey();
    const plan: WithdrawPlan = { kind: "evm_native", chain: "base", chainId: 8453, from: k.address, to: DEST, amountRaw: "1000000000000000", nonce: 0, gas: "21000", maxFeePerGas: "1000000", maxPriorityFeePerGas: "1000", rpc: CFG.evm.base.rpc };
    const signed = signWithdrawPlan(plan, k.bytes, k.address);
    if (signed.kind !== "evm") throw new Error("not evm");
    const tx = parseTransaction(signed.raw as Hex);
    expect(tx.to?.toLowerCase()).toBe(DEST);
    expect(tx.value).toBe(10n ** 15n);
    expect(tx.data ?? "0x").toBe("0x");
    expect(tx.chainId).toBe(8453);
  });

  test("a chain id that is not the chain's own, or a testnet chain, is refused", () => {
    const k = newEvmKey();
    const plan = { kind: "evm_native", chain: "base", chainId: 1, from: k.address, to: DEST, amountRaw: "1", nonce: 0, gas: "21000", maxFeePerGas: "1", maxPriorityFeePerGas: "1", rpc: "https://x" } as WithdrawPlan;
    expect(() => signWithdrawPlan(plan, k.bytes, k.address)).toThrow(/chain/);
    expect(() => signWithdrawPlan({ ...plan, chain: "sepolia", chainId: 11155111 } as unknown as WithdrawPlan, k.bytes, k.address)).toThrow();
  });
});

describe("Solana transfers", () => {
  test("the recipient's token account is the same one @solana/web3.js derives", () => {
    const s = newSolKey();
    const [expected] = PublicKey.findProgramAddressSync(
      [new PublicKey(s.address).toBuffer(), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(), new PublicKey(USDC_SOL).toBuffer()],
      new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    );
    expect(associatedTokenAddress(s.address, USDC_SOL)).toBe(expected.toBase58());
  });

  test("SPL transferChecked (with create-if-missing) has the right programs, accounts and data, and a valid signature", async () => {
    const { vault } = await newVault();
    const s = newSolKey();
    const pub = await vault.importKey({ kind: "sol_pk", secret: s.base58, label: "s", network: "solana:mainnet" });
    const to = newSolKey().address;
    const plan: WithdrawPlan = { kind: "sol_spl", chain: "solana", from: pub.address, to, amountRaw: "2500000", mint: USDC_SOL, decimals: 6, createAta: true, blockhash: BLOCKHASH, rpc: CFG.solana.rpc };
    const signed = await vault.signWithdrawal({ keyId: pub.id, password: PASSWORD, plan });
    if (signed.kind !== "sol") throw new Error("not sol");
    const tx = Transaction.from(Buffer.from(signed.txBase64, "base64"));
    expect(tx.verifySignatures()).toBe(true);
    expect(tx.feePayer?.toBase58()).toBe(s.address);
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    expect(tx.instructions).toHaveLength(2);
    const [create, xfer] = tx.instructions;
    const src = associatedTokenAddress(s.address, USDC_SOL), dst = associatedTokenAddress(to, USDC_SOL);
    expect(create!.programId.toBase58()).toBe("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    expect([...create!.data]).toEqual([1]);
    expect(create!.keys.map((k) => k.pubkey.toBase58())).toEqual([s.address, dst, to, USDC_SOL, "11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"]);
    expect(xfer!.programId.toBase58()).toBe("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(xfer!.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [src, false, true],
      [USDC_SOL, false, false],
      [dst, false, true],
      [s.address, true, true], // writable here only because the owner also pays the fee
    ]);
    expect(xfer!.data[0]).toBe(12);
    expect(Buffer.from(xfer!.data.subarray(1, 9)).readBigUInt64LE()).toBe(2_500_000n);
    expect(xfer!.data[9]).toBe(6);
  });

  test("a SOL send is SystemProgram.transfer to the destination", () => {
    const s = newSolKey();
    const to = newSolKey().address;
    const plan: WithdrawPlan = { kind: "sol_transfer", chain: "solana", from: s.address, to, amountRaw: "123456789", blockhash: BLOCKHASH, rpc: CFG.solana.rpc };
    const signed = signWithdrawPlan(plan, s.bytes, s.address);
    if (signed.kind !== "sol") throw new Error("not sol");
    const tx = Transaction.from(Buffer.from(signed.txBase64, "base64"));
    expect(tx.verifySignatures()).toBe(true);
    const ix = tx.instructions[0]!;
    expect(ix.programId.equals(SystemProgram.programId)).toBe(true);
    const decoded = SystemInstruction.decodeTransfer(ix);
    expect(decoded.fromPubkey.toBase58()).toBe(s.address);
    expect(decoded.toPubkey.toBase58()).toBe(to);
    expect(BigInt(decoded.lamports)).toBe(123456789n);
  });
});

describe("the trade signer still refuses every transfer", () => {
  test("signHlAction refuses withdraw3, usdSend and spotSend", async () => {
    const { vault } = await newVault();
    const pub = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex0x, label: "h", network: "hyperliquid:mainnet" });
    for (const type of ["withdraw3", "usdSend", "spotSend", "usdClassTransfer"]) {
      const action = { type, signatureChainId: "0xa4b1", hyperliquidChain: "Mainnet", destination: DEST, amount: "1", time: 1 };
      expect(await codeOf(vault.signHlAction({ keyId: pub.id, action, nonce: 1 }))).toBe("bad_input");
    }
  });

  test("signEvmTx refuses an ERC20 transfer and a plain ETH send", async () => {
    const { vault } = await newVault();
    const k = newEvmKey();
    const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "a", network: "evm:arbitrum" });
    const base = { type: "eip1559" as const, chainId: 42161, nonce: 0, gas: "0x186a0", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x0" };
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "arbitrum", txs: [{ ...base, to: USDC_ARB, data: erc20TransferData(DEST, 1n), value: "0x0" }] }))).toBe("bad_input");
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "arbitrum", txs: [{ ...base, to: DEST, data: "0x", value: "0x1" }] }))).toBe("bad_input");
  });
});

describe("quote and send (stubbed network)", () => {
  test("addresses are checked per chain", () => {
    expect(checkDestination("arbitrum", DEST).ok).toBe(true);
    expect(checkDestination("arbitrum", "0x5E9ee1089755c3435139848e47e6635505d5a13a").ok).toBe(false); // bad checksum
    expect(checkDestination("arbitrum", "0x5e9ee1089755c3435139848e47e6635505d5a1").ok).toBe(false);
    expect(checkDestination("solana", USDC_SOL).ok).toBe(true);
    expect(checkDestination("solana", DEST).ok).toBe(false);
    expect(checkDestination("base", USDC_SOL).ok).toBe(false);
    expect(checkDestination("solana", "0OIl" + USDC_SOL.slice(4)).ok).toBe(false);
  });

  test("amounts convert without floats and refuse extra decimals", () => {
    expect(toRaw("12.5", 6)).toBe(12_500_000n);
    expect(fromRaw(12_500_000n, 6)).toBe("12.5");
    expect(() => toRaw("1.0000001", 6)).toThrow();
    expect(() => toRaw("-1", 6)).toThrow();
    expect(() => toRaw("1e3", 6)).toThrow();
  });

  test("Hyperliquid: the fee is the config's, the max is Hyperliquid's withdrawable, and send goes to Hyperliquid only", async () => {
    const from = newEvmKey().address;
    const { f, calls } = stub({ clearinghouseState: { withdrawable: "40.1234567", marginSummary: {} }, exchange: { status: "ok", response: { type: "default" } } });
    const q = await quoteWithdrawal({ chain: "hyperliquid", asset: "USDC", from, to: DEST, amount: "40" }, CFG, f);
    expect(q.fee).toMatchObject({ value: "1", unit: "USDC" });
    expect(q.receive).toEqual({ value: "39", unit: "USDC" });
    expect(q.balance.value).toBe("40.123456");
    await expect(quoteWithdrawal({ chain: "hyperliquid", asset: "USDC", from, to: DEST, amount: "41" }, CFG, f)).rejects.toThrow(/withdraw 40.123456/);
    await expect(quoteWithdrawal({ chain: "hyperliquid", asset: "USDC", from, to: DEST, amount: "1" }, CFG, f)).rejects.toThrow(/fee/);
    const k = newEvmKey();
    const plan: WithdrawPlan = { ...(q.plan as any), from: k.address };
    const res = await broadcastWithdrawal(signWithdrawPlan(plan, k.bytes, k.address), CFG, f);
    expect(res.status).toMatch(/accepted/);
    const sent = calls.filter((c) => c.body.action);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.hyperliquid.xyz/exchange");
    // nothing about the withdrawal went anywhere else
    expect(calls.every((c) => c.url.startsWith("https://api.hyperliquid.xyz/"))).toBe(true);
  });

  test("the bridge move refuses less than Hyperliquid's minimum and anything but Bridge2", async () => {
    const from = newEvmKey().address;
    const { f } = stub({
      eth_call: (p: any) => (p[0].data.startsWith("0x313ce567") ? "0x6" : "0x" + (100_000_000n).toString(16)),
      eth_getBalance: "0x" + (10n ** 16n).toString(16),
      eth_getTransactionCount: "0x2",
      eth_getBlockByNumber: { baseFeePerGas: "0x989680" },
      eth_maxPriorityFeePerGas: "0x0",
      eth_estimateGas: "0xea60",
    });
    await expect(quoteWithdrawal({ chain: "arbitrum", asset: "USDC", from, to: BRIDGE2, amount: "4.99", purpose: "hl_deposit" }, CFG, f)).rejects.toThrow(/5 USDC or more/);
    await expect(quoteWithdrawal({ chain: "arbitrum", asset: "USDC", from, to: DEST, amount: "10", purpose: "hl_deposit" }, CFG, f)).rejects.toThrow(/bridge only/);
    await expect(quoteWithdrawal({ chain: "arbitrum", asset: "USDC", from, to: BRIDGE2, amount: "10" }, CFG, f)).rejects.toThrow(/Move to Hyperliquid/);
    const q = await quoteWithdrawal({ chain: "arbitrum", asset: "USDC", from, to: BRIDGE2, amount: "10", purpose: "hl_deposit" }, CFG, f);
    expect(q.plan).toMatchObject({ kind: "evm_erc20", chain: "arbitrum", chainId: 42161, to: BRIDGE2, token: USDC_ARB, amountRaw: "10000000", nonce: 2, gas: String((0xea60 * 12) / 10) });
    expect(q.fee.unit).toBe("ETH");
    await expect(quoteWithdrawal({ chain: "arbitrum", asset: "USDC", from, to: BRIDGE2, amount: "101", purpose: "hl_deposit" }, CFG, f)).rejects.toThrow(/holds 100 USDC/);
  });

  test("Solana USDC to a wallet without a USDC account: rent shown, token accounts refused as destinations", async () => {
    const from = newSolKey().address, to = newSolKey().address;
    const answers = {
      getAccountInfo: (p: any) => (p[0] === USDC_SOL ? { value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { info: { decimals: 6 } } } } } : { value: null }),
      getBalance: { value: 50_000_000 },
      getLatestBlockhash: { value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1 } },
      getTokenAccountBalance: { value: { amount: "9000000", decimals: 6, uiAmountString: "9" } },
      getMinimumBalanceForRentExemption: 2039280,
      getFeeForMessage: { value: 5000 },
    };
    const { f } = stub(answers);
    const q = await quoteWithdrawal({ chain: "solana", asset: "USDC", from, to, amount: "2.5" }, CFG, f);
    expect(q.plan).toMatchObject({ kind: "sol_spl", createAta: true, amountRaw: "2500000", decimals: 6 });
    expect(q.extra).toMatchObject({ value: "0.00203928", unit: "SOL" });
    expect(q.fee).toMatchObject({ value: "0.000005", unit: "SOL" });
    const { f: f2 } = stub({ ...answers, getAccountInfo: (p: any) => (p[0] === to ? { value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } } : answers.getAccountInfo(p)) });
    await expect(quoteWithdrawal({ chain: "solana", asset: "USDC", from, to, amount: "2.5" }, CFG, f2)).rejects.toThrow(/token account/);
  });
});
