// EVM spot through Uniswap v3: venue "evm", plugin "uniswap". Lane 2c built it on the testnets; since the owner's
// Live = mainnet decision (2026-12-25) live trades go to Arbitrum One, Base and Ethereum (docs/MAINNET.md). Sepolia
// and Base Sepolia stay in code for older positions.
//
// Spot only. A buy spends native ETH (msg.value; SwapRouter02 wraps it) for the token; buying WETH itself spends
// USDC. A sell is the held token back to ETH (unwrapWETH9 in the same multicall), or WETH back to USDC. An ERC-20
// going in needs an approve of the router first, which is a pre transaction in the same sign payload.
//
// The three live steps keep the rules of venues.ts: prepare builds the exact unsigned EIP-1559 transactions
// (chain id, consecutive nonces, gas from estimateGas plus a margin, fees from the node) and nothing else; verify
// decodes every signed copy and checks it carries exactly those fields and recovers to the registered key, with
// no key here; submit relays the PREPARED fields with the device's signature (rebuilt here, never the client's
// bytes), waits for each receipt and records the fill from the ERC-20 Transfer logs.
//
// Chains, in code: a chain id outside ALLOWED_CHAINS is refused whatever config says, and the RPC must answer with
// the expected chain id. Every address, tier and threshold is a config row (migrations 0027, 0029, 0036). Mainnet
// opens also need the admin kill switch evm.mainnet_enabled (mainnet.ts); tome adds no caps of its own.
// USD values: ETH is priced at the Hyperliquid ETH mark and everything else through the pool against ETH, so a
// token gets its own chain's pool price. Stops and targets are watched here (tome raises an urgent close
// request a device must sign), not on chain.
import { checkMainnetGate, isMainnet } from "../mainnet.ts";
import { secp256k1 } from "@noble/curves/secp256k1";
import { createPublicClient, encodeFunctionData, http, keccak256, parseAbi, parseTransaction, serializeTransaction, type Hex, type PublicClient, type TransactionSerializableEIP1559 } from "viem";
import { one, q, config } from "@tome/db";
import { market } from "@tome/signals";
import { uniswapV3, type Route } from "@tome/route";
import type { Action, Limits } from "@tome/core";
import type { ExecResult } from "../execute.ts";
import { guardOpenOrKill } from "../guard.ts";
import { NEEDS_DEVICE, accountWithKey, keyState, liveAccount, markKeyUsed, signRefusal } from "../live-account.ts";
import { SubmitError } from "../sign.ts";
import { exitPrices, pnlUsd, usdOf } from "../sizing.ts";
import { chargeOpen, closePracticePosition, inTx, practiceFeeUsd } from "../practice-cash.ts";
import type { PluginPrepared, PluginSubmit, ResolveInput, Resolved, VenuePlugin } from "../venues.ts";

export const EVM_EXITS_NOTICE = "Stops and targets on EVM networks only fire while a device holding this key is open.";

/** The only chains tome sends EVM transactions on. Any other chain is refused here, in code. */
// Mainnets (owner 2026-12-25, Live = mainnet): Arbitrum One, Base and Ethereum, open while evm.mainnet_enabled is on,
// checked at request and at prepare. The two testnets stay for older positions.
export const ALLOWED_CHAINS: Readonly<Record<string, number>> = { arbitrum: 42161, base: 8453, ethereum: 1, sepolia: 11155111, "base-sepolia": 84532 };
const ALLOWED_IDS = new Set(Object.values(ALLOWED_CHAINS));
const RPC_ENV: Record<string, string> = {
  arbitrum: "TOME_EVM_RPC_ARBITRUM", base: "TOME_EVM_RPC_BASE", ethereum: "TOME_EVM_RPC_ETHEREUM",
  sepolia: "TOME_EVM_RPC_SEPOLIA", "base-sepolia": "TOME_EVM_RPC_BASE_SEPOLIA",
};

export interface EvmNet {
  network: string; name: string; chainId: number; rpc: string;
  factory: Hex; quoter: Hex; router: Hex; weth: Hex; usdc: Hex; feeTiers: number[];
}

const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);
const ROUTER = parseAbi([
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])",
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);
const TRANSFER_TOPIC = keccak256(new TextEncoder().encode("Transfer(address,address,uint256)"));

const lower = (a: string) => a.toLowerCase() as Hex;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const short = (s: string) => (s.length > 12 ? `${s.slice(0, 6)}..${s.slice(-4)}` : s);
const num = (n: number, sig = 7) => String(+n.toPrecision(sig));
const hex = (n: bigint) => `0x${n.toString(16)}`;
const isAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const units = (raw: bigint, dec: number) => Number(raw) / 10 ** dec;
const rawOf = (amount: number, dec: number) => BigInt(Math.floor(amount * 10 ** dec));

// ------------------------------------------------------------------------------------ config and clients

/** One network's config, or a refusal: only the allowlisted chains, only while config lists them. */
export async function evmNet(network: string | null | undefined): Promise<EvmNet> {
  const n = String(network ?? (await config<string>("evm.default_network")));
  const expected = ALLOWED_CHAINS[n];
  if (!expected) throw new Error("tome trades EVM tokens on Arbitrum, Base and Ethereum only");
  const on = await config<string[]>("evm.networks");
  if (!Array.isArray(on) || !on.includes(n)) throw new Error(`${n} trading is switched off`);
  const k = <T>(s: string) => config<T>(`evm.${n}.${s}`);
  const [name, chainId, rpc, factory, quoter, router, weth, usdc, feeTiers] = await Promise.all([
    k<string>("name"), k<number>("chain_id"), k<string>("rpc"), k<string>("factory"), k<string>("quoter"), k<string>("router"), k<string>("weth"), k<string>("usdc"), k<number[]>("fee_tiers"),
  ]);
  if (Number(chainId) !== expected) throw new Error(`config evm.${n}.chain_id is not ${expected}; refusing`);
  for (const a of [factory, quoter, router, weth, usdc]) if (!isAddress(a)) throw new Error(`config evm.${n} has an address that is not valid`);
  return { network: n, name, chainId: expected, rpc: process.env[RPC_ENV[n]!] || rpc, factory: factory as Hex, quoter: quoter as Hex, router: router as Hex, weth: weth as Hex, usdc: usdc as Hex, feeTiers: feeTiers.map(Number) };
}

