// Uniswap v3 provider ("uniswap-v3") for the EVM networks (Arbitrum, Base, Ethereum; the testnets for older positions). Lane 2c.
//
// A quote asks QuoterV2.quoteExactInputSingle on every configured fee tier with eth_call (the quoter is not a
// view function, it reverts inside and returns the result, so it must be called, never sent). Then:
//   1. a tier that fails, quotes nothing, or whose pool holds none of the output token is dropped;
//   2. the deepest pool (most of the output token) is the reference rate, and a tier whose rate is more than
//      `outlierBps` away from it, in either direction, is dropped. Base Sepolia has dust pools at fee 100, 500
//      and 10000 whose prices are far from the real pool's (fee 3000); this is what drops them;
//   3. of what is left, the highest output net of the estimated gas cost wins.
// Addresses, tiers and thresholds come from the caller (config rows in the executor), never from this file.
// No dependency: the few calls are encoded by hand (static ABI types only) and sent through `call`.
import type { Route, RouteOrder, RouteProvider } from "./index.ts";

/** One network's Uniswap v3 deployment (config rows evm.<network>.*). */
export interface UniswapNet {
  network: string;
  chainId: number;
  quoter: string;
  factory: string;
  weth: string;
  feeTiers: number[];
}

export interface UniswapOpts {
  /** eth_call to `to` with `data`, returning the hex result; throws on a revert */
  call: (to: string, data: string) => Promise<string>;
  /** drop a tier whose rate is further than this from the deepest pool's, in basis points */
  outlierBps: number;
  /** gas price used to cost each tier's gas estimate, wei; 0 or absent ranks by raw output */
  gasPriceWei?: bigint;
}

/** What one fee tier quoted. `depth` is the pool's balance of the output token. */
export interface TierQuote {
  fee: number;
  pool?: string;
  amountOut?: bigint;
  gasEstimate?: bigint;
  depth?: bigint;
  error?: string;
}

export interface TierChoice {
  best: (TierQuote & { netOut: bigint; gasCostOut: bigint }) | null;
  kept: (TierQuote & { netOut: bigint; gasCostOut: bigint })[];
  dropped: { fee: number; why: string }[];
}

export const SELECTORS = {
  quoteExactInputSingle: "0xc6a5026a",
  getPool: "0x1698ee82",
  balanceOf: "0x70a08231",
} as const;

