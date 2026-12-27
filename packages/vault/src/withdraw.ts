// Withdrawals and the USDC -> Hyperliquid move, built, signed and sent on the user's device.
//
// This is a separate path from the trade signer, on purpose. The trade allowlists (HL_SIGNABLE_ACTION_TYPES in
// hl-sign.ts, checkEvmTx in evm.ts, assertAgentMaySend in packages/hl) are unchanged and still refuse every transfer,
// so the chat, agents and tome's server can never move money. Only the Withdraw and Deposit sheets reach this file,
// after the person typed the destination and the amount and entered the vault password again
// (Vault.signWithdrawal asks for it every time, even when the vault is unlocked).
//
// Nothing here goes through tome's server. The device reads the chain (balances, nonce, gas, blockhash) from the
// venue's public endpoint, signs, and sends the signed payload straight to that venue:
//   Hyperliquid  withdraw3, EIP-712 user-signed, POST to Hyperliquid's /exchange
//   EVM          native send or ERC20 transfer on Arbitrum, Base, Ethereum, to the configured public RPC
//   HL deposit   Circle CCTP V2 (default, hl.deposit_route 'cctp'): approve + depositForBurnWithHook on Arbitrum,
//                Base or Ethereum, minted on HyperEVM to Circle's CctpForwarder and credited to this same address
//                on HyperCore; or the legacy Bridge2 transfer on Arbitrum (hl.deposit_route 'bridge2')
//   Solana       SystemProgram.transfer or SPL transferChecked (recipient token account made if missing)
// The settings (RPC addresses, USDC addresses, Bridge2, fee, minimum) come from GET /api/wallet-config, which is
// public data; a wrong RPC could lie about a balance but cannot change who receives the money, because the
// destination is typed by the person and is what gets signed.
import { sha256 } from "@noble/hashes/sha2";
import { ed25519 } from "@noble/curves/ed25519";
import { base58 } from "@scure/base";
import {
  decodeFunctionData,
  encodeFunctionData,
  hashTypedData,
  isAddress,
  keccak256,
  parseAbi,
  serializeTransaction,
  type Hex,
  type TransactionSerializableEIP1559,
} from "viem";
import { concat, fromBase64, toBase64, utf8, type Bytes } from "./bytes";
import { VaultError } from "./errors";
import { EVM_NETWORKS, evmTxDigest, serializeSignedEvmTx } from "./evm";
import { signDigestBytes, type HlSignature } from "./hl-sign";

// ------------------------------------------------------------------ types

export type WithdrawEvmChain = "arbitrum" | "base" | "ethereum";
export type WithdrawChain = "hyperliquid" | WithdrawEvmChain | "solana";
export type WithdrawAsset = "USDC" | "ETH" | "SOL";
export const WITHDRAW_EVM_CHAINS: readonly WithdrawEvmChain[] = ["arbitrum", "base", "ethereum"];

/** The public settings a device needs, as GET /api/wallet-config returns them (all config rows). */
export interface WalletConfig {
  hyperliquid: {
    exchangeUrl: string;
    infoUrl: string;
    /** Hyperliquid's Bridge2 on Arbitrum (hl.bridge2_address) */
    bridge2: string;
    /** hl.min_deposit_usdc: a smaller deposit is not credited and is lost */
    minDepositUsdc: number;
    /** hl.withdraw_fee_usd: taken from the amount by Hyperliquid */
    withdrawFeeUsd: number;
    /** hl.signature_chain_id, "0xa4b1" */
    signatureChainId: string;
    explorer: string;
    /** hl.deposit_route: "cctp" (Circle CCTP V2 into HyperCore, default) or "bridge2" (legacy, Arbitrum only) */
    depositRoute?: HlDepositRoute;
    /** hl.activation_fee_usdc: Hyperliquid's one-time fee on a new account's first outbound action */
    activationFeeUsdc?: number;
  };
  evm: Record<WithdrawEvmChain, { chainId: number; rpc: string; usdc: string; explorer: string; name: string }>;
  solana: { rpc: string; usdcMint: string; explorer: string };
  /** Circle CCTP V2 into HyperCore (migration 0041). Absent on an older server: the move then uses Bridge2. */
  cctp?: CctpConfig;
}

export type HlDepositRoute = "cctp" | "bridge2";

export interface CctpConfig {
  /** cctp.fee_api: Circle's Iris fee endpoint, GET <feeApi>/<sourceDomain>/<destinationDomain> */
  feeApi: string;
  /** cctp.finality_threshold: 1000 Fast Transfer, 2000 Standard */
  finalityThreshold: number;
  /** cctp.fee_buffer_pct: added on top of the protocol fee Circle quotes (Circle suggests 10 to 20) */
  feeBufferPct: number;
  /** cctp.forward_fee_level: which forwardFee level of the quote to pay, "low" | "med" | "high" */
  forwardFeeLevel: "low" | "med" | "high";
  /** cctp.hypercore.domain: HyperEVM's CCTP domain (19) */
  hypercoreDomain: number;
  /** cctp.hypercore.forwarder: Circle's CctpForwarder on HyperEVM (mintRecipient and destinationCaller) */
  forwarder: string;
  /** cctp.hypercore.destination_dex: 0 credits the perps balance, 4294967295 the spot balance */
  destinationDex: number;
  /** per source chain: CCTP domain, TokenMessengerV2, Circle's average Fast Transfer attestation time */
  chains: Partial<Record<WithdrawEvmChain, { domain: number; tokenMessenger: string; etaSecs: number }>>;
}

/** What the person asked for. `to` is always typed by them; nothing fills it in, except the bridge move. */
export interface WithdrawRequest {
  chain: WithdrawChain;
  asset: WithdrawAsset;
  /** the wallet the money leaves (the key's address) */
  from: string;
  to: string;
  /** decimal amount as typed, in the asset's units ("12.5") */
  amount: string;
  /** "hl_deposit": Arbitrum USDC to Hyperliquid's legacy Bridge2 (Deposit sheet, hl.deposit_route 'bridge2') */
  purpose?: "withdraw" | "hl_deposit";
}

/** Everything the device will sign, as fields. The signer builds the bytes from these, so what is shown is what is signed. */
export type WithdrawPlan =
  | {
      kind: "hl_withdraw3";
      chain: "hyperliquid";
      from: string;
      to: string;
      /** wire amount in USD ("12.3") */
      amount: string;
      time: number;
      signatureChainId: string;
      exchangeUrl: string;
    }
  | {
      kind: "evm_native" | "evm_erc20";
      chain: WithdrawEvmChain;
      chainId: number;
      from: string;
      to: string;
      /** ERC20 contract (evm_erc20 only) */
      token?: string;
      amountRaw: string;
      nonce: number;
      gas: string;
      maxFeePerGas: string;
      maxPriorityFeePerGas: string;
      rpc: string;
    }
  | {
      /** USDC approve of exactly the amount to the chain's TokenMessengerV2, the first step of a CCTP move */
      kind: "evm_approve";
      chain: WithdrawEvmChain;
      chainId: number;
      from: string;
      /** the spender, TokenMessengerV2 */
      to: string;
      token: string;
      amountRaw: string;
      nonce: number;
      gas: string;
      maxFeePerGas: string;
      maxPriorityFeePerGas: string;
      rpc: string;
    }
  | {
      /** TokenMessengerV2.depositForBurnWithHook to HyperEVM, forwarded to `recipient` on HyperCore */
      kind: "evm_cctp_burn";
      chain: WithdrawEvmChain;
      chainId: number;
      from: string;
      /** TokenMessengerV2 */
      to: string;
      /** USDC, the burn token */
      token: string;
      amountRaw: string;
      destinationDomain: number;
      /** CctpForwarder on HyperEVM: both mintRecipient and destinationCaller */
      forwarder: string;
      /** who is credited on HyperCore: always the signing key's own address */
      recipient: string;
      destinationDex: number;
      maxFee: string;
      minFinalityThreshold: number;
      nonce: number;
      gas: string;
      maxFeePerGas: string;
      maxPriorityFeePerGas: string;
      rpc: string;
    }
  | {
      kind: "sol_transfer" | "sol_spl";
      chain: "solana";
      from: string;
      to: string;
      amountRaw: string;
      /** sol_spl only */
      mint?: string;
      decimals?: number;
      /** sol_spl only: add a create-if-missing of the recipient's token account */
      createAta?: boolean;
      blockhash: string;
      rpc: string;
    };

export interface Amount { value: string; unit: string }

export interface WithdrawQuote {
  plan: WithdrawPlan;
  /** "Hyperliquid to Arbitrum", "Base", "Solana" */
  network: string;
  /** what leaves the wallet for the recipient */
  amount: Amount;
  /** the network or venue fee, with where it comes from */
  fee: Amount & { note: string };
  /** extra the sender pays, e.g. the rent for the recipient's new token account */
  extra: (Amount & { note: string }) | null;
  /** what arrives */
  receive: Amount;
  /** what the wallet holds of this asset now, read from the chain */
  balance: Amount;
  notes: string[];
}

