// signEvmTx: the device signs Uniswap swaps through the chain's own router and approvals of it, nothing else.
import { describe, expect, test } from "vitest";
import { encodeFunctionData, parseAbi, parseTransaction, recoverTransactionAddress, type Hex } from "viem";
import { EVM_NETWORKS } from "../src/index";
import { codeOf, newEvmKey, newSolKey, newVault } from "./helpers";

const ROUTER = parseAbi([
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])",
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function sweepToken(address token, uint256 amountMinimum, address recipient) payable",
]);
const ERC20 = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function transfer(address to, uint256 amount) returns (bool)"]);
const WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const SEP = EVM_NETWORKS.sepolia;
const OTHER = "0x1111111111111111111111111111111111111111";

const swapData = (recipient: string, extra: Hex[] = []) => encodeFunctionData({
  abi: ROUTER, functionName: "multicall",
  args: [9999999999n, [encodeFunctionData({ abi: ROUTER, functionName: "exactInputSingle", args: [{ tokenIn: WETH, tokenOut: USDC, fee: 500, recipient: recipient as Hex, amountIn: 10n ** 15n, amountOutMinimum: 1n, sqrtPriceLimitX96: 0n }] }), ...extra]],
});
const tx = (o: Partial<Record<string, any>> = {}) => ({
  type: "eip1559" as const, chainId: SEP.chainId, nonce: 7, to: SEP.router, data: "0x", value: "0x0", gas: "0x30d40", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x5f5e100", ...o,
});

async function setup(network = "evm:sepolia") {
  const { vault } = await newVault();
  const k = newEvmKey();
  const pub = await vault.importKey({ kind: "evm_pk", secret: k.hex0x, label: "e", network });
  return { vault, k, pub };
}