const clients = new Map<string, { client: PublicClient; checked: Promise<void> }>();
/** A client for the network's RPC, checked once to answer with the network's own chain id. */
export async function evmClient(net: EvmNet): Promise<PublicClient> {
  const key = `${net.network}|${net.rpc}`;
  let c = clients.get(key);
  if (!c) {
    const client = createPublicClient({ transport: http(net.rpc, { timeout: 20_000 }) }) as PublicClient;
    const checked = client.getChainId().then((id) => {
      if (id !== net.chainId || !ALLOWED_IDS.has(id)) throw new Error(`the ${net.name} RPC answered chain ${id}, not ${net.chainId}; refusing`);
    });
    checked.catch(() => clients.delete(key));
    c = { client, checked };
    clients.set(key, c);
  }
  await c.checked;
  return c.client;
}

let ethUsdSource: () => Promise<number> = async () => {
  const c = await market.perp("ETH");
  return c.mid ?? c.mark;
};
/** Where the ETH price comes from (the Hyperliquid ETH mark). Tests replace it. */
export function setEvmEthUsd(fn: (() => Promise<number>) | null): void {
  ethUsdSource = fn ?? (async () => { const c = await market.perp("ETH"); return c.mid ?? c.mark; });
}
async function ethUsd(): Promise<number> {
  const v = await ethUsdSource();
  if (!(v > 0)) throw new Error("no ETH price");
  return v;
}

/** What an address holds on one EVM network: ETH and USDC, read from the chain (read only, nothing is sent). */
export async function evmBalances(network: string, owner: string): Promise<{ network: string; name: string; eth: number; usdc: number }> {
  const net = await evmNet(network);
  const c = await evmClient(net);
  const [wei, usdcRaw] = await Promise.all([
    c.getBalance({ address: owner as Hex }),
    c.readContract({ address: net.usdc, abi: ERC20, functionName: "balanceOf", args: [owner as Hex] }),
  ]);
  return { network: net.network, name: net.name, eth: units(wei, 18), usdc: units(usdcRaw, 6) };
}

const tokenInfo = new Map<string, { decimals: number; symbol: string }>();
async function token(net: EvmNet, address: string): Promise<{ decimals: number; symbol: string }> {
  const key = `${net.network}:${address.toLowerCase()}`;
  const hit = tokenInfo.get(key);
  if (hit) return hit;
  const c = await evmClient(net);
  let decimals: number, symbol: string;
  try {
    decimals = Number(await c.readContract({ address: address as Hex, abi: ERC20, functionName: "decimals" }));
  } catch {
    throw new Error(`${short(address)} is not an ERC-20 token on ${net.name}`);
  }
  symbol = await c.readContract({ address: address as Hex, abi: ERC20, functionName: "symbol" }).then(String).catch(() => short(address));
  const info = { decimals, symbol: same(address, net.weth) ? "WETH" : symbol };
  tokenInfo.set(key, info);
  return info;
}

// --------------------------------------------------------------------------------------------- quotes

/** The best Uniswap v3 route for an exact input (packages/route uniswap-v3), or a refusal. */
async function bestRoute(net: EvmNet, tokenIn: string, tokenOut: string, amountIn: bigint, slippageBps: number): Promise<Route & { raw: { fee: number; pool: string; gasEstimate: string; dropped: unknown[] } }> {
  if (amountIn <= 0n) throw new Error("the amount is too small to trade");
  const c = await evmClient(net);
  const [outlierBps, gasPriceWei] = await Promise.all([config<number>("evm.outlier_bps"), c.getGasPrice()]);
  const provider = uniswapV3(
    { network: net.network, chainId: net.chainId, quoter: net.quoter, factory: net.factory, weth: net.weth, feeTiers: net.feeTiers },
    { call: async (to, data) => (await c.call({ to: to as Hex, data: data as Hex })).data ?? "0x", outlierBps: Number(outlierBps), gasPriceWei },
  );
  const [r] = await provider.quote({ chain: "evm", network: net.network, inputToken: tokenIn, outputToken: tokenOut, amountIn: amountIn.toString(), slippageBps });
  if (!r) throw new Error(`no Uniswap v3 pool on ${net.name} quotes ${short(tokenIn)} for ${short(tokenOut)}`);
  return r as any;
}

/** What the other side of a trade in `market` is: native ETH (through WETH), or USDC when the market is WETH. */
function otherSide(net: EvmNet, mkt: string): { native: boolean; address: Hex; symbol: string; decimals: number } {
  return same(mkt, net.weth) ? { native: false, address: net.usdc, symbol: "USDC", decimals: 6 } : { native: true, address: net.weth, symbol: "ETH", decimals: 18 };
}

/** USD per raw unit of the other side: ETH at the mark; USDC through the WETH/USDC pool. */
async function usdPerRaw(net: EvmNet, side: ReturnType<typeof otherSide>, eth: number): Promise<number> {
  if (side.native) return eth / 1e18;
  const probe = 10n ** 15n; // 0.001 WETH
  const r = await bestRoute(net, net.weth, net.usdc, probe, 0);
  return (eth * 0.001) / Number(r.amountOut);
}

export interface EvmBuyQuote {
  network: string; market: string; symbol: string; decimals: number; pay: string; payNative: boolean; payAddress: string;
  usd: number; amountIn: string; amountOut: string; minOut: string; tokens: number; px: number; fee: number; pool: string;
  priceImpact: number; gasEstimate: string; ethUsd: number; usdPerPayRaw: number; dropped: unknown[];
}