export type SignedWithdrawal =
  | { kind: "hl"; url: string; body: string; from: string }
  | { kind: "evm"; rpc: string; raw: string; hash: string; chain: WithdrawEvmChain }
  | { kind: "sol"; rpc: string; txBase64: string; signature: string };

export interface WithdrawResult {
  /** transaction hash or signature; for Hyperliquid the account address (it gives no hash) */
  id: string;
  /** an explorer link */
  url: string;
  /** what Hyperliquid or the RPC answered, short */
  status: string;
}

type Fetch = typeof fetch;

// ------------------------------------------------------------------ amounts

const refuse = (why: string): never => { throw new VaultError("bad_input", why); };

/** "12.5" with 6 decimals -> 12500000n. Refuses more decimals than the asset has, signs, exponents, junk. */
export function toRaw(amount: string, decimals: number): bigint {
  const s = String(amount ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(s) && !/^\.\d+$/.test(s)) return refuse("Enter the amount as a number, like 25 or 0.5.");
  const [whole = "", frac = ""] = s.split(".");
  if (frac.length > decimals) return refuse(`This asset has at most ${decimals} decimals.`);
  return BigInt((whole || "0") + frac.padEnd(decimals, "0"));
}

/** 12500000n with 6 decimals -> "12.5" */
export function fromRaw(raw: bigint, decimals: number): string {
  const neg = raw < 0n;
  const v = neg ? -raw : raw;
  const s = v.toString().padStart(decimals + 1, "0");
  const whole = decimals ? s.slice(0, -decimals) : s;
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Decimals per asset where the venue fixes them. USDC on EVM and Solana is read from the chain instead. */
const NATIVE_DECIMALS = { ETH: 18, SOL: 9 } as const;
/** Hyperliquid USD amounts: 6 decimals, like the USDC it settles in. */
const HL_DECIMALS = 6;

// ------------------------------------------------------------------ addresses

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export function isSolanaAddress(a: string): boolean {
  if (typeof a !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return false;
  try { return base58.decode(a).length === 32; } catch { return false; }
}

/** Is `to` a valid destination on `chain`? EVM: 0x + 40 hex, and a mixed-case address must carry a correct checksum. */
export function checkDestination(chain: WithdrawChain, to: string): { ok: true } | { ok: false; reason: string } {
  const a = String(to ?? "").trim();
  if (!a) return { ok: false, reason: "Enter the address to send to." };
  if (chain === "solana") {
    if (a.startsWith("0x")) return { ok: false, reason: "That is an EVM address. Solana addresses look like 7xKX...gAsU." };
    return isSolanaAddress(a) ? { ok: true } : { ok: false, reason: "That is not a Solana address." };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
    return { ok: false, reason: isSolanaAddress(a) ? "That is a Solana address. This network needs a 0x address." : "That is not a 0x address (0x and 40 characters)." };
  }
  if (!isAddress(a, { strict: true })) return { ok: false, reason: "The capital letters in this address do not match its checksum. Copy it again." };
  if (/^0x0{40}$/i.test(a)) return { ok: false, reason: "That is the zero address. Money sent there is lost." };
  return { ok: true };
}

const sameAddr = (chain: WithdrawChain, a: string, b: string) => (chain === "solana" ? a === b : a.toLowerCase() === b.toLowerCase());

// ------------------------------------------------------------------ JSON-RPC

async function rpc<T = any>(f: Fetch, url: string, method: string, params: unknown[]): Promise<T> {
  let res: Response;
  try {
    res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  } catch {
    throw new Error(`Could not reach ${hostOf(url)}. Check your connection and try again.`);
  }
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !j) throw new Error(`${hostOf(url)} answered ${res.status}. Try again in a moment.`);
  if (j.error) throw new Error(`${hostOf(url)}: ${String(j.error.message ?? "request failed").slice(0, 200)}`);
  return j.result as T;
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return "the network"; } };

// ------------------------------------------------------------------ Hyperliquid

export const HL_WITHDRAW_TYPES = [
  { name: "hyperliquidChain", type: "string" },
  { name: "destination", type: "string" },
  { name: "amount", type: "string" },
  { name: "time", type: "uint64" },
] as const;

/** The withdraw3 action as Hyperliquid's docs give it (bridge2 page): type, signatureChainId, hyperliquidChain,
 *  destination, amount, time. Mainnet only: tome trades live on mainnet. */
export function hlWithdrawAction(p: { to: string; amount: string; time: number; signatureChainId: string; mainnet?: boolean }) {
  return {
    type: "withdraw3",
    signatureChainId: p.signatureChainId,
    hyperliquidChain: p.mainnet === false ? "Testnet" : "Mainnet",
    destination: p.to,
    amount: p.amount,
    time: p.time,
  } as const;
}

/** The EIP-712 digest of a withdraw3 (domain HyperliquidSignTransaction / 1 / signatureChainId / 0x0). */
export function hlWithdrawDigest(p: { to: string; amount: string; time: number; signatureChainId: string; mainnet?: boolean }): Bytes {
  const a = hlWithdrawAction(p);
  const h = hashTypedData({
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: parseInt(p.signatureChainId, 16), verifyingContract: "0x0000000000000000000000000000000000000000" },
    types: { "HyperliquidTransaction:Withdraw": HL_WITHDRAW_TYPES },
    primaryType: "HyperliquidTransaction:Withdraw",
    message: { hyperliquidChain: a.hyperliquidChain, destination: a.destination, amount: a.amount, time: BigInt(a.time) },
  });
  return hexBytes(h);
}

function hexBytes(h: string): Bytes {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function hlInfo<T = any>(f: Fetch, url: string, body: unknown): Promise<T> {
  let res: Response;
  try { res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); } catch {
    throw new Error("Could not reach Hyperliquid. Check your connection and try again.");
  }
  if (!res.ok) throw new Error(`Hyperliquid answered ${res.status}. Try again in a moment.`);
  return (await res.json()) as T;
}

/** What Hyperliquid lets this account withdraw now (perps account `withdrawable`, USD). */
export async function hlWithdrawable(cfg: WalletConfig, user: string, f: Fetch = fetch): Promise<bigint> {
  const st: any = await hlInfo(f, cfg.hyperliquid.infoUrl, { type: "clearinghouseState", user });
  const w = String(st?.withdrawable ?? "");
  if (!/^\d+(\.\d+)?$/.test(w)) throw new Error("Hyperliquid did not say how much this account can withdraw.");
  const [whole, frac = ""] = w.split(".");
  return BigInt(whole + frac.slice(0, HL_DECIMALS).padEnd(HL_DECIMALS, "0")); // truncated, never rounded up
}

// ------------------------------------------------------------------ EVM

const ERC20 = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

async function evmCall(f: Fetch, rpcUrl: string, to: string, data: Hex): Promise<string> {
  return rpc<string>(f, rpcUrl, "eth_call", [{ to, data }, "latest"]);
}

async function erc20Decimals(f: Fetch, rpcUrl: string, token: string): Promise<number> {
  const r = await evmCall(f, rpcUrl, token, encodeFunctionData({ abi: ERC20, functionName: "decimals" }));
  const n = Number(BigInt(r));
  if (!Number.isInteger(n) || n < 0 || n > 36) throw new Error("The token did not report its decimals.");
  return n;
}

async function erc20Balance(f: Fetch, rpcUrl: string, token: string, owner: string): Promise<bigint> {
  return BigInt(await evmCall(f, rpcUrl, token, encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [owner as Hex] })));
}

async function evmFees(f: Fetch, rpcUrl: string): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  const [block, tip] = await Promise.all([
    rpc<any>(f, rpcUrl, "eth_getBlockByNumber", ["latest", false]),
    rpc<string>(f, rpcUrl, "eth_maxPriorityFeePerGas", []).catch(() => "0x0"),
  ]);
  const base = BigInt(block?.baseFeePerGas ?? "0x0");
  const maxPriorityFeePerGas = BigInt(tip);
  // twice the current base fee plus the tip: room for a few full blocks, and only what is used is charged
  return { maxFeePerGas: base * 2n + maxPriorityFeePerGas, maxPriorityFeePerGas };
}

// Base is an OP Stack chain: besides gas it charges a data fee for posting the transaction to Ethereum, taken from the
// balance on top of gas * price. Its GasPriceOracle predeploy prices it (docs.optimism.io, "Transaction fees").
// Arbitrum's estimateGas already includes its L1 part; Ethereum has none.
const OP_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F";
const ORACLE_ABI = parseAbi(["function getL1Fee(bytes data) view returns (uint256)"]);
async function l1DataFee(f: Fetch, chain: WithdrawEvmChain, rpcUrl: string, t: { chainId: number; nonce: number; to: string; data: Hex; value: bigint; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }): Promise<bigint> {
  if (chain !== "base") return 0n;
  const unsigned = serializeTransaction({ type: "eip1559", chainId: t.chainId, nonce: t.nonce, to: t.to as Hex, data: t.data, value: t.value, gas: t.gas, maxFeePerGas: t.maxFeePerGas, maxPriorityFeePerGas: t.maxPriorityFeePerGas });
  const r = await evmCall(f, rpcUrl, OP_GAS_PRICE_ORACLE, encodeFunctionData({ abi: ORACLE_ABI, functionName: "getL1Fee", args: [unsigned] }));
  // a signed transaction is about 68 bytes longer than the unsigned one priced here: add a quarter for room
  return (BigInt(r) * 5n) / 4n;
}