describe("signEvmTx", () => {
  test("signs an approve then a swap; each recovers to the key and decodes to the same fields", async () => {
    const { vault, k, pub } = await setup();
    const approve = tx({ to: USDC, nonce: 7, data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [SEP.router as Hex, 5_000_000n] }) });
    const swap = tx({ nonce: 8, data: swapData(k.address), value: "0x38d7ea4c68000" });
    const signed = await vault.signEvmTx({ keyId: pub.id, network: "sepolia", txs: [approve, swap] });
    expect(signed).toHaveLength(2);
    for (const [i, raw] of signed.entries()) {
      const p = parseTransaction(raw as Hex);
      expect(p.chainId).toBe(SEP.chainId);
      expect(p.nonce).toBe(7 + i);
      expect((await recoverTransactionAddress({ serializedTransaction: raw as any })).toLowerCase()).toBe(k.address.toLowerCase());
    }
    expect(parseTransaction(signed[1] as Hex).value).toBe(10n ** 15n);
  });

  test("signs a sell that unwraps WETH to the key", async () => {
    const { vault, k, pub } = await setup();
    const unwrap = encodeFunctionData({ abi: ROUTER, functionName: "unwrapWETH9", args: [1n, k.address as Hex] });
    const signed = await vault.signEvmTx({ keyId: pub.id, network: "sepolia", txs: [tx({ data: swapData(SEP.router, [unwrap]) })] });
    expect(signed).toHaveLength(1);
  });

  const refusals: [string, (k: { address: string }) => any[], string?][] = [
    ["Ethereum's chain id on a Sepolia key", (k) => [tx({ chainId: 1, data: swapData(k.address) })]],
    ["Base's chain id on a Sepolia key", (k) => [tx({ chainId: 8453, data: swapData(k.address) })]],
    ["an unlisted chain id (Optimism)", (k) => [tx({ chainId: 10, data: swapData(k.address) })]],
    ["the other testnet's chain id", (k) => [tx({ chainId: 84532, data: swapData(k.address) })]],
    ["a target that is not the router", (k) => [tx({ to: OTHER, data: swapData(k.address) })]],
    ["value to a non-router address", () => [tx({ to: USDC, value: "0x1", data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [SEP.router as Hex, 1n] }) })]],
    ["an approve to a spender that is not the router", () => [tx({ to: USDC, data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [OTHER, 1n] }) })]],
    ["a token transfer", () => [tx({ to: USDC, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [OTHER, 1n] }) })]],
    ["a swap paying another address", () => [tx({ data: swapData(OTHER) })]],
    ["a swap left in the router with no unwrap", () => [tx({ data: swapData(SEP.router) })]],
    ["a sweep from the router", (k) => [tx({ data: encodeFunctionData({ abi: ROUTER, functionName: "multicall", args: [1n, [encodeFunctionData({ abi: ROUTER, functionName: "sweepToken", args: [USDC, 0n, k.address as Hex] })]] }) })]],
    ["a plain ETH send", () => [tx({ to: OTHER, value: "0x1", data: "0x" })]],
    ["a legacy transaction", (k) => [tx({ type: "legacy", data: swapData(k.address) })]],
    ["nonces out of order", (k) => [tx({ nonce: 3, data: swapData(k.address) }), tx({ nonce: 5, data: swapData(k.address) })]],
  ];
  for (const [what, make] of refusals) {
    test(`refuses ${what}`, async () => {
      const { vault, k, pub } = await setup();
      expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "sepolia", txs: make(k) }))).toBe("bad_input");
    });
  }

  // Live = mainnet (2026-12-25): Arbitrum, Base and Ethereum keys sign through their own chain's SwapRouter02
  for (const net of ["arbitrum", "base", "ethereum"] as const) {
    test(`signs a swap on ${net} with an evm:${net} key`, async () => {
      const { vault, k, pub } = await setup(`evm:${net}`);
      const n = EVM_NETWORKS[net];
      const signed = await vault.signEvmTx({ keyId: pub.id, network: net, txs: [tx({ chainId: n.chainId, to: n.router, data: swapData(k.address) })] });
      const p = parseTransaction(signed[0] as Hex);
      expect(p.chainId).toBe(n.chainId);
      expect(p.to?.toLowerCase()).toBe(n.router);
    });
  }

  test("mainnet routers are the ones checked on chain", () => {
    expect(EVM_NETWORKS.arbitrum).toMatchObject({ chainId: 42161, router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45" });
    expect(EVM_NETWORKS.base).toMatchObject({ chainId: 8453, router: "0x2626664c2603336e57b271c5c0b26f421741e481" });
    expect(EVM_NETWORKS.ethereum).toMatchObject({ chainId: 1, router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45" });
  });

  test("a Base key refuses Ethereum's chain, and a Base swap sent to another router", async () => {
    const { vault, k, pub } = await setup("evm:base");
    const eth = EVM_NETWORKS.ethereum, base = EVM_NETWORKS.base;
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "ethereum", txs: [tx({ chainId: eth.chainId, to: eth.router, data: swapData(k.address) })] }))).toBe("bad_input");
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "base", txs: [tx({ chainId: eth.chainId, to: eth.router, data: swapData(k.address) })] }))).toBe("bad_input");
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "base", txs: [tx({ chainId: base.chainId, to: eth.router, data: swapData(k.address) })] }))).toBe("bad_input");
  });

  test("refuses a network other than the key's", async () => {
    const { vault, k, pub } = await setup("evm:sepolia");
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "base-sepolia", txs: [tx({ chainId: 84532, to: EVM_NETWORKS["base-sepolia"].router, data: swapData(k.address) })] }))).toBe("bad_input");
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "mainnet", txs: [tx({ data: swapData(k.address) })] }))).toBe("bad_input");
  });

  test("refuses a Hyperliquid-network EVM key, an hl_api key and a Solana key", async () => {
    const { vault } = await newVault();
    const e = newEvmKey(), h = newEvmKey(), s = newSolKey();
    const hlNet = await vault.importKey({ kind: "evm_pk", secret: e.hex0x, label: "a", network: "hyperliquid:testnet" });
    const api = await vault.importKey({ kind: "hl_api", secret: h.hex0x, label: "b", network: "hyperliquid:testnet", mainAddress: "0x1719884eb866cb12b2287399b15f7db5e7d775ea" });
    const sol = await vault.importKey({ kind: "sol_pk", secret: s.base58, label: "c", network: "solana:devnet" });
    for (const id of [hlNet.id, api.id, sol.id]) {
      expect(await codeOf(vault.signEvmTx({ keyId: id, network: "sepolia", txs: [tx({ data: swapData(e.address) })] }))).toBe("bad_input");
    }
  });

  test("signs nothing when the vault is locked", async () => {
    const { vault, k, pub } = await setup();
    await vault.lock();
    expect(await codeOf(vault.signEvmTx({ keyId: pub.id, network: "sepolia", txs: [tx({ data: swapData(k.address) })] }))).toBe("locked");
  });
});