/** A buy of `usd` worth of `mkt` right now. */
export async function evmBuyQuote(network: string, mkt: string, usd: number, slippageBps = 0): Promise<EvmBuyQuote> {
  if (!isAddress(mkt)) throw new Error(`${mkt} is not a token address`);
  const net = await evmNet(network);
  const side = otherSide(net, mkt);
  const eth = await ethUsd();
  const [info, per] = await Promise.all([token(net, mkt), usdPerRaw(net, side, eth)]);
  const amountIn = BigInt(Math.floor(usd / per));
  const r = await bestRoute(net, side.address, mkt, amountIn, slippageBps);
  const tokens = units(BigInt(r.amountOut), info.decimals);
  if (!(tokens > 0)) throw new Error("the pool quotes nothing for this size");
  return {
    network: net.network, market: lower(mkt), symbol: info.symbol, decimals: info.decimals, pay: side.symbol, payNative: side.native, payAddress: side.address,
    usd, amountIn: amountIn.toString(), amountOut: r.amountOut, minOut: r.minOut, tokens, px: usd / tokens, fee: r.raw.fee, pool: r.raw.pool,
    priceImpact: r.priceImpact, gasEstimate: r.raw.gasEstimate, ethUsd: eth, usdPerPayRaw: per, dropped: r.raw.dropped,
  };
}

/** A sale of `raw` units of `mkt` right now: what comes back and its USD per token. */
export async function evmSellQuote(network: string, mkt: string, raw: bigint, slippageBps = 0) {
  const net = await evmNet(network);
  const side = otherSide(net, mkt);
  const eth = await ethUsd();
  const [info, per] = await Promise.all([token(net, mkt), usdPerRaw(net, side, eth)]);
  const r = await bestRoute(net, mkt, side.address, raw, slippageBps);
  const tokens = units(raw, info.decimals);
  const usdOut = Number(r.amountOut) * per;
  return { net, side, info, route: r, eth, per, usdOut, px: tokens > 0 ? usdOut / tokens : 0 };
}

/** For chat tools and routes: a quote of a buy (by USD) or a sale (by token amount), plain numbers only. */
export async function evmQuote(x: { network?: string; token: string; side: "buy" | "sell"; usd?: number; amount?: number }) {
  const net = await evmNet(x.network);
  if (x.side === "buy") {
    const usd = Number(x.usd);
    if (!(usd > 0)) throw new Error("say how many dollars to spend");
    const qd = await evmBuyQuote(net.network, x.token, usd);
    return { network: net.network, networkName: net.name, side: "buy" as const, token: qd.market, symbol: qd.symbol, pay: qd.pay, usd, tokens: qd.tokens, px: qd.px, feeTier: qd.fee, priceImpact: qd.priceImpact, route: `${qd.pay} -> ${qd.symbol}, Uniswap v3 ${qd.fee / 10_000}% pool`, source: `Uniswap v3 QuoterV2 on ${net.name}; ETH at the Hyperliquid mark` };
  }
  const info = await token(net, x.token);
  const amount = Number(x.amount);
  if (!(amount > 0)) throw new Error("say how many tokens to sell");
  const s = await evmSellQuote(net.network, x.token, rawOf(amount, info.decimals));
  return { network: net.network, networkName: net.name, side: "sell" as const, token: lower(x.token), symbol: info.symbol, receive: s.side.symbol, amount, usd: s.usdOut, px: s.px, feeTier: s.route.raw.fee, priceImpact: s.route.priceImpact, route: `${info.symbol} -> ${s.side.symbol}, Uniswap v3 ${s.route.raw.fee / 10_000}% pool`, source: `Uniswap v3 QuoterV2 on ${net.name}; ETH at the Hyperliquid mark` };
}