type EvmPlan = Extract<WithdrawPlan, { kind: "evm_native" | "evm_erc20" | "evm_approve" | "evm_cctp_burn" }>;

function evmTxOf(plan: EvmPlan): TransactionSerializableEIP1559 {
  const amount = BigInt(plan.amountRaw);
  const common = {
    type: "eip1559" as const,
    chainId: plan.chainId,
    nonce: plan.nonce,
    gas: BigInt(plan.gas),
    maxFeePerGas: BigInt(plan.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(plan.maxPriorityFeePerGas),
  };
  if (plan.kind === "evm_native") return { ...common, to: plan.to as Hex, value: amount, data: "0x" };
  if (plan.kind === "evm_approve") return { ...common, to: plan.token as Hex, value: 0n, data: erc20ApproveData(plan.to, amount) };
  if (plan.kind === "evm_cctp_burn") {
    return {
      ...common,
      to: plan.to as Hex,
      value: 0n,
      data: cctpBurnData({ amountRaw: amount, destinationDomain: plan.destinationDomain, forwarder: plan.forwarder, burnToken: plan.token, maxFee: BigInt(plan.maxFee), minFinalityThreshold: plan.minFinalityThreshold, recipient: plan.recipient, destinationDex: plan.destinationDex }),
    };
  }
  return { ...common, to: plan.token as Hex, value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [plan.to as Hex, amount] }) };
}

/** The calldata of an ERC20 transfer (exported for tests and for the review screen). */
export function erc20TransferData(to: string, amountRaw: bigint): Hex {
  return encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [to as Hex, amountRaw] });
}

/** The calldata of an ERC20 approve (the first step of a CCTP move: exactly the amount, never unlimited). */
export function erc20ApproveData(spender: string, amountRaw: bigint): Hex {
  return encodeFunctionData({ abi: ERC20, functionName: "approve", args: [spender as Hex, amountRaw] });
}

