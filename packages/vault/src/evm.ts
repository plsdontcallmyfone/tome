// What the device will sign on an EVM chain: Uniswap v3 swaps on the listed chains, and nothing else.
//
// A transaction is signed only when every one of these holds (checkEvmTx):
//   - the chain is one listed in EVM_NETWORKS, and it is the chain of the key's own network;
//   - it is an EIP-1559 transaction with no access list;
//   - it goes to that chain's SwapRouter02 and is multicall(deadline, [...]) made only of exactInputSingle (the
//     output paid to this key or held by the router), unwrapWETH9 (paid to this key) and refundETH; or
//   - it goes anywhere else with no value and is approve(SwapRouter02, amount), nothing more.
// Any other target, any transfer, any value sent to a non-router address, an unlisted chain id: refused.
//
// Live = mainnet (owner 2026-12-25, docs/MAINNET.md): new keys are Arbitrum One, Base and Ethereum. Sepolia and
// Base Sepolia stay listed only so a key already holding a testnet position can still sign its close.
//
// The device has no config, so the router addresses are a constant here. KEEP THEM IN SYNC with the config rows
// evm.<network>.router in packages/db/migrations (0027 testnets, 0029 Arbitrum, 0036 Base and Ethereum).
import { decodeFunctionData, keccak256, parseAbi, serializeTransaction, type Hex, type TransactionSerializableEIP1559 } from "viem";
import { VaultError } from "./errors";

export const EVM_NETWORKS = {
  // Uniswap SwapRouter02 from developers.uniswap.org/contracts/v3/reference/deployments, checked read-only on chain
  // 2026-12-25 (eth_getCode non-empty, factory() is the chain's UniswapV3Factory, WETH9() is the chain's WETH).
  arbitrum: { chainId: 42161, router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45", name: "Arbitrum" },
  base: { chainId: 8453, router: "0x2626664c2603336e57b271c5c0b26f421741e481", name: "Base" },
  ethereum: { chainId: 1, router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45", name: "Ethereum" },
  // testnets: closing older positions only; sign-up and phrase import no longer add keys here
  sepolia: { chainId: 11155111, router: "0x3bfa4769fb09eefc5a80d6e87c3b9c650f7ae48e", name: "Sepolia" },
  "base-sepolia": { chainId: 84532, router: "0x94cc0aac535ccdb3c01d6787d6413c739ae12bc4", name: "Base Sepolia" },
} as const;
export type EvmNetwork = keyof typeof EVM_NETWORKS;
/** The only chain ids the vault signs for. */
export const EVM_CHAIN_IDS: readonly number[] = Object.values(EVM_NETWORKS).map((n) => n.chainId);

/** An unsigned EIP-1559 transaction as the server prepares it. Quantities are 0x hex strings or decimal strings. */
export interface EvmTxFields {
  type?: "eip1559";
  chainId: number;
  nonce: number;
  to: string;
  data: string;
  value: string;
  gas: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  /** a label the server adds ("approve", "swap"); not signed */
  kind?: string;
  accessList?: unknown;
}

const ROUTER_ABI = parseAbi([
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])",
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function refundETH() payable",
]);
const ERC20_ABI = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
/** SwapRouter02's own placeholders: MSG_SENDER (address(1)) and ADDRESS_THIS (address(2)). */
const MSG_SENDER = "0x0000000000000000000000000000000000000001";
const ADDRESS_THIS = "0x0000000000000000000000000000000000000002";

const refuse = (why: string): never => { throw new VaultError("bad_input", why); };
const isAddr = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const quantity = (v: unknown, what: string): bigint => {
  if (typeof v === "string" && /^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(v)) return BigInt(v);
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  return refuse(`The ${what} in this transaction is not valid, so it was not signed.`);
};

/** The network of a key imported for EVM ("evm:sepolia" -> "sepolia"), or null. */
export function evmNetworkOfKey(keyNetwork: string): EvmNetwork | null {
  const n = keyNetwork.startsWith("evm:") ? keyNetwork.slice(4) : "";
  return n in EVM_NETWORKS ? (n as EvmNetwork) : null;
}