/** For chat tools and routes: the tokens tome knows on each EVM network (from config). */
export async function evmTokens(network?: string) {
  let nets = network ? [network] : await config<string[]>("evm.networks");
  // with no network named, only the mainnets are offered (Live = mainnet, owner 2026-12-25; the testnets stay in
  // config for older positions), and only while the kill switch is on (they would be refused anyway)
  if (!network) {
    const on = (await config<boolean>("evm.mainnet_enabled").catch(() => false)) === true;
    const keep: string[] = [];
    for (const n of nets) if (on && (await isMainnet("evm", n))) keep.push(n);
    nets = keep;
  }
  const out: { network: string; networkName: string; chainId: number; tokens: { address: string; symbol: string; decimals: number; note: string }[] }[] = [];
  for (const n of nets) {
    const net = await evmNet(n);
    out.push({
      network: net.network, networkName: net.name, chainId: net.chainId,
      tokens: [
        { address: lower(net.usdc), symbol: "USDC", decimals: 6, note: "bought and sold for ETH" },
        { address: lower(net.weth), symbol: "WETH", decimals: 18, note: "bought and sold for USDC" },
      ],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------- accounts

export async function evmPracticeAccount(userId: string, network: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'evm',$2,'practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`,
    [userId, network],
  );
  return row!.id;
}

async function evmLiveAccount(userId: string, net: EvmNet): Promise<any> {
  const acct = await liveAccount(userId, "evm", net.network);
  if (!acct || keyState(acct) !== "on") throw new Error(`Add an EVM key for ${net.name} to your device vault and switch it on before trading live.`);
  return acct;
}

/** The signer of an account, read fresh: a key switched off or removed since the request must not be asked. */
async function signerOf(accountId: string, net: EvmNet): Promise<any> {
  const acct = await accountWithKey(accountId);
  const no = signRefusal(acct);
  if (no) throw new Error(no);
  if (acct.venue !== "evm" || acct.network !== net.network) throw new Error("this account is not on this network");
  if (!isAddress(acct.key_address)) throw new Error("the key on this account is not an EVM address");
  return acct;
}

/** How a sign summary names the chain: real money is said out loud. */
const netTag = async (net: EvmNet) => ((await isMainnet("evm", net.network)) ? `${net.name} MAINNET, real money` : `${net.name} (test network)`);

const slipBps = async (mode: string) => Number(await config<number>(mode === "practice" ? "evm.practice_slippage_bps" : "evm.max_slippage_bps"));

// ----------------------------------------------------------------------------------- transactions

export interface EvmTx {
  type: "eip1559"; chainId: number; nonce: number; to: Hex; data: Hex; value: string; gas: string; maxFeePerGas: string; maxPriorityFeePerGas: string;
  /** what this one is, for the screen; not signed */
  kind: "approve" | "swap";
}
export type EvmSign = { venue: "evm"; network: string; keyAddress: string; chainId: number; txs: EvmTx[]; expiresAt: string };

const fields = (t: EvmTx): TransactionSerializableEIP1559 => ({
  type: "eip1559", chainId: t.chainId, nonce: t.nonce, to: t.to, data: t.data, value: BigInt(t.value), gas: BigInt(t.gas),
  maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas),
});

/**
 * The unsigned transactions for `calls`, in order: consecutive nonces from the pending count, gas from
 * estimateGas plus evm.gas_margin_bps (a swap behind an approve in the same request cannot be estimated before
 * the approve lands, so it takes evm.swap_gas_fallback), fees from the node. Refuses when the wallet cannot pay.
 */
async function buildTxs(net: EvmNet, from: Hex, calls: { kind: "approve" | "swap"; to: Hex; data: Hex; value: bigint }[]): Promise<{ txs: EvmTx[]; maxGasWei: bigint }> {
  const c = await evmClient(net);
  const [nonce, fees, margin, fallback, balance] = await Promise.all([
    c.getTransactionCount({ address: from, blockTag: "pending" }), c.estimateFeesPerGas(), config<number>("evm.gas_margin_bps"), config<number>("evm.swap_gas_fallback"), c.getBalance({ address: from }),
  ]);
  const txs: EvmTx[] = [];
  let maxGasWei = 0n, value = 0n;
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]!;
    const afterApprove = i > 0 && calls[i - 1]!.kind === "approve";
    let gas: bigint;
    if (afterApprove) gas = BigInt(Number(fallback));
    else {
      try {
        gas = await c.estimateGas({ account: from, to: call.to, data: call.data, value: call.value });
      } catch (e) {
        throw new Error(`${net.name} refused to estimate this ${call.kind}: ${String((e as any)?.shortMessage ?? (e as Error).message).slice(0, 160)}`);
      }
      gas = (gas * BigInt(10_000 + Number(margin))) / 10_000n;
    }
    txs.push({ type: "eip1559", chainId: net.chainId, nonce: nonce + i, to: call.to, data: call.data, value: hex(call.value), gas: hex(gas), maxFeePerGas: hex(fees.maxFeePerGas!), maxPriorityFeePerGas: hex(fees.maxPriorityFeePerGas!), kind: call.kind });
    maxGasWei += gas * fees.maxFeePerGas!;
    value += call.value;
  }
  if (balance < value + maxGasWei) {
    throw new Error(`this key holds ${num(units(balance, 18), 6)} ETH on ${net.name}; the trade needs ${num(units(value, 18), 6)} ETH plus up to ${num(units(maxGasWei, 18), 6)} ETH for the network fee`);
  }
  return { txs, maxGasWei };
}

const approveCall = (tokenAddr: Hex, router: Hex, amount: bigint) => ({ kind: "approve" as const, to: tokenAddr, data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [router, amount] }), value: 0n });

async function deadline(): Promise<bigint> {
  return BigInt(Math.floor(Date.now() / 1000) + Number(await config<number>("evm.deadline_secs")));
}

/** An approve first when the router may not yet spend `amount` of `tokenAddr` from `owner`. */
async function approveIfNeeded(net: EvmNet, tokenAddr: Hex, owner: Hex, amount: bigint) {
  const c = await evmClient(net);
  const [bal, allowed] = await Promise.all([
    c.readContract({ address: tokenAddr, abi: ERC20, functionName: "balanceOf", args: [owner] }),
    c.readContract({ address: tokenAddr, abi: ERC20, functionName: "allowance", args: [owner, net.router] }),
  ]);
  return { balance: bal, approve: allowed < amount ? approveCall(tokenAddr, net.router, amount) : null };
}

/** The signed raw transactions to relay: the PREPARED fields with the device's signatures. Throws SubmitError. */
function signedFromBody(s: EvmSign, body: PluginSubmit): Hex[] {
  const got = body?.signedTxs;
  if (!Array.isArray(got) || got.length !== s.txs.length) throw new SubmitError(`Send the ${s.txs.length} signed ${s.txs.length === 1 ? "transaction" : "transactions"} as signedTxs, in order.`);
  if (!ALLOWED_IDS.has(s.chainId)) throw new SubmitError("Refused: this chain is not one tome sends on.");
  return s.txs.map((t, i) => {
    const raw = got[i];
    if (typeof raw !== "string" || !/^0x02[0-9a-fA-F]+$/.test(raw) || raw.length > 40_000) throw new SubmitError(`Refused: transaction ${i + 1} is not a signed EIP-1559 transaction.`);
    let p: ReturnType<typeof parseTransaction>;
    try { p = parseTransaction(raw as Hex); } catch { throw new SubmitError(`Refused: transaction ${i + 1} could not be read.`); }
    const want = fields(t);
    const differs =
      p.type !== "eip1559" || p.chainId !== want.chainId || p.nonce !== want.nonce || !p.to || !same(p.to, want.to!) ||
      (p.data ?? "0x").toLowerCase() !== want.data!.toLowerCase() || (p.value ?? 0n) !== want.value || p.gas !== want.gas ||
      p.maxFeePerGas !== want.maxFeePerGas || p.maxPriorityFeePerGas !== want.maxPriorityFeePerGas ||
      ((p as any).accessList && (p as any).accessList.length > 0);
    if (differs) throw new SubmitError(`Refused: transaction ${i + 1} is not the one tome prepared.`);
    if (p.r === undefined || p.s === undefined || (p.yParity !== 0 && p.yParity !== 1)) throw new SubmitError(`Refused: transaction ${i + 1} is not signed.`);
    // who signed: recover from the hash of the prepared fields, no key needed
    let who: string;
    try {
      const digest = keccak256(serializeTransaction(want)).slice(2);
      const sig = new secp256k1.Signature(BigInt(p.r), BigInt(p.s)).addRecoveryBit(p.yParity!);
      const pub = sig.recoverPublicKey(digest).toRawBytes(false);
      who = `0x${keccak256(pub.subarray(1)).slice(-40)}`;
    } catch { throw new SubmitError(`Refused: the signature on transaction ${i + 1} could not be checked.`); }
    if (!same(who, s.keyAddress)) throw new SubmitError(`Refused: transaction ${i + 1} was not signed by ${short(s.keyAddress)}, the key registered for this account.`);
    return serializeTransaction(want, { r: p.r, s: p.s, yParity: p.yParity! });
  });
}