// ------------------------------------------------------------------ Circle CCTP V2 into HyperCore
//
// Sources (read 2026-12-27):
//   https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/bridge2
//     "CCTP is the preferred method for minting USDC natively on the Hyperliquid L1." "The legacy bridge is deprecated."
//   https://developers.circle.com/cctp/concepts/cctp-on-hypercore
//     two steps: standard CCTP to HyperEVM, then the CctpForwarder (called by the burn's hook) deposits into the
//     CoreDepositWallet, which credits HyperCore. "There is no minimum deposit amount."
//   https://developers.circle.com/cctp/howtos/transfer-usdc-from-ethereum-to-hypercore
//     approve TokenMessengerV2, then depositForBurnWithHook(amount, destinationDomain 19, mintRecipient = CctpForwarder,
//     burnToken = USDC, destinationCaller = CctpForwarder, maxFee = protocol fee + forwarding fee,
//     minFinalityThreshold 1000, hookData). "the same steps apply to any EVM chain that supports CCTP via
//     TokenMessengerV2". A wrong mintRecipient or destinationCaller leaves the money stuck for good.
//   https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore (hook data layout below)
//   https://github.com/circlefin/hyperevm-circle-contracts src/messages/CctpForwarderHookData.sol (the forwarder
//     reads the recipient from bytes 32-51 and the destination dex from bytes 52-55, version must be 0)
//   https://developers.circle.com/cctp/references/hypercore-contract-addresses (CctpForwarder)
//   https://developers.circle.com/cctp/evm-smart-contracts (TokenMessengerV2, domains 0 Ethereum, 3 Arbitrum, 6 Base,
//     19 HyperEVM)
//   https://developers.circle.com/cctp/concepts/fees (maxFee; GET /v2/burn/USDC/fees; buffer of 10 to 20 percent)
//
// The device has no config of its own and a server could be wrong, so the contracts a CCTP move may touch are pinned
// here as well. The signer refuses a plan whose TokenMessengerV2, CctpForwarder or domain differs from these, and the
// quote refuses settings that differ. KEEP THEM IN SYNC with the cctp.* config rows (migration 0041).
// Checked read-only on chain 2026-12-27: TokenMessengerV2 has code on Arbitrum, Base and Ethereum, its
// localMessageTransmitter's localDomain is 3, 6 and 0, remoteTokenMessengers(19) is TokenMessengerV2 on HyperEVM;
// on HyperEVM (chain 999) CctpForwarder.tokenMessenger() is TokenMessengerV2 and
// tokenToForwardingAddress(USDC 0xb88339CB7199b77E23DB6E890353E22632Ba630f) is the CoreDepositWallet
// 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24; MessageTransmitterV2.localDomain() there is 19.
export const CCTP_PINNED = {
  hypercoreDomain: 19,
  forwarder: "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757",
  chains: {
    arbitrum: { domain: 3, tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d" },
    base: { domain: 6, tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d" },
    ethereum: { domain: 0, tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d" },
  } as Record<WithdrawEvmChain, { domain: number; tokenMessenger: string }>,
} as const;

/** destinationDex values the forwarder understands: 0 perps, uint32 max spot. */
export const HYPERCORE_DEX = { perps: 0, spot: 4294967295 } as const;

const TOKEN_MESSENGER_V2 = parseAbi([
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
  "function localMinter() view returns (address)",
]);
const TOKEN_MINTER_V2 = parseAbi(["function burnLimitsPerMessage(address token) view returns (uint256)"]);

const lowerEq = (a: string, b: string) => String(a).toLowerCase() === String(b).toLowerCase();
const bytes32Of = (addr: string) => `0x${addr.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
const addrOf32 = (b: string) => `0x${b.slice(-40)}`;

/**
 * The forwarder hook, as Circle's guide gives it: "cctp-forward" padded to 24 bytes, version 0 (uint32), data length 24
 * (uint32), the HyperCore recipient (20 bytes), the destination dex (uint32, big-endian).
 */
export function cctpHookData(recipient: string, destinationDex: number): Hex {
  if (!/^0x[0-9a-fA-F]{40}$/.test(recipient)) return refuse("The Hyperliquid address is not valid, so nothing was signed.");
  if (!Number.isInteger(destinationDex) || destinationDex < 0 || destinationDex > 0xffffffff) return refuse("The Hyperliquid balance to credit is not valid, so nothing was signed.");
  const magic = Array.from(utf8("cctp-forward"), (b) => b.toString(16).padStart(2, "0")).join("").padEnd(48, "0");
  return `0x${magic}00000000${(24).toString(16).padStart(8, "0")}${recipient.slice(2).toLowerCase()}${destinationDex.toString(16).padStart(8, "0")}` as Hex;
}

/** Reads a hook back: { recipient, destinationDex }, or throws when it is not exactly the forwarder hook above. */
export function readCctpHookData(hook: string): { recipient: string; destinationDex: number } {
  const h = String(hook).toLowerCase();
  if (!/^0x[0-9a-f]{112}$/.test(h)) throw new Error("not a forwarder hook");
  const expectPrefix = cctpHookData("0x0000000000000000000000000000000000000000", 0).slice(0, 2 + 64);
  if (h.slice(0, 2 + 64) !== expectPrefix) throw new Error("not a forwarder hook");
  return { recipient: `0x${h.slice(66, 106)}`, destinationDex: parseInt(h.slice(106, 114), 16) };
}

export interface CctpBurnArgs {
  amountRaw: bigint;
  destinationDomain: number;
  forwarder: string;
  burnToken: string;
  maxFee: bigint;
  minFinalityThreshold: number;
  recipient: string;
  destinationDex: number;
}

/** depositForBurnWithHook calldata: mintRecipient and destinationCaller are both the forwarder, the hook names the recipient. */
export function cctpBurnData(a: CctpBurnArgs): Hex {
  return encodeFunctionData({
    abi: TOKEN_MESSENGER_V2,
    functionName: "depositForBurnWithHook",
    args: [a.amountRaw, a.destinationDomain, bytes32Of(a.forwarder), a.burnToken as Hex, bytes32Of(a.forwarder), a.maxFee, a.minFinalityThreshold, cctpHookData(a.recipient, a.destinationDex)],
  });
}

/** Decodes depositForBurnWithHook calldata (tests, and the signer's last look). Throws on anything else. */
export function describeCctpBurn(data: Hex): CctpBurnArgs & { mintRecipient: string; destinationCaller: string } {
  const d = decodeFunctionData({ abi: TOKEN_MESSENGER_V2, data });
  if (d.functionName !== "depositForBurnWithHook") throw new Error("not a CCTP burn");
  const [amount, domain, mintRecipient, burnToken, destinationCaller, maxFee, minFinality, hook] = d.args as readonly [bigint, number, Hex, string, Hex, bigint, number, Hex];
  const { recipient, destinationDex } = readCctpHookData(hook);
  return { amountRaw: amount, destinationDomain: domain, forwarder: addrOf32(mintRecipient), mintRecipient: addrOf32(mintRecipient), destinationCaller: addrOf32(destinationCaller), burnToken, maxFee, minFinalityThreshold: minFinality, recipient, destinationDex };
}

/** Do the cctp.* settings for `chain` match the pinned contracts? Throws a plain sentence when not. */
export function assertCctpSettings(cfg: WalletConfig, chain: WithdrawEvmChain): { cc: CctpConfig; src: { domain: number; tokenMessenger: string; etaSecs: number } } {
  const cc = cfg.cctp;
  const src = cc?.chains?.[chain];
  if (!cc || !src) return refuse(`Moving USDC from ${words[chain]} to Hyperliquid is not set up.`);
  const pin = CCTP_PINNED.chains[chain];
  if (!pin || !lowerEq(src.tokenMessenger, pin.tokenMessenger) || src.domain !== pin.domain || !lowerEq(cc.forwarder, CCTP_PINNED.forwarder) || cc.hypercoreDomain !== CCTP_PINNED.hypercoreDomain) {
    return refuse("The CCTP settings do not match the contracts this app was built with, so nothing was signed.");
  }
  if (!/^https:\/\//.test(cc.feeApi)) return refuse("Circle's fee address in the settings is not https, so nothing was signed.");
  if (cc.destinationDex !== HYPERCORE_DEX.perps && cc.destinationDex !== HYPERCORE_DEX.spot) return refuse("The Hyperliquid balance to credit is not valid, so nothing was signed.");
  return { cc, src };
}

/** Does a signed-to-be plan still match the settings (and the pinned contracts)? Throws when not. */
export function assertCctpPlanMatches(plan: WithdrawPlan, cfg: WalletConfig): void {
  if (plan.kind !== "evm_approve" && plan.kind !== "evm_cctp_burn") return refuse("This is not a move to Hyperliquid, so it was not signed.");
  const { cc, src } = assertCctpSettings(cfg, plan.chain);
  if (!lowerEq(plan.to, src.tokenMessenger)) refuse("This move is not to Circle's TokenMessengerV2 in the settings, so it was not signed.");
  if (!lowerEq(plan.token, cfg.evm[plan.chain].usdc)) refuse("This move is not of USDC, so it was not signed.");
  if (plan.kind === "evm_cctp_burn") {
    if (!lowerEq(plan.forwarder, cc.forwarder) || plan.destinationDomain !== cc.hypercoreDomain) refuse("This move is not to Hyperliquid's forwarder in the settings, so it was not signed.");
    if (!lowerEq(plan.recipient, plan.from)) refuse("A move to Hyperliquid credits this wallet's own address only, so it was not signed.");
  }
}

export interface CctpFee {
  /** Circle's protocol fee in basis points for the configured finality (0 for Arbitrum to HyperCore) */
  protocolBps: number;
  /** the forwarding fee at the configured level, USDC subunits */
  forwardFee: bigint;
  /** what goes into maxFee: protocol fee plus buffer, plus the forwarding fee */
  maxFee: bigint;
}

/** GET <feeApi>/<src>/<dst>?forward=true&hyperCoreDeposit=true, as Circle's HyperCore guides do, and maxFee from it. */
export async function cctpFee(cfg: WalletConfig, chain: WithdrawEvmChain, amountRaw: bigint, f: Fetch = fetch): Promise<CctpFee> {
  const { cc, src } = assertCctpSettings(cfg, chain);
  const url = `${cc.feeApi.replace(/\/$/, "")}/${src.domain}/${cc.hypercoreDomain}?forward=true&hyperCoreDeposit=true`;
  let res: Response;
  try { res = await f(url, { method: "GET", headers: { accept: "application/json" } }); } catch {
    throw new Error("Could not read Circle's fee right now. Nothing was sent; try again.");
  }
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(j)) throw new Error(`Circle's fee service answered ${res.status}. Nothing was sent; try again.`);
  const row = j.find((r: any) => Number(r?.finalityThreshold) === cc.finalityThreshold);
  const bps = Number(row?.minimumFee);
  const fwdRaw = row?.forwardFee?.[cc.forwardFeeLevel];
  if (!row || !Number.isFinite(bps) || bps < 0 || !Number.isSafeInteger(Number(fwdRaw)) || Number(fwdRaw) < 0) {
    throw new Error("Circle's fee service did not give a fee for this move. Nothing was sent.");
  }
  // bps can have a decimal (1.3): work in hundredths of a basis point, round the fee up
  const centiBps = BigInt(Math.round(bps * 100));
  const protocol = (amountRaw * centiBps + 999_999n) / 1_000_000n;
  const buffered = (protocol * BigInt(100 + cc.feeBufferPct) + 99n) / 100n;
  const forwardFee = BigInt(fwdRaw);
  return { protocolBps: bps, forwardFee, maxFee: buffered + forwardFee };
}

export interface HlDepositQuote extends WithdrawQuote {
  route: HlDepositRoute;
  /** "approve": the next transaction is the USDC approval; "burn": the CCTP burn itself; "transfer": Bridge2 */
  step: "approve" | "burn" | "transfer";
  /** Circle's average attestation time for this chain (cctp.<chain>.eta_secs), null on Bridge2 */
  etaSecs: number | null;
}

/**
 * Quote the next step of a move of `amount` USDC from `from` on `chain` into the same address on Hyperliquid, by
 * CCTP. Reads the chain and Circle's fee; signs nothing. When the allowance is short the plan is the approve; once
 * that is mined, quoting again gives the burn.
 */
export async function quoteHlDeposit(p: { chain: WithdrawEvmChain; from: string; amount: string }, cfg: WalletConfig, f: Fetch = fetch): Promise<HlDepositQuote> {
  const chain = p.chain;
  if (!WITHDRAW_EVM_CHAINS.includes(chain)) refuse("Moves to Hyperliquid go from Arbitrum, Base or Ethereum.");
  const c = cfg.evm[chain];
  if (!c) return refuse(`${words[chain]} is not set up.`);
  if (c.chainId !== EVM_NETWORKS[chain].chainId) refuse(`The settings for ${words[chain]} name the wrong chain, so nothing was sent.`);
  const from = String(p.from ?? "").trim();
  const ok = checkDestination(chain, from);
  if (!ok.ok) refuse(ok.reason);
  const { cc, src } = assertCctpSettings(cfg, chain);

  const decimals = await erc20Decimals(f, c.rpc, c.usdc);
  const amount = toRaw(p.amount, decimals);
  if (amount <= 0n) refuse("Enter an amount above zero.");
  const minter = await evmCall(f, c.rpc, src.tokenMessenger, encodeFunctionData({ abi: TOKEN_MESSENGER_V2, functionName: "localMinter" })).then((r) => addrOf32(r));
  const [ethBal, usdcBal, allowance, nonceHex, fees, limit, fee] = await Promise.all([
    rpc<string>(f, c.rpc, "eth_getBalance", [from, "latest"]).then(BigInt),
    erc20Balance(f, c.rpc, c.usdc, from),
    evmCall(f, c.rpc, c.usdc, encodeFunctionData({ abi: ERC20, functionName: "allowance", args: [from as Hex, src.tokenMessenger as Hex] })).then(BigInt),
    rpc<string>(f, c.rpc, "eth_getTransactionCount", [from, "pending"]),
    evmFees(f, c.rpc),
    evmCall(f, c.rpc, minter, encodeFunctionData({ abi: TOKEN_MINTER_V2, functionName: "burnLimitsPerMessage", args: [c.usdc as Hex] })).then(BigInt),
    cctpFee(cfg, chain, amount, f),
  ]);
  if (amount > usdcBal) refuse(`This wallet holds ${fromRaw(usdcBal, decimals)} USDC on ${words[chain]}.`);
  if (amount > limit) refuse(`Circle moves at most ${fromRaw(limit, decimals)} USDC in one transfer. Move it in parts.`);
  if (fee.maxFee >= amount) refuse(`The amount must be more than Circle's fee of up to ${fromRaw(fee.maxFee, decimals)} USDC.`);

  const nonce = Number(BigInt(nonceHex));
  const step: "approve" | "burn" = allowance < amount ? "approve" : "burn";
  let plan: Extract<WithdrawPlan, { kind: "evm_approve" | "evm_cctp_burn" }>;
  const base = { chain, chainId: c.chainId, from, token: c.usdc, amountRaw: amount.toString(), nonce, maxFeePerGas: fees.maxFeePerGas.toString(), maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString(), rpc: c.rpc };
  let callTo: string, data: Hex;
  if (step === "approve") {
    callTo = c.usdc;
    data = erc20ApproveData(src.tokenMessenger, amount);
  } else {
    callTo = src.tokenMessenger;
    data = cctpBurnData({ amountRaw: amount, destinationDomain: cc.hypercoreDomain, forwarder: cc.forwarder, burnToken: c.usdc, maxFee: fee.maxFee, minFinalityThreshold: cc.finalityThreshold, recipient: from, destinationDex: cc.destinationDex });
  }
  const estimate = BigInt(await rpc<string>(f, c.rpc, "eth_estimateGas", [{ from, to: callTo, data, value: "0x0" }]));
  const gas = (estimate * 12n) / 10n;
  if (step === "approve") plan = { ...base, kind: "evm_approve", to: src.tokenMessenger, gas: gas.toString() };
  else plan = { ...base, kind: "evm_cctp_burn", to: src.tokenMessenger, destinationDomain: cc.hypercoreDomain, forwarder: cc.forwarder, recipient: from, destinationDex: cc.destinationDex, maxFee: fee.maxFee.toString(), minFinalityThreshold: cc.finalityThreshold, gas: gas.toString() };
  const l1 = await l1DataFee(f, chain, c.rpc, { chainId: c.chainId, nonce, to: callTo, data, value: 0n, gas, ...fees });
  const feeMax = gas * fees.maxFeePerGas + l1;
  if (feeMax > ethBal) refuse(`Not enough ETH on ${words[chain]} to pay the network fee (up to ${fromRaw(feeMax, 18)} ETH).`);

  const notes: string[] = [];
  notes.push(step === "approve"
    ? `Two transactions: first you allow Circle's CCTP contract to take exactly ${fromRaw(amount, decimals)} USDC, then the move itself, which has its own small ${words[chain]} network fee.`
    : `Circle burns the USDC on ${words[chain]} and mints it on HyperEVM, where it is credited to this same address on Hyperliquid${cc.destinationDex === HYPERCORE_DEX.spot ? " (spot balance)" : " (perps balance)"}.`);
  notes.push(`Circle attests a fast transfer from ${words[chain]} in about ${src.etaSecs} seconds on average; Hyperliquid credits it right after.`);
  const act = cfg.hyperliquid.activationFeeUsdc;
  if (typeof act === "number" && act > 0) notes.push(`A new Hyperliquid account pays a one-time ${act} USDC fee on its first withdrawal or transfer out, not on this deposit.`);
  return {
    plan,
    route: "cctp",
    step,
    etaSecs: src.etaSecs,
    network: `${words[chain]} to Hyperliquid`,
    amount: { value: fromRaw(amount, decimals), unit: "USDC" },
    fee: { value: fromRaw(fee.maxFee, decimals), unit: "USDC", note: fee.protocolBps > 0 ? "Circle's fee, at most (fast transfer fee plus forwarding into Hyperliquid), taken from the amount" : "Circle's forwarding fee into Hyperliquid, at most, taken from the amount" },
    extra: { value: fromRaw(feeMax, 18), unit: "ETH", note: step === "approve" ? `${words[chain]} network fee for the approval, at most (the move follows with its own)` : `${words[chain]} network fee, at most (usually less)` },
    receive: { value: fromRaw(amount - fee.maxFee, decimals), unit: "USDC" },
    balance: { value: fromRaw(usdcBal, decimals), unit: "USDC" },
    notes,
  };
}

/** Polls eth_getTransactionReceipt until the transaction is mined. Throws if it reverted or did not land in time. */
export async function waitForEvmReceipt(rpcUrl: string, hash: string, f: Fetch = fetch, opts: { timeoutMs?: number; everyMs?: number } = {}): Promise<void> {
  const until = Date.now() + (opts.timeoutMs ?? 180_000);
  for (;;) {
    const r = await rpc<any>(f, rpcUrl, "eth_getTransactionReceipt", [hash]).catch(() => null);
    if (r && r.status !== undefined) {
      if (BigInt(r.status) !== 1n) throw new Error("The approval failed on chain. Nothing was moved.");
      return;
    }
    if (Date.now() > until) throw new Error("The approval is still waiting for the network. Try the move again in a minute; the approval will be reused.");
    await new Promise((res) => setTimeout(res, opts.everyMs ?? 2000));
  }
}

// ------------------------------------------------------------------ Solana

function isOnCurve(b: Uint8Array): boolean {
  try { ed25519.ExtendedPoint.fromHex(b); return true; } catch { return false; }
}

/** find_program_address, as the Solana runtime does it. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): { address: string; bump: number } {
  const program = base58.decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concat([...seeds, new Uint8Array([bump]), program, utf8("ProgramDerivedAddress")]));
    if (!isOnCurve(h)) return { address: base58.encode(h), bump };
  }
  throw new Error("no program address");
}

/** The associated token account of `owner` for `mint` (classic token program). */
export function associatedTokenAddress(owner: string, mint: string): string {
  return findProgramAddress([base58.decode(owner), base58.decode(TOKEN_PROGRAM), base58.decode(mint)], ATA_PROGRAM).address;
}

interface SolIx { programId: string; keys: { pubkey: string; signer: boolean; writable: boolean }[]; data: Uint8Array }

function u64le(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  let x = v;
  for (let i = 0; i < 8; i++) { b[i] = Number(x & 0xffn); x >>= 8n; }
  return b;
}

function compactU16(n: number): Uint8Array {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v === 0) { out.push(b); return new Uint8Array(out); }
    out.push(b | 0x80);
  }
}