function checkRouterCall(data: Hex, keyAddress: string, router: string): void {
  let outer: ReturnType<typeof decodeFunctionData<typeof ROUTER_ABI>>;
  try { outer = decodeFunctionData({ abi: ROUTER_ABI, data }); } catch { return refuse("This router call could not be read, so it was not signed."); }
  if (outer.functionName !== "multicall") refuse("tome only signs Uniswap swaps sent as one multicall. This request is something else, so it was refused.");
  const inner = (outer.args as readonly [bigint, readonly Hex[]])[1];
  if (inner.length === 0 || inner.length > 4) refuse("This swap has an unexpected number of steps, so it was refused.");
  let swaps = 0, heldByRouter = false, unwrapped = false;
  for (const call of inner) {
    let d: ReturnType<typeof decodeFunctionData<typeof ROUTER_ABI>>;
    try { d = decodeFunctionData({ abi: ROUTER_ABI, data: call }); } catch { return refuse("A step of this swap could not be read, so it was not signed."); }
    if (d.functionName === "exactInputSingle") {
      const p = (d.args as readonly [{ recipient: string }])[0];
      const to = p.recipient.toLowerCase();
      // the output goes to this key, or stays in the router for an unwrap that pays this key
      if (to !== keyAddress && to !== router && to !== MSG_SENDER && to !== ADDRESS_THIS) refuse("This swap pays its output to another address, so it was refused.");
      if (to === router || to === ADDRESS_THIS) heldByRouter = true;
      swaps++;
    } else if (d.functionName === "unwrapWETH9") {
      const recipient = String((d.args as readonly [bigint, string])[1]).toLowerCase();
      if (recipient !== keyAddress && recipient !== MSG_SENDER) refuse("This swap pays ETH to another address, so it was refused.");
      unwrapped = true;
    } else if (d.functionName === "refundETH") {
      // returns unspent ETH to the sender
    } else {
      refuse("tome only signs swaps. This router call does something else, so it was refused.");
    }
  }
  if (swaps !== 1) refuse("tome signs one swap at a time. This request is something else, so it was refused.");
  // output left in the router could be taken by anyone: it must be unwrapped to this key in the same call
  if (heldByRouter && !unwrapped) refuse("This swap leaves its output in the router, so it was refused.");
}

/**
 * Throws VaultError unless `tx` is a swap through the router of `network` or an approve of that router,
 * signed for this key. Returns the viem-serializable transaction to hash and sign.
 */
export function checkEvmTx(tx: EvmTxFields, network: string, keyAddress: string): TransactionSerializableEIP1559 {
  const net = EVM_NETWORKS[network as EvmNetwork];
  if (!net) refuse("tome signs EVM transactions on Sepolia and Base Sepolia only. This one is for another network, so it was refused.");
  if (!tx || typeof tx !== "object") refuse("This transaction could not be read, so it was not signed.");
  if (tx.type !== undefined && tx.type !== "eip1559") refuse("tome only signs EIP-1559 transactions. This one is another kind, so it was refused.");
  if (tx.accessList !== undefined && !(Array.isArray(tx.accessList) && tx.accessList.length === 0)) refuse("This transaction carries an access list, so it was refused.");
  if (!Number.isSafeInteger(tx.chainId) || !EVM_CHAIN_IDS.includes(tx.chainId)) refuse("This transaction is not for a network tome signs on (Sepolia, Base Sepolia or Arbitrum), so it was refused.");
  if (tx.chainId !== net!.chainId) refuse(`This transaction is for chain ${tx.chainId}, not ${net!.name}, so it was refused.`);
  if (!Number.isSafeInteger(tx.nonce) || tx.nonce < 0) refuse("The transaction number (nonce) is not valid, so it was not signed.");
  if (!isAddr(tx.to)) refuse("This transaction has no valid target, so it was not signed.");
  if (typeof tx.data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(tx.data) || tx.data.length > 20_000) refuse("This transaction's data could not be read, so it was not signed.");
  const value = quantity(tx.value, "value"), gas = quantity(tx.gas, "gas limit");
  const maxFeePerGas = quantity(tx.maxFeePerGas, "fee"), maxPriorityFeePerGas = quantity(tx.maxPriorityFeePerGas, "tip");
  if (gas === 0n || gas > 3_000_000n) refuse("The gas limit of this transaction is out of range, so it was not signed.");
  if (maxPriorityFeePerGas > maxFeePerGas) refuse("The fees of this transaction are not valid, so it was not signed.");
  const key = keyAddress.toLowerCase(), router = net!.router;
  const to = tx.to.toLowerCase();
  const data = tx.data as Hex;
  if (to === router) {
    checkRouterCall(data, key, router);
  } else {
    // anywhere else: only approve(router, amount), with no value
    if (value !== 0n) refuse("This transaction sends ETH to an address that is not the swap router, so it was refused.");
    let d: ReturnType<typeof decodeFunctionData<typeof ERC20_ABI>>;
    try { d = decodeFunctionData({ abi: ERC20_ABI, data }); } catch { return refuse("tome only signs swaps and approvals for the swap router. This transaction is something else, so it was refused."); }
    const spender = String((d.args as readonly [string, bigint])[0]).toLowerCase();
    if (spender !== router) refuse("This approval lets an address other than the swap router spend your tokens, so it was refused.");
  }
  return { type: "eip1559", chainId: tx.chainId, nonce: tx.nonce, to: tx.to as Hex, data, value, gas, maxFeePerGas, maxPriorityFeePerGas };
}

/** The digest an EIP-1559 transaction is signed over. */
export function evmTxDigest(tx: TransactionSerializableEIP1559): Uint8Array {
  const h = keccak256(serializeTransaction(tx));
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(2 + i * 2, 4 + i * 2), 16);
  return out;
}

/** The signed raw transaction from its fields and a { r, s, v } signature (v 27 or 28). */
export function serializeSignedEvmTx(tx: TransactionSerializableEIP1559, sig: { r: string; s: string; v: number }): string {
  const pad = (h: string) => `0x${h.slice(2).padStart(64, "0")}` as Hex;
  return serializeTransaction(tx, { r: pad(sig.r), s: pad(sig.s), yParity: sig.v - 27 });
}