/** Sum of an ERC-20's Transfer logs in a receipt, filtered by sender and/or receiver. */
function transferred(logs: readonly { address: string; topics: readonly string[]; data: string }[], tokenAddr: string, o: { from?: string; to?: string }): bigint {
  let sum = 0n;
  for (const l of logs) {
    if (!same(l.address, tokenAddr) || l.topics[0] !== TRANSFER_TOPIC || l.topics.length < 3) continue;
    const from = `0x${l.topics[1]!.slice(-40)}`, to = `0x${l.topics[2]!.slice(-40)}`;
    if (o.from && !same(from, o.from)) continue;
    if (o.to && !same(to, o.to)) continue;
    sum += BigInt(l.data);
  }
  return sum;
}

/** Send each signed transaction in order and wait for its receipt. Stops at the first that fails. */
async function relay(net: EvmNet, raws: Hex[], kinds: string[]): Promise<{ ok: true; hashes: Hex[]; last: any } | { ok: false; hashes: Hex[]; why: string }> {
  const c = await evmClient(net);
  const timeout = Number(await config<number>("evm.receipt_timeout_secs")) * 1000;
  const hashes: Hex[] = [];
  let last: any = null;
  for (let i = 0; i < raws.length; i++) {
    let h: Hex;
    try { h = await c.sendRawTransaction({ serializedTransaction: raws[i]! }); } catch (e) {
      return { ok: false, hashes, why: `the ${kinds[i]} was refused by ${net.name}: ${String((e as any)?.shortMessage ?? (e as Error).message).slice(0, 200)}` };
    }
    hashes.push(h);
    try { last = await c.waitForTransactionReceipt({ hash: h, timeout, pollingInterval: 1000 }); } catch {
      return { ok: false, hashes, why: `no receipt for the ${kinds[i]} (${h}) within ${timeout / 1000} s; check the wallet before trying again` };
    }
    if (last.status !== "success") return { ok: false, hashes, why: `the ${kinds[i]} reverted on ${net.name} (${h})` };
  }
  return { ok: true, hashes, last };
}

// --------------------------------------------------------------------------------------- the plugin

function resolvedQuote(net: EvmNet, qd: EvmBuyQuote, gasUsd: number | null) {
  const poolFeeUsd = qd.usd * (qd.fee / 1_000_000);
  return {
    px: qd.px, at: new Date().toISOString(), source: `Uniswap v3 QuoterV2 on ${net.name}; ETH at the Hyperliquid mark`,
    est_fee_usd: poolFeeUsd + (gasUsd ?? 0), fee_note: gasUsd === null ? "Uniswap pool fee; the network fee is added when signing" : "Uniswap pool fee plus the estimated network fee",
    est_slippage_bps: qd.priceImpact * 10_000, route: `${qd.pay} -> ${qd.symbol}, Uniswap v3 ${qd.fee / 10_000}% pool on ${net.name}`,
  };
}