/** The instructions of a plan. */
export function solInstructions(plan: Extract<WithdrawPlan, { kind: "sol_transfer" | "sol_spl" }>): SolIx[] {
  const amount = BigInt(plan.amountRaw);
  if (plan.kind === "sol_transfer") {
    return [{
      programId: SYSTEM_PROGRAM,
      keys: [{ pubkey: plan.from, signer: true, writable: true }, { pubkey: plan.to, signer: false, writable: true }],
      data: concat([new Uint8Array([2, 0, 0, 0]), u64le(amount)]), // SystemInstruction::Transfer
    }];
  }
  const mint = plan.mint!, src = associatedTokenAddress(plan.from, mint), dst = associatedTokenAddress(plan.to, mint);
  const ixs: SolIx[] = [];
  if (plan.createAta) {
    ixs.push({
      programId: ATA_PROGRAM,
      keys: [
        { pubkey: plan.from, signer: true, writable: true },
        { pubkey: dst, signer: false, writable: true },
        { pubkey: plan.to, signer: false, writable: false },
        { pubkey: mint, signer: false, writable: false },
        { pubkey: SYSTEM_PROGRAM, signer: false, writable: false },
        { pubkey: TOKEN_PROGRAM, signer: false, writable: false },
      ],
      data: new Uint8Array([1]), // CreateIdempotent
    });
  }
  ixs.push({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: src, signer: false, writable: true },
      { pubkey: mint, signer: false, writable: false },
      { pubkey: dst, signer: false, writable: true },
      { pubkey: plan.from, signer: true, writable: false },
    ],
    data: concat([new Uint8Array([12]), u64le(amount), new Uint8Array([plan.decimals!])]), // TransferChecked
  });
  return ixs;
}

/** A legacy message: payer first, then signers, then writable before read-only, as the runtime expects. */
export function compileSolMessage(payer: string, ixs: SolIx[], blockhash: string): Bytes {
  const metas = new Map<string, { signer: boolean; writable: boolean }>();
  const add = (k: string, signer: boolean, writable: boolean) => {
    const m = metas.get(k);
    metas.set(k, { signer: (m?.signer ?? false) || signer, writable: (m?.writable ?? false) || writable });
  };
  add(payer, true, true);
  for (const ix of ixs) { for (const k of ix.keys) add(k.pubkey, k.signer, k.writable); add(ix.programId, false, false); }
  const all = [...metas.entries()];
  const rank = ([k, m]: [string, { signer: boolean; writable: boolean }]) => (k === payer ? 0 : m.signer ? (m.writable ? 1 : 2) : m.writable ? 3 : 4);
  all.sort((a, b) => rank(a) - rank(b));
  const keys = all.map(([k]) => k);
  const numSigners = all.filter(([, m]) => m.signer).length;
  const roSigned = all.filter(([, m]) => m.signer && !m.writable).length;
  const roUnsigned = all.filter(([, m]) => !m.signer && !m.writable).length;
  const idx = (k: string) => keys.indexOf(k);
  const parts: Uint8Array[] = [new Uint8Array([numSigners, roSigned, roUnsigned]), compactU16(keys.length)];
  for (const k of keys) parts.push(base58.decode(k));
  parts.push(base58.decode(blockhash));
  parts.push(compactU16(ixs.length));
  for (const ix of ixs) {
    parts.push(new Uint8Array([idx(ix.programId)]), compactU16(ix.keys.length), new Uint8Array(ix.keys.map((k) => idx(k.pubkey))), compactU16(ix.data.length), ix.data);
  }
  return concat(parts);
}

// ------------------------------------------------------------------ quote (reads the chain, signs nothing)

function isCctpContract(chain: WithdrawEvmChain, to: string, cfg: WalletConfig): boolean {
  const list = [CCTP_PINNED.chains[chain]?.tokenMessenger, CCTP_PINNED.forwarder, cfg.cctp?.chains?.[chain]?.tokenMessenger, cfg.cctp?.forwarder];
  return list.some((a) => typeof a === "string" && lowerEq(a, to));
}