const ZERO = "0x0000000000000000000000000000000000000000";
const word = (v: bigint) => v.toString(16).padStart(64, "0");
const addr = (a: string) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`${a} is not an address`);
  return a.slice(2).toLowerCase().padStart(64, "0");
};
const words = (hex: string): bigint[] => {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out: bigint[] = [];
  for (let i = 0; i + 64 <= h.length; i += 64) out.push(BigInt(`0x${h.slice(i, i + 64)}`));
  return out;
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** QuoterV2.quoteExactInputSingle((tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96 = 0)). */
export function encodeQuote(tokenIn: string, tokenOut: string, amountIn: bigint, fee: number): string {
  return `${SELECTORS.quoteExactInputSingle}${addr(tokenIn)}${addr(tokenOut)}${word(amountIn)}${word(BigInt(fee))}${word(0n)}`;
}
/** (amountOut, sqrtPriceX96After, initializedTicksCrossed, gasEstimate) */
export function decodeQuote(hex: string): { amountOut: bigint; sqrtPriceX96After: bigint; ticksCrossed: number; gasEstimate: bigint } {
  const w = words(hex);
  if (w.length < 4) throw new Error("the quoter returned too little");
  return { amountOut: w[0]!, sqrtPriceX96After: w[1]!, ticksCrossed: Number(w[2]!), gasEstimate: w[3]! };
}
export const encodeGetPool = (a: string, b: string, fee: number) => `${SELECTORS.getPool}${addr(a)}${addr(b)}${word(BigInt(fee))}`;
export const encodeBalanceOf = (who: string) => `${SELECTORS.balanceOf}${addr(who)}`;
const decodeAddress = (hex: string) => `0x${(words(hex)[0] ?? 0n).toString(16).padStart(40, "0")}`;

/** The gas a tier costs, in output token base units (0 when it cannot be priced: neither side is WETH). */
export function gasCostInOut(gasUnits: bigint, gasPriceWei: bigint, q: { tokenIn: string; tokenOut: string; weth: string; amountIn: bigint; amountOut: bigint }): bigint {
  const wei = gasUnits * gasPriceWei;
  if (wei === 0n) return 0n;
  if (same(q.tokenOut, q.weth)) return wei;
  if (same(q.tokenIn, q.weth) && q.amountIn > 0n) return (wei * q.amountOut) / q.amountIn;
  return 0n;
}

/**
 * Pick a tier from what each one quoted (pure, tested on recorded quoter results). Drops failures, empty
 * pools and rates more than `outlierBps` from the deepest pool's; the best of the rest by output net of gas.
 */
export function selectTier(quotes: TierQuote[], o: { tokenIn: string; tokenOut: string; weth: string; amountIn: bigint; outlierBps: number; gasPriceWei?: bigint }): TierChoice {
  const dropped: { fee: number; why: string }[] = [];
  const live: TierQuote[] = [];
  for (const t of quotes) {
    if (t.error) dropped.push({ fee: t.fee, why: t.error });
    else if (!t.amountOut || t.amountOut <= 0n) dropped.push({ fee: t.fee, why: "quotes nothing" });
    else if (t.depth !== undefined && t.depth <= 0n) dropped.push({ fee: t.fee, why: "the pool holds none of the output token" });
    else live.push(t);
  }
  if (live.length === 0) return { best: null, kept: [], dropped };
  // the reference rate: the deepest pool (most of the output token), else the largest output
  const ref = live.reduce((a, b) => ((b.depth ?? 0n) > (a.depth ?? 0n) || ((b.depth ?? 0n) === (a.depth ?? 0n) && b.amountOut! > a.amountOut!) ? b : a));
  const kept: (TierQuote & { netOut: bigint; gasCostOut: bigint })[] = [];
  for (const t of live) {
    // rates share amountIn, so the ratio of outputs is the ratio of rates
    const offBps = Math.abs(Number(((t.amountOut! - ref.amountOut!) * 1_000_000n) / ref.amountOut!)) / 100;
    if (offBps > o.outlierBps) { dropped.push({ fee: t.fee, why: `rate ${(offBps / 100).toFixed(2)}% away from the deepest pool (fee ${ref.fee})` }); continue; }
    const gasCostOut = gasCostInOut(t.gasEstimate ?? 0n, o.gasPriceWei ?? 0n, { ...o, amountOut: t.amountOut! });
    kept.push({ ...t, gasCostOut, netOut: t.amountOut! - gasCostOut });
  }
  const best = kept.reduce<(typeof kept)[number] | null>((a, b) => (!a || b.netOut > a.netOut ? b : a), null);
  return { best, kept, dropped };
}

/** Ask every tier at once: quote, pool address and the pool's balance of the output token. */
export async function quoteTiers(net: UniswapNet, call: UniswapOpts["call"], tokenIn: string, tokenOut: string, amountIn: bigint): Promise<TierQuote[]> {
  return Promise.all(net.feeTiers.map(async (fee): Promise<TierQuote> => {
    try {
      const pool = decodeAddress(await call(net.factory, encodeGetPool(tokenIn, tokenOut, fee)));
      if (same(pool, ZERO)) return { fee, error: "no pool" };
      const [qr, bal] = await Promise.all([call(net.quoter, encodeQuote(tokenIn, tokenOut, amountIn, fee)), call(tokenOut, encodeBalanceOf(pool))]);
      const d = decodeQuote(qr);
      return { fee, pool, amountOut: d.amountOut, gasEstimate: d.gasEstimate, depth: words(bal)[0] ?? 0n };
    } catch (e) {
      return { fee, error: `quote failed (${String((e as Error).message ?? e).slice(0, 80)})` };
    }
  }));
}

export const minOutOf = (amountOut: bigint, slippageBps: number) => (amountOut * BigInt(10_000 - Math.round(slippageBps))) / 10_000n;

/** The uniswap-v3 provider for one network. Route.raw = { fee, pool, gasEstimate, dropped }. */
export function uniswapV3(net: UniswapNet, opts: UniswapOpts): RouteProvider {
  return {
    name: "uniswap-v3",
    supports: (o: RouteOrder) => o.chain === "evm" && o.network === net.network,
    async quote(o: RouteOrder): Promise<Route[]> {
      const amountIn = BigInt(o.amountIn);
      if (amountIn <= 0n) throw new Error("nothing to swap");
      const tiers = await quoteTiers(net, opts.call, o.inputToken, o.outputToken, amountIn);
      const pick = selectTier(tiers, { tokenIn: o.inputToken, tokenOut: o.outputToken, weth: net.weth, amountIn, outlierBps: opts.outlierBps, gasPriceWei: opts.gasPriceWei });
      if (!pick.best) return [];
      const b = pick.best;
      // price impact: this size's rate against a thousandth of it on the same pool (the pool fee is in both)
      let priceImpact = 0;
      try {
        const small = amountIn / 1000n > 0n ? amountIn / 1000n : 1n;
        const ref = decodeQuote(await opts.call(net.quoter, encodeQuote(o.inputToken, o.outputToken, small, b.fee)));
        if (ref.amountOut > 0n) priceImpact = Math.max(0, 1 - (Number(b.amountOut!) / Number(amountIn)) / (Number(ref.amountOut) / Number(small)));
      } catch { /* impact unknown: left at 0 */ }
      return [{
        provider: "uniswap-v3", inputToken: o.inputToken, outputToken: o.outputToken, amountIn: amountIn.toString(),
        amountOut: b.amountOut!.toString(), minOut: minOutOf(b.amountOut!, o.slippageBps).toString(), netOut: b.netOut.toString(), priceImpact,
        hops: [`Uniswap v3 ${b.fee / 10_000}% pool`],
        raw: { fee: b.fee, pool: b.pool, gasEstimate: (b.gasEstimate ?? 0n).toString(), gasCostOut: b.gasCostOut.toString(), dropped: pick.dropped },
      }];
    },
  };
}