export const uniswap: VenuePlugin = {
  name: "uniswap",
  venue: "evm",
  match: (t) => t.venue === "evm",

  async resolveOpen(x: ResolveInput): Promise<Resolved> {
    const a = x.action;
    if (a.kind !== "buy" && a.kind !== "open") throw new Error("an EVM trade request is a buy");
    if (a.side === "short") throw new Error("EVM networks are spot only: tome can buy and sell tokens there, not short them");
    if (!isAddress(a.market)) throw new Error(`${a.market} is not a token address`);
    const net = await evmNet(a.network);
    const usd = usdOf(a, x.limits);
    if (x.mode === "live" && (await isMainnet("evm", net.network))) await checkMainnetGate("evm");
    await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: 1, feeUsd: x.mode === "practice" ? await practiceFeeUsd("evm", usd) : 0 });
    const slip = await slipBps(x.mode);
    const qd = await evmBuyQuote(net.network, a.market, usd, slip);
    let accountId: string, label: string, keyAddress: string | null = null;
    if (x.mode === "practice") {
      accountId = await evmPracticeAccount(x.userId, net.network);
      label = "Practice account";
    } else {
      const acct = await evmLiveAccount(x.userId, net);
      accountId = acct.id;
      keyAddress = lower(String(acct.key_address));
      label = `${acct.key_label} (${net.name} ${short(String(acct.address))})`;
    }
    let gasUsd: number | null = null;
    try { gasUsd = (Number(qd.gasEstimate) * Number(await (await evmClient(net)).getGasPrice()) * qd.ethUsd) / 1e18; } catch { gasUsd = null; }
    const ex = exitPrices(qd.px, "long", 1, a.stopPct, a.targetPct);
    return {
      order: {
        venue: "evm", network: net.network, mode: x.mode, market: qd.market, symbol: qd.symbol, decimals: qd.decimals, pay: qd.pay, side: "long", size_usd: usd, leverage: 1, notional_usd: usd,
        size: qd.tokens, account_id: accountId, account_label: label, key_address: keyAddress, max_slippage_bps: slip, fee_tier: qd.fee, action: { ...a, network: net.network }, limits: x.limits,
      },
      quote: resolvedQuote(net, qd, gasUsd),
      exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target, on_venue: false },
    };
  },

  async closeMeta(p0: any) {
    const net = await evmNet(p0.network);
    return { venueName: net.name, network: net.network, maxSlippageBps: await slipBps(p0.mode), quoteSource: `Uniswap v3 QuoterV2 on ${net.name}` };
  },

  async livePrice(order) {
    return (await evmBuyQuote(order.network, order.market, Number(order.size_usd))).px;
  },

  async mark(p) {
    const net = await evmNet(p.network);
    const info = await token(net, p.market);
    const raw = rawOf(Number(p.size), info.decimals);
    if (raw <= 0n) return 0;
    return (await evmSellQuote(net.network, p.market, raw)).px;
  },

  async executePractice(x: { userId: string; strategyId?: string; action: Action; limits: Limits }): Promise<ExecResult> {
    const a = x.action;
    if (a.side === "short") return { ok: false, status: "rejected", detail: "EVM networks are spot only: tome can buy and sell tokens there, not short them" };
    if (!isAddress(a.market)) return { ok: false, status: "rejected", detail: `${a.market} is not a token address` };
    const net = await evmNet(a.network);
    const usd = usdOf(a, x.limits);
    // the pool fee tier is inside the QuoterV2 quote; fees.practice_evm_bps adds nothing unless an admin sets it
    const fee = await practiceFeeUsd("evm", usd);
    await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: "practice", limits: x.limits, usd, leverage: 1, feeUsd: fee });
    const slip = await slipBps("practice");
    const qd = await evmBuyQuote(net.network, a.market, usd, slip);
    const tokens = qd.tokens * (1 - slip / 10_000);
    const px = usd / tokens;
    const { stop, target } = exitPrices(px, "long", 1, a.stopPct, a.targetPct);
    const accountId = await evmPracticeAccount(x.userId, net.network);
    const { order, pos } = await inTx(async (c) => {
      const order = (await c.query<{ id: string }>(
        `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
         values ($1,$2,'practice','evm',$3,'long',$4,1,$5,'practice',$6,$7) returning id`,
        [x.strategyId ?? null, accountId, qd.market, usd, JSON.stringify({ action: a, network: net.network, pay: qd.pay, amountIn: qd.amountIn, quoteOut: qd.amountOut, feeTier: qd.fee, ethUsd: qd.ethUsd, priceSource: `Uniswap v3 QuoterV2 on ${net.name}`, feeUsd: fee }), px, tokens],
      )).rows[0]!;
      const pos = (await c.query<{ id: string }>(
        `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, stop_px, target_px, margin_usd, cost_usd)
         values ($1,$2,'practice','evm',$3,$4,'long',$5,$6,$7,$8,$9,$9) returning id`,
        [x.strategyId ?? null, accountId, net.network, qd.market, px, tokens, stop, target, usd],
      )).rows[0]!;
      await chargeOpen(c, { userId: x.userId, costUsd: usd, feeUsd: fee, positionId: pos.id, orderId: order.id });
      return { order, pos };
    });
    return { ok: true, status: "practice", detail: `practice buy ${num(tokens)} ${qd.symbol} for $${usd} on ${net.name} at $${px.toPrecision(6)} each`, orderId: order.id, positionId: pos.id };
  },

  async closePosition(p: any, reason: string): Promise<string> {
    const net = await evmNet(p.network);
    const info = await token(net, p.market);
    if (p.mode !== "practice") return `close ${info.symbol} not possible: ${NEEDS_DEVICE}`;
    const size = Number(p.size), entry = Number(p.entry_px);
    const slip = await slipBps("practice");
    const s = await evmSellQuote(net.network, p.market, rawOf(size, info.decimals));
    const px = s.px * (1 - slip / 10_000);
    const pnl = pnlUsd("long", entry, px, size);
    await closePracticePosition(p, px, pnl, { feeUsd: await practiceFeeUsd("evm", px * size) });
    return `closed ${info.symbol} on ${net.name} (${reason}) at $${px.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
  },

  async prepareOpen(row: any, _fresh: number, expiresAt: string): Promise<PluginPrepared> {
    const o = row.order as Record<string, any>, a = o.action;
    const net = await evmNet(o.network);
    // a mainnet open meets its switch again here, so a switch turned off since the request wins
    if (await isMainnet("evm", net.network)) await checkMainnetGate("evm");
    const acct = await signerOf(o.account_id, net);
    const key = lower(String(acct.key_address));
    if (o.key_address && !same(o.key_address, key)) throw new Error("the key on this account changed since the request was made");
    const slip = Number(o.max_slippage_bps);
    const qd = await evmBuyQuote(net.network, o.market, Number(o.size_usd), slip);
    const amountIn = BigInt(qd.amountIn), minOut = BigInt(qd.minOut);
    const swap = encodeFunctionData({ abi: ROUTER, functionName: "exactInputSingle", args: [{ tokenIn: qd.payAddress as Hex, tokenOut: qd.market as Hex, fee: qd.fee, recipient: key, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] });
    const data = encodeFunctionData({ abi: ROUTER, functionName: "multicall", args: [await deadline(), [swap]] });
    const calls: Parameters<typeof buildTxs>[2] = [];
    if (!qd.payNative) {
      const { balance, approve } = await approveIfNeeded(net, qd.payAddress as Hex, key, amountIn);
      if (balance < amountIn) throw new Error(`this key holds ${num(units(balance, 6))} ${qd.pay} on ${net.name}; the trade needs ${num(units(amountIn, 6))}`);
      if (approve) calls.push(approve);
    }
    calls.push({ kind: "swap", to: net.router, data, value: qd.payNative ? amountIn : 0n });
    const built = await buildTxs(net, key, calls);
    const ex = exitPrices(qd.px, "long", 1, a.stopPct, a.targetPct);
    const payAmt = `${num(units(amountIn, qd.payNative ? 18 : 6), 6)} ${qd.pay}`;
    const sign: EvmSign = { venue: "evm", network: net.network, keyAddress: key, chainId: net.chainId, txs: built.txs, expiresAt };
    const summary = [
      `${await netTag(net)}: buy about ${num(qd.tokens)} ${qd.symbol} with ${payAmt} ($${num(Number(o.size_usd))}) through the Uniswap v3 ${qd.fee / 10_000}% pool.`,
      `Worst price: at least ${num(units(minOut, qd.decimals))} ${qd.symbol}, or the swap does not happen (${slip / 100}% slippage allowed).`,
      ...(calls.length > 1 ? [`First, an approval lets the Uniswap router spend exactly ${payAmt} from this wallet: ${calls.length} transactions to sign.`] : []),
      ex.stop === null ? "Stop: none." : `Stop: sell if the price falls to about $${num(ex.stop, 6)} per token.`,
      ex.target === null ? "Target: none." : `Target: sell if the price rises to about $${num(ex.target, 6)} per token.`,
      EVM_EXITS_NOTICE,
      `Network fee: at most ${num(units(built.maxGasWei, 18), 4)} ETH.`,
      `Signed and paid by ${short(key)}. ${qd.pay} goes in and ${qd.symbol} comes out to the same wallet; nothing is sent anywhere else.`,
    ];
    return {
      sign, summary,
      ctx: { kind: "evm_open", accountId: acct.id, network: net.network, market: qd.market, symbol: qd.symbol, decimals: qd.decimals, usd: Number(o.size_usd), pay: qd.pay, payNative: qd.payNative, payAddress: qd.payAddress, amountIn: qd.amountIn, quoteOut: qd.amountOut, minOut: qd.minOut, fee: qd.fee, slippage: slip, ethUsd: qd.ethUsd, usdPerPayRaw: qd.usdPerPayRaw },
    };
  },

  async prepareClose(row: any, open: any[], expiresAt: string): Promise<PluginPrepared | { done: string[] }> {
    const p0 = open[0], reason = String(row.order.reason ?? "closed early");
    const net = await evmNet(p0.network);
    const acct = await signerOf(p0.account_id, net);
    const key = lower(String(acct.key_address));
    const info = await token(net, p0.market);
    const c = await evmClient(net);
    const held = await c.readContract({ address: p0.market as Hex, abi: ERC20, functionName: "balanceOf", args: [key] });
    const want = open.reduce((s: bigint, p: any) => s + rawOf(Number(p.size), info.decimals), 0n);
    const raw = held < want ? held : want;
    if (raw === 0n) {
      await q("update positions set closed_at = now() where id = any($1::uuid[]) and closed_at is null", [open.map((p) => p.id)]);
      return { done: [`closed ${info.symbol} on ${net.name} (${reason}): the tokens are no longer in the wallet, so no sale was made`] };
    }
    const slip = Number(row.order.max_slippage_bps ?? (await slipBps("live")));
    const s = await evmSellQuote(net.network, p0.market, raw, slip);
    const minOut = BigInt(s.route.minOut);
    const inner: Hex[] = s.side.native
      ? [
        encodeFunctionData({ abi: ROUTER, functionName: "exactInputSingle", args: [{ tokenIn: p0.market as Hex, tokenOut: net.weth, fee: s.route.raw.fee, recipient: net.router, amountIn: raw, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] }),
        encodeFunctionData({ abi: ROUTER, functionName: "unwrapWETH9", args: [minOut, key] }),
      ]
      : [encodeFunctionData({ abi: ROUTER, functionName: "exactInputSingle", args: [{ tokenIn: p0.market as Hex, tokenOut: s.side.address, fee: s.route.raw.fee, recipient: key, amountIn: raw, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] })];
    const data = encodeFunctionData({ abi: ROUTER, functionName: "multicall", args: [await deadline(), inner] });
    const { approve } = await approveIfNeeded(net, p0.market as Hex, key, raw);
    const calls: Parameters<typeof buildTxs>[2] = [...(approve ? [approve] : []), { kind: "swap" as const, to: net.router, data, value: 0n }];
    const built = await buildTxs(net, key, calls);
    const amt = `${num(units(raw, info.decimals))} ${info.symbol}`;
    const sign: EvmSign = { venue: "evm", network: net.network, keyAddress: key, chainId: net.chainId, txs: built.txs, expiresAt };
    const summary = [
      `${await netTag(net)}: sell ${amt} for about ${num(units(BigInt(s.route.amountOut), s.side.decimals), 6)} ${s.side.symbol} through the Uniswap v3 ${s.route.raw.fee / 10_000}% pool.`,
      `Worst price: at least ${num(units(minOut, s.side.decimals), 6)} ${s.side.symbol}, or the swap does not happen (${slip / 100}% slippage allowed).`,
      ...(approve ? [`First, an approval lets the Uniswap router spend exactly ${amt} from this wallet: 2 transactions to sign.`] : []),
      ...(raw < want ? ["The wallet holds fewer tokens than the position; this sells what is there."] : []),
      `Network fee: at most ${num(units(built.maxGasWei, 18), 4)} ETH.`,
      `Signed and paid by ${short(key)}. ${info.symbol} goes in and ${s.side.symbol} comes out to the same wallet; nothing is sent anywhere else.`,
    ];
    return {
      sign, summary,
      ctx: { kind: "evm_close", accountId: acct.id, network: net.network, market: lower(p0.market), symbol: info.symbol, decimals: info.decimals, raw: raw.toString(), want: want.toString(), receive: s.side.symbol, receiveNative: s.side.native, receiveAddress: s.side.address, quoteOut: s.route.amountOut, minOut: minOut.toString(), fee: s.route.raw.fee, slippage: slip, ethUsd: s.eth, usdPerOutRaw: s.per, positionIds: open.map((p) => p.id) },
    };
  },

  verify(p: PluginPrepared, body: PluginSubmit): void {
    signedFromBody(p.sign as unknown as EvmSign, body);
  },

  async submitOpen(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<ExecResult> {
    const s = p.sign as unknown as EvmSign, x = p.ctx, a = row.order.action;
    const net = await evmNet(s.network);
    const acct = await signerOf(x.accountId, net);
    if (!same(acct.key_address, s.keyAddress)) throw new Error("the key on this account changed since the swap was prepared");
    const raws = signedFromBody(s, body);
    const request = { action: a, network: net.network, wallet: s.keyAddress, pay: x.pay, amountIn: x.amountIn, quoteOut: x.quoteOut, minOut: x.minOut, feeTier: x.fee, slippageBps: x.slippage, ethUsd: x.ethUsd, ethUsdSource: `Hyperliquid ETH mark (${market.network})` };
    await markKeyUsed(acct);
    onSend();
    const sent = await relay(net, raws, s.txs.map((t) => t.kind));
    if (!sent.ok) {
      const order = await one<{ id: string }>(
        `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status)
         values ($1,$2,'live','evm',$3,'long',$4,1,$5,$6,'rejected') returning id`,
        [row.strategy_id ?? null, acct.id, x.market, x.usd, JSON.stringify(request), JSON.stringify({ error: sent.why, hashes: sent.hashes })],
      );
      return { ok: false, status: "rejected", detail: sent.why, orderId: order!.id };
    }
    // what came in: the token's Transfer logs to this wallet; what went out: the ETH sent, or the USDC Transfer logs from it
    const got = transferred(sent.last.logs, x.market, { to: s.keyAddress });
    const spent = x.payNative ? BigInt(x.amountIn) : transferred(sent.last.logs, x.payAddress, { from: s.keyAddress });
    const tokens = units(got, x.decimals);
    if (!(tokens > 0)) return { ok: false, status: "rejected", detail: `the swap went through (${sent.hashes.at(-1)}) but no ${x.symbol} arrived in the wallet` };
    const usd = Number(spent) * Number(x.usdPerPayRaw);
    const px = usd / tokens;
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
       values ($1,$2,'live','evm',$3,'long',$4,1,$5,$6,'filled',$7,$8) returning id`,
      [row.strategy_id ?? null, acct.id, x.market, usd, JSON.stringify(request), JSON.stringify({ hashes: sent.hashes, spentRaw: spent.toString(), gotRaw: got.toString(), decimals: x.decimals, gasUsed: String(sent.last.gasUsed) }), px, tokens],
    );
    const { stop, target } = exitPrices(px, "long", 1, a.stopPct, a.targetPct);
    const pos = await one<{ id: string }>(
      `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, stop_px, target_px, margin_usd)
       values ($1,$2,'live','evm',$3,$4,'long',$5,$6,$7,$8,$9) returning id`,
      [row.strategy_id ?? null, acct.id, net.network, x.market, px, tokens, stop, target, usd],
    );
    return { ok: true, status: "filled", detail: `bought ${num(tokens)} ${x.symbol} for ${num(units(spent, x.payNative ? 18 : 6), 6)} ${x.pay} at $${px.toPrecision(6)} each on ${net.name} (${sent.hashes.at(-1)})`, orderId: order!.id, positionId: pos!.id };
  },

  async submitClose(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<{ ok: boolean; notes: string[] }> {
    const s = p.sign as unknown as EvmSign, x = p.ctx, reason = String(row.order.reason ?? "closed early");
    const net = await evmNet(s.network);
    const acct = await signerOf(x.accountId, net);
    if (!same(acct.key_address, s.keyAddress)) throw new Error("the key on this account changed since the sale was prepared");
    const raws = signedFromBody(s, body);
    await markKeyUsed(acct);
    onSend();
    const sent = await relay(net, raws, s.txs.map((t) => t.kind));
    if (!sent.ok) return { ok: false, notes: [`close ${x.symbol} rejected: ${sent.why}`] };
    // what came back: WETH paid to the router and unwrapped to the wallet, or the token paid to the wallet
    const received = x.receiveNative ? transferred(sent.last.logs, net.weth, { to: net.router }) : transferred(sent.last.logs, x.receiveAddress, { to: s.keyAddress });
    const soldRaw = transferred(sent.last.logs, x.market, { from: s.keyAddress });
    const raw = soldRaw > 0n ? soldRaw : BigInt(x.raw), want = BigInt(x.want);
    const tokens = units(raw, x.decimals);
    const usd = Number(received) * Number(x.usdPerOutRaw);
    const px = tokens > 0 ? usd / tokens : 0;
    const open = await q<any>("select p.* from positions p join accounts a on a.id = p.account_id where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null order by p.opened_at", [x.positionIds, row.user_id]);
    await q(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
       values ($1,$2,'live','evm',$3,'sell',$4,1,$5,$6,'filled',$7,$8)`,
      [row.strategy_id ?? null, acct.id, x.market, usd, JSON.stringify({ close: x.positionIds, reason, network: net.network, wallet: s.keyAddress, rawIn: x.raw, quoteOut: x.quoteOut, minOut: x.minOut, feeTier: x.fee, slippageBps: x.slippage, ethUsd: x.ethUsd, ethUsdSource: `Hyperliquid ETH mark (${market.network})` }),
        JSON.stringify({ hashes: sent.hashes, receivedRaw: received.toString(), receive: x.receive, soldRaw: raw.toString(), gasUsed: String(sent.last.gasUsed) }), px, tokens],
    );
    const share = want > 0n ? Number(raw) / Number(want) : 1;
    const notes: string[] = [];
    for (const pos of open) {
      const size = Number(pos.size) * (raw < want ? share : 1);
      const pnl = pnlUsd("long", Number(pos.entry_px), px, size);
      await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3, size = $4 where id = $1", [pos.id, px, pnl, size]);
      notes.push(`closed ${x.symbol} on ${net.name} (${reason}) at $${px.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)} (${sent.hashes.at(-1)})`);
    }
    return { ok: true, notes };
  },
};