const words: Record<WithdrawChain, string> = { hyperliquid: "Hyperliquid", arbitrum: "Arbitrum", base: "Base", ethereum: "Ethereum", solana: "Solana" };

function assetAllowed(chain: WithdrawChain, asset: WithdrawAsset): boolean {
  if (chain === "hyperliquid") return asset === "USDC";
  if (chain === "solana") return asset === "SOL" || asset === "USDC";
  return asset === "ETH" || asset === "USDC";
}

/**
 * Build what will be signed for `req`, from fresh chain reads, and what it costs. Throws a plain sentence when the
 * request cannot go through (bad address, not enough money, below the bridge minimum). Signs nothing, sends nothing.
 */
export async function quoteWithdrawal(req: WithdrawRequest, cfg: WalletConfig, f: Fetch = fetch): Promise<WithdrawQuote> {
  if (!assetAllowed(req.chain, req.asset)) refuse(`${words[req.chain]} withdrawals here are ${req.chain === "hyperliquid" ? "USDC" : req.chain === "solana" ? "SOL or USDC" : "ETH or USDC"} only.`);
  const to = String(req.to ?? "").trim();
  const dest = checkDestination(req.chain === "hyperliquid" ? "arbitrum" : req.chain, to);
  if (!dest.ok) refuse(dest.reason);
  if (req.chain !== "hyperliquid" && sameAddr(req.chain, to, req.from)) refuse("That is this wallet's own address.");
  const notes: string[] = [];

  if (req.purpose === "hl_deposit") {
    if (req.chain !== "arbitrum" || req.asset !== "USDC") refuse("Only USDC on Arbitrum moves to Hyperliquid this way.");
    if (!sameAddr("arbitrum", to, cfg.hyperliquid.bridge2)) refuse("A move to Hyperliquid goes to Hyperliquid's bridge only.");
  } else if (req.chain === "arbitrum" && sameAddr("arbitrum", to, cfg.hyperliquid.bridge2)) {
    refuse("That is Hyperliquid's bridge. Use Move to Hyperliquid on the Deposit screen for that.");
  } else if (req.chain !== "hyperliquid" && req.chain !== "solana" && isCctpContract(req.chain, to, cfg)) {
    refuse("That is Circle's CCTP contract. A plain transfer to it is lost. Use Move to Hyperliquid on the Deposit screen.");
  }

  if (req.chain === "hyperliquid") {
    const amount = toRaw(req.amount, HL_DECIMALS);
    const fee = toRaw(String(cfg.hyperliquid.withdrawFeeUsd), HL_DECIMALS);
    const have = await hlWithdrawable(cfg, req.from, f);
    if (amount <= fee) refuse(`The amount must be more than Hyperliquid's ${fromRaw(fee, HL_DECIMALS)} USDC withdrawal fee.`);
    if (amount > have) refuse(`Hyperliquid lets this account withdraw ${fromRaw(have, HL_DECIMALS)} USDC now.`);
    notes.push("Hyperliquid sends it as USDC on Arbitrum, usually within a few minutes.");
    notes.push("Spot USDC and USDC held as margin for open positions are not included in what you can withdraw.");
    const time = Date.now();
    return {
      plan: { kind: "hl_withdraw3", chain: "hyperliquid", from: req.from, to, amount: fromRaw(amount, HL_DECIMALS), time, signatureChainId: cfg.hyperliquid.signatureChainId, exchangeUrl: cfg.hyperliquid.exchangeUrl },
      network: "Hyperliquid to Arbitrum",
      amount: { value: fromRaw(amount, HL_DECIMALS), unit: "USDC" },
      fee: { value: fromRaw(fee, HL_DECIMALS), unit: "USDC", note: "Hyperliquid's withdrawal fee, taken from the amount" },
      extra: null,
      receive: { value: fromRaw(amount - fee, HL_DECIMALS), unit: "USDC" },
      balance: { value: fromRaw(have, HL_DECIMALS), unit: "USDC" },
      notes,
    };
  }

  if (req.chain === "solana") return quoteSolana(req, to, cfg, f, notes);
  return quoteEvm(req, to, cfg, f, notes);
}

async function quoteEvm(req: WithdrawRequest, to: string, cfg: WalletConfig, f: Fetch, notes: string[]): Promise<WithdrawQuote> {
  const chain = req.chain as WithdrawEvmChain;
  const c = cfg.evm[chain];
  if (!c) return refuse(`${words[chain]} is not set up for withdrawals.`);
  if (c.chainId !== EVM_NETWORKS[chain].chainId) refuse(`The settings for ${words[chain]} name the wrong chain, so nothing was sent.`);
  const isToken = req.asset === "USDC";
  const decimals = isToken ? await erc20Decimals(f, c.rpc, c.usdc) : NATIVE_DECIMALS.ETH;
  const amount = toRaw(req.amount, decimals);
  if (amount <= 0n) refuse("Enter an amount above zero.");
  const [ethBal, tokenBal, nonceHex, fees] = await Promise.all([
    rpc<string>(f, c.rpc, "eth_getBalance", [req.from, "latest"]).then(BigInt),
    isToken ? erc20Balance(f, c.rpc, c.usdc, req.from) : Promise.resolve(0n),
    rpc<string>(f, c.rpc, "eth_getTransactionCount", [req.from, "pending"]),
    evmFees(f, c.rpc),
  ]);
  const have = isToken ? tokenBal : ethBal;
  if (amount > have) refuse(`This wallet holds ${fromRaw(have, decimals)} ${req.asset} on ${words[chain]}.`);
  if (req.purpose === "hl_deposit") {
    const min = toRaw(String(cfg.hyperliquid.minDepositUsdc), decimals);
    if (amount < min) refuse(`Hyperliquid credits deposits of ${fromRaw(min, decimals)} USDC or more. A smaller one is lost.`);
  }
  const callTo = isToken ? c.usdc : to;
  const data = isToken ? erc20TransferData(to, amount) : "0x";
  // a native send is estimated with no value, so that sending the whole balance can still be estimated (same gas)
  const estimate = BigInt(await rpc<string>(f, c.rpc, "eth_estimateGas", [{ from: req.from, to: callTo, data, value: "0x0" }]));
  const gas = isToken ? (estimate * 12n) / 10n : estimate; // a token transfer can cost a little more than estimated
  const l1 = await l1DataFee(f, chain, c.rpc, { chainId: c.chainId, nonce: Number(BigInt(nonceHex)), to: callTo, data, value: isToken ? 0n : amount, gas, ...fees });
  const feeMax = gas * fees.maxFeePerGas + l1;
  if (isToken && feeMax > ethBal) refuse(`Not enough ETH on ${words[chain]} to pay the network fee (up to ${fromRaw(feeMax, 18)} ETH).`);
  if (!isToken && amount + feeMax > ethBal) refuse(`The amount plus the network fee (up to ${fromRaw(feeMax, 18)} ETH) is more than this wallet holds. Use Max.`);
  if (req.purpose === "hl_deposit") notes.push("Hyperliquid credits it to this same address, usually in under a minute.");
  else if (isToken) notes.push(`Make sure the address can receive USDC on ${words[chain]}. A transfer cannot be undone.`);
  else notes.push(`Make sure the address is on ${words[chain]}. A transfer cannot be undone.`);
  return {
    plan: {
      kind: isToken ? "evm_erc20" : "evm_native",
      chain,
      chainId: c.chainId,
      from: req.from,
      to,
      ...(isToken ? { token: c.usdc } : {}),
      amountRaw: amount.toString(),
      nonce: Number(BigInt(nonceHex)),
      gas: gas.toString(),
      maxFeePerGas: fees.maxFeePerGas.toString(),
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString(),
      rpc: c.rpc,
    },
    network: words[chain],
    amount: { value: fromRaw(amount, decimals), unit: req.asset },
    fee: { value: fromRaw(feeMax, 18), unit: "ETH", note: `${words[chain]} network fee, at most (usually less)` },
    extra: null,
    receive: { value: fromRaw(amount, decimals), unit: req.asset },
    balance: { value: fromRaw(have, decimals), unit: req.asset },
    notes,
  };
}

async function quoteSolana(req: WithdrawRequest, to: string, cfg: WalletConfig, f: Fetch, notes: string[]): Promise<WithdrawQuote> {
  const url = cfg.solana.rpc;
  const isToken = req.asset === "USDC";
  const [destInfo, lamports, bh] = await Promise.all([
    rpc<any>(f, url, "getAccountInfo", [to, { encoding: "base64", commitment: "confirmed" }]),
    rpc<any>(f, url, "getBalance", [req.from, { commitment: "confirmed" }]).then((r) => BigInt(r?.value ?? 0)),
    rpc<any>(f, url, "getLatestBlockhash", [{ commitment: "confirmed" }]),
  ]);
  const blockhash = String(bh?.value?.blockhash ?? "");
  if (!isSolanaAddress(blockhash)) throw new Error("Solana did not give a recent blockhash. Try again.");
  // a token account typed as the destination would get a token account of its own, and the money would be stuck
  if (destInfo?.value && destInfo.value.owner === TOKEN_PROGRAM) refuse("That is a token account, not a wallet. Enter the wallet address.");

  let plan: Extract<WithdrawPlan, { kind: "sol_transfer" | "sol_spl" }>;
  let decimals: number, amount: bigint, have: bigint, extra: WithdrawQuote["extra"] = null, extraLamports = 0n;
  if (isToken) {
    const mint = cfg.solana.usdcMint;
    const mintInfo = await rpc<any>(f, url, "getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]);
    if (mintInfo?.value?.owner !== TOKEN_PROGRAM) throw new Error("The USDC mint in the settings is not a token mint, so nothing was sent.");
    decimals = Number(mintInfo.value.data?.parsed?.info?.decimals);
    if (!Number.isInteger(decimals)) throw new Error("Solana did not report the USDC decimals.");
    amount = toRaw(req.amount, decimals);
    const src = associatedTokenAddress(req.from, mint), dst = associatedTokenAddress(to, mint);
    const [srcBal, dstInfo] = await Promise.all([
      rpc<any>(f, url, "getTokenAccountBalance", [src, { commitment: "confirmed" }]).then((r) => BigInt(r?.value?.amount ?? 0)).catch(() => 0n),
      rpc<any>(f, url, "getAccountInfo", [dst, { encoding: "base64", commitment: "confirmed" }]),
    ]);
    have = srcBal;
    const createAta = !dstInfo?.value;
    if (createAta) {
      extraLamports = BigInt(await rpc<number>(f, url, "getMinimumBalanceForRentExemption", [165]));
      extra = { value: fromRaw(extraLamports, 9), unit: "SOL", note: "Rent for the recipient's USDC account, which does not exist yet (paid once, by you)" };
    }
    plan = { kind: "sol_spl", chain: "solana", from: req.from, to, amountRaw: amount.toString(), mint, decimals, createAta, blockhash, rpc: url };
  } else {
    decimals = NATIVE_DECIMALS.SOL;
    amount = toRaw(req.amount, decimals);
    have = lamports;
    plan = { kind: "sol_transfer", chain: "solana", from: req.from, to, amountRaw: amount.toString(), blockhash, rpc: url };
  }
  if (amount <= 0n) refuse("Enter an amount above zero.");
  if (amount > have) refuse(`This wallet holds ${fromRaw(have, decimals)} ${req.asset} on Solana.`);
  const msg = compileSolMessage(req.from, solInstructions(plan), blockhash);
  const feeR = await rpc<any>(f, url, "getFeeForMessage", [toBase64(msg), { commitment: "confirmed" }]);
  if (feeR?.value === null || feeR?.value === undefined) throw new Error("Solana could not price this transaction. Try again.");
  const fee = BigInt(feeR.value);
  const solNeeded = fee + extraLamports + (isToken ? 0n : amount);
  if (solNeeded > lamports) refuse(isToken ? `Not enough SOL to pay the fee${extraLamports ? " and the recipient's account rent" : ""} (${fromRaw(fee + extraLamports, 9)} SOL).` : `The amount plus the fee (${fromRaw(fee, 9)} SOL) is more than this wallet holds. Use Max.`);
  if (!isToken) {
    const rentMin = BigInt(await rpc<number>(f, url, "getMinimumBalanceForRentExemption", [0]));
    const left = lamports - amount - fee;
    if (left > 0n && left < rentMin) refuse(`Solana needs a wallet to keep at least ${fromRaw(rentMin, 9)} SOL or nothing. Send a little less, or use Max.`);
    if (!destInfo?.value && amount < rentMin) refuse(`This address is new on Solana, so it needs at least ${fromRaw(rentMin, 9)} SOL to exist.`);
  }
  notes.push(isToken ? "It arrives as USDC on Solana. A transfer cannot be undone." : "It arrives as SOL on Solana. A transfer cannot be undone.");
  return {
    plan,
    network: "Solana",
    amount: { value: fromRaw(amount, decimals), unit: req.asset },
    fee: { value: fromRaw(fee, 9), unit: "SOL", note: "Solana network fee" },
    extra,
    receive: { value: fromRaw(amount, decimals), unit: req.asset },
    balance: { value: fromRaw(have, decimals), unit: req.asset },
    notes,
  };
}

/**
 * The most that can leave `from` for this asset, after fees where the fee comes out of the same asset (ETH, SOL),
 * read from the chain now. Hyperliquid: what it says is withdrawable. Returns a decimal string.
 */
export async function maxWithdrawal(p: { chain: WithdrawChain; asset: WithdrawAsset; from: string }, cfg: WalletConfig, f: Fetch = fetch): Promise<string> {
  if (p.chain === "hyperliquid") return fromRaw(await hlWithdrawable(cfg, p.from, f), HL_DECIMALS);
  if (p.chain === "solana") {
    const url = cfg.solana.rpc;
    if (p.asset === "USDC") {
      const r = await rpc<any>(f, url, "getTokenAccountBalance", [associatedTokenAddress(p.from, cfg.solana.usdcMint), { commitment: "confirmed" }]).catch(() => null);
      return r?.value?.uiAmountString ?? "0";
    }
    const [lamports, sigFee] = await Promise.all([
      rpc<any>(f, url, "getBalance", [p.from, { commitment: "confirmed" }]).then((r) => BigInt(r?.value ?? 0)),
      // the fee of a one-signature transfer, priced by the network
      (async () => {
        const bh = await rpc<any>(f, url, "getLatestBlockhash", [{ commitment: "confirmed" }]);
        const msg = compileSolMessage(p.from, solInstructions({ kind: "sol_transfer", chain: "solana", from: p.from, to: SYSTEM_PROGRAM_PLACEHOLDER, amountRaw: "1", blockhash: bh.value.blockhash, rpc: url }), bh.value.blockhash);
        const r = await rpc<any>(f, url, "getFeeForMessage", [toBase64(msg), { commitment: "confirmed" }]);
        if (r?.value == null) throw new Error("Solana could not price a transfer. Try again.");
        return BigInt(r.value);
      })(),
    ]);
    const max = lamports - sigFee;
    return fromRaw(max > 0n ? max : 0n, 9);
  }
  const c = cfg.evm[p.chain];
  if (p.asset === "USDC") return fromRaw(await erc20Balance(f, c.rpc, c.usdc, p.from), await erc20Decimals(f, c.rpc, c.usdc));
  const [bal, fees, gasHex] = await Promise.all([
    rpc<string>(f, c.rpc, "eth_getBalance", [p.from, "latest"]).then(BigInt),
    evmFees(f, c.rpc),
    rpc<string>(f, c.rpc, "eth_estimateGas", [{ from: p.from, to: PRICE_CHECK_EVM, value: "0x0" }]),
  ]);
  const l1 = await l1DataFee(f, p.chain, c.rpc, { chainId: c.chainId, nonce: 0, to: PRICE_CHECK_EVM, data: "0x", value: bal, gas: BigInt(gasHex), ...fees });
  const max = bal - BigInt(gasHex) * fees.maxFeePerGas - l1;
  return fromRaw(max > 0n ? max : 0n, 18);
}
// only used to price a transfer for Max; nothing is ever sent to these
const SYSTEM_PROGRAM_PLACEHOLDER = "Sysvar1111111111111111111111111111111111111";
const PRICE_CHECK_EVM = "0x000000000000000000000000000000000000dEaD";

// ------------------------------------------------------------------ signing (called by Vault.signWithdrawal only)

function checkEvmCommon(plan: EvmPlan): void {
  const net = EVM_NETWORKS[plan.chain as WithdrawEvmChain];
  if (!net || !WITHDRAW_EVM_CHAINS.includes(plan.chain) || plan.chainId !== net.chainId) refuse("This withdrawal is for a chain tome does not send on, so it was not signed.");
  if (!Number.isSafeInteger(plan.nonce) || plan.nonce < 0) refuse("The transaction number (nonce) is not valid, so it was not signed.");
  const gas = BigInt(plan.gas), maxFee = BigInt(plan.maxFeePerGas), tip = BigInt(plan.maxPriorityFeePerGas);
  if (gas <= 0n || gas > 3_000_000n) refuse("The gas limit of this withdrawal is out of range, so it was not signed.");
  if (tip > maxFee) refuse("The fees of this withdrawal are not valid, so it was not signed.");
  if (!/^https?:\/\//.test(plan.rpc)) refuse("The network address in the settings is not valid, so nothing was signed.");
}

/** Checks a plan before anything is signed: chain ids, kinds, addresses, amounts. Throws VaultError. */
export function checkWithdrawPlan(plan: WithdrawPlan, keyAddress: string): void {
  if (!plan || typeof plan !== "object") refuse("This withdrawal could not be read, so it was not signed.");
  const dest = checkDestination(plan.chain === "hyperliquid" ? "arbitrum" : plan.chain, plan.to);
  if (!dest.ok) refuse(dest.reason);
  if (!sameAddr(plan.chain, plan.from, keyAddress)) refuse("This withdrawal is from another wallet than this key, so it was not signed.");
  if (plan.kind === "hl_withdraw3") {
    if (plan.chain !== "hyperliquid") refuse("This withdrawal could not be read, so it was not signed.");
    if (!/^\d+(\.\d{1,6})?$/.test(plan.amount) || Number(plan.amount) <= 0) refuse("The amount of this withdrawal is not valid, so it was not signed.");
    if (!Number.isSafeInteger(plan.time) || plan.time <= 0) refuse("The time of this withdrawal is not valid, so it was not signed.");
    if (!/^0x[0-9a-fA-F]{1,8}$/.test(plan.signatureChainId)) refuse("The signature chain of this withdrawal is not valid, so it was not signed.");
    if (!/^https:\/\//.test(plan.exchangeUrl)) refuse("Hyperliquid's address in the settings is not https, so nothing was signed.");
    return;
  }
  if (!/^\d{1,78}$/.test(String((plan as { amountRaw?: string }).amountRaw)) || BigInt((plan as { amountRaw: string }).amountRaw) <= 0n) refuse("The amount of this withdrawal is not valid, so it was not signed.");
  if (plan.kind === "evm_approve" || plan.kind === "evm_cctp_burn") {
    checkEvmCommon(plan);
    const pin = CCTP_PINNED.chains[plan.chain];
    if (!pin || !lowerEq(plan.to, pin.tokenMessenger)) refuse("This move is not to Circle's TokenMessengerV2, so it was not signed.");
    if (!(typeof plan.token === "string" && /^0x[0-9a-fA-F]{40}$/.test(plan.token))) refuse("The token of this move is not valid, so it was not signed.");
    if (plan.kind === "evm_cctp_burn") {
      // the money is credited to the signing key's own address on Hyperliquid, never to anyone else
      if (!lowerEq(plan.recipient, keyAddress) || !lowerEq(plan.recipient, plan.from)) refuse("A move to Hyperliquid credits this wallet's own address only, so it was not signed.");
      if (!lowerEq(plan.forwarder, CCTP_PINNED.forwarder)) refuse("This move is not to Circle's forwarder on HyperEVM, so it was not signed.");
      if (plan.destinationDomain !== CCTP_PINNED.hypercoreDomain) refuse("This move is not to HyperEVM, so it was not signed.");
      if (plan.destinationDex !== HYPERCORE_DEX.perps && plan.destinationDex !== HYPERCORE_DEX.spot) refuse("The Hyperliquid balance to credit is not valid, so it was not signed.");
      if (plan.minFinalityThreshold !== 1000 && plan.minFinalityThreshold !== 2000) refuse("The finality of this move is not valid, so it was not signed.");
      if (!/^\d{1,78}$/.test(String(plan.maxFee)) || BigInt(plan.maxFee) >= BigInt(plan.amountRaw)) refuse("The fee of this move is not below the amount, so it was not signed.");
    }
    return;
  }
  if (plan.kind === "evm_native" || plan.kind === "evm_erc20") {
    checkEvmCommon(plan);
    if (sameAddr(plan.chain, plan.to, plan.from)) refuse("That is this wallet's own address.");
    if (plan.kind === "evm_erc20" && !(typeof plan.token === "string" && /^0x[0-9a-fA-F]{40}$/.test(plan.token))) refuse("The token of this withdrawal is not valid, so it was not signed.");
    return;
  }
  if (plan.kind === "sol_transfer" || plan.kind === "sol_spl") {
    if (plan.chain !== "solana" || !isSolanaAddress(plan.blockhash)) refuse("This withdrawal could not be read, so it was not signed.");
    if (plan.to === plan.from) refuse("That is this wallet's own address.");
    if (plan.kind === "sol_spl" && (!plan.mint || !isSolanaAddress(plan.mint) || !Number.isInteger(plan.decimals) || plan.decimals! < 0 || plan.decimals! > 18)) refuse("The token of this withdrawal is not valid, so it was not signed.");
    if (!/^https?:\/\//.test(plan.rpc)) refuse("The network address in the settings is not valid, so nothing was signed.");
    return;
  }
  refuse("This withdrawal is of a kind tome does not sign.");
}

/**
 * Sign a checked plan with the raw secret (32 bytes for EVM, 64 for Solana). Pure: no network. Called only by
 * Vault.signWithdrawal, after the vault password was entered again.
 */
export function signWithdrawPlan(plan: WithdrawPlan, secret: Uint8Array, keyAddress: string): SignedWithdrawal {
  checkWithdrawPlan(plan, keyAddress);
  if (plan.kind === "hl_withdraw3") {
    const p = { to: plan.to, amount: plan.amount, time: plan.time, signatureChainId: plan.signatureChainId };
    const signature: HlSignature = signDigestBytes(hlWithdrawDigest(p), secret);
    // Hyperliquid's payload: the action, a nonce equal to its time, the signature. No vaultAddress for a plain account.
    const body = JSON.stringify({ action: hlWithdrawAction(p), nonce: plan.time, signature });
    return { kind: "hl", url: plan.exchangeUrl, body, from: plan.from };
  }
  if (plan.kind === "evm_native" || plan.kind === "evm_erc20" || plan.kind === "evm_approve" || plan.kind === "evm_cctp_burn") {
    const tx = evmTxOf(plan);
    // last look at the bytes about to be signed: a CCTP burn must decode to the forwarder and this key's own address
    if (plan.kind === "evm_cctp_burn") {
      const d = describeCctpBurn(tx.data as Hex);
      if (!lowerEq(d.recipient, keyAddress) || !lowerEq(d.mintRecipient, CCTP_PINNED.forwarder) || !lowerEq(d.destinationCaller, CCTP_PINNED.forwarder) || d.destinationDomain !== CCTP_PINNED.hypercoreDomain || d.amountRaw !== BigInt(plan.amountRaw)) {
        refuse("The move did not encode to this wallet's own Hyperliquid address, so it was not signed.");
      }
    }
    const raw = serializeSignedEvmTx(tx, signDigestBytes(evmTxDigest(tx), secret));
    return { kind: "evm", rpc: plan.rpc, raw, hash: keccak256(raw as Hex), chain: plan.chain };
  }
  const sp = plan as Extract<WithdrawPlan, { kind: "sol_transfer" | "sol_spl" }>;
  const msg = compileSolMessage(sp.from, solInstructions(sp), sp.blockhash);
  const sig = ed25519.sign(msg, secret.subarray(0, 32));
  const tx = concat([compactU16(1), sig, msg]);
  return { kind: "sol", rpc: sp.rpc, txBase64: toBase64(tx), signature: base58.encode(sig) };
}

/** Is this signed EVM payload exactly a native send or an ERC20 transfer to `to`? Used by tests and as a last look. */
export function describeEvmWithdrawalData(data: Hex): { to: string; amount: bigint } | null {
  if (data === "0x") return null;
  const d = decodeFunctionData({ abi: ERC20, data });
  if (d.functionName !== "transfer") throw new Error("not a transfer");
  const [to, amount] = d.args as readonly [string, bigint];
  return { to, amount };
}

// ------------------------------------------------------------------ send (device to venue, never to tome)

export async function broadcastWithdrawal(signed: SignedWithdrawal, cfg: WalletConfig, f: Fetch = fetch): Promise<WithdrawResult> {
  if (signed.kind === "hl") {
    let res: Response;
    try { res = await f(signed.url, { method: "POST", headers: { "content-type": "application/json" }, body: signed.body }); } catch {
      throw new Error("Could not reach Hyperliquid. Nothing was sent; try again.");
    }
    const j: any = await res.json().catch(() => null);
    if (!res.ok || !j || j.status !== "ok") {
      const why = typeof j?.response === "string" ? j.response : `answered ${res.status}`;
      throw new Error(`Hyperliquid refused the withdrawal: ${String(why).slice(0, 200)}`);
    }
    return { id: signed.from, url: `${cfg.hyperliquid.explorer.replace(/\/$/, "")}/address/${signed.from}`, status: "Hyperliquid accepted the withdrawal." };
  }
  if (signed.kind === "evm") {
    const hash = await rpc<string>(f, signed.rpc, "eth_sendRawTransaction", [signed.raw]);
    return { id: hash, url: `${cfg.evm[signed.chain].explorer.replace(/\/$/, "")}/tx/${hash}`, status: `Sent to ${words[signed.chain]}.` };
  }
  const sig = await rpc<string>(f, signed.rpc, "sendTransaction", [signed.txBase64, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5 }]);
  return { id: sig, url: `${cfg.solana.explorer.replace(/\/$/, "")}/tx/${sig}`, status: "Sent to Solana." };
}

/** Bytes of a signed Solana transaction (for tests). */
export const solTxBytes = (s: Extract<SignedWithdrawal, { kind: "sol" }>) => fromBase64(s.txBase64);
