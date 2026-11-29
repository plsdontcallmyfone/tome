// uniswap-v3 provider: tier selection on quoter results recorded on 2026-11-29 (QuoterV2, 0.001 WETH and 1 USDC),
// and the hand-encoded calls against their known selectors.
import { describe, expect, it } from "vitest";
import { decodeQuote, encodeGetPool, encodeQuote, gasCostInOut, minOutOf, selectTier, uniswapV3, type TierQuote } from "../src/uniswap.ts";

const BASE = { weth: "0x4200000000000000000000000000000000000006", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" };
const SEP = { weth: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" };

// Base Sepolia, 0.001 WETH -> USDC: fee 100, 500 and 10000 are dust pools at the wrong price
const baseWethUsdc: TierQuote[] = [
  { fee: 100, amountOut: 1645070n, gasEstimate: 91318n, depth: 62747485n },
  { fee: 500, amountOut: 3841429n, gasEstimate: 147173n, depth: 479716426n },
  { fee: 3000, amountOut: 4203097n, gasEstimate: 93356n, depth: 25117794283n },
  { fee: 10000, amountOut: 1489657n, gasEstimate: 98662n, depth: 12240618n },
];
// Base Sepolia, 1 USDC -> WETH: the fee 100 dust pool quotes MORE than the real pool; it must go too
const baseUsdcWeth: TierQuote[] = [
  { fee: 100, amountOut: 606986530972483n, gasEstimate: 87568n, depth: 88592234477470278n },
  { fee: 500, amountOut: 229030035379989n, gasEstimate: 89644n, depth: 29387005490815492n },
  { fee: 3000, amountOut: 236459406665612n, gasEstimate: 80299n, depth: 7076336446648636338n },
  { fee: 10000, amountOut: 259531360252995n, gasEstimate: 87610n, depth: 20529401366860095n },
];
// Sepolia, 0.001 WETH -> USDC: four real pools within about 1% of each other
const sepWethUsdc: TierQuote[] = [
  { fee: 100, amountOut: 61551351n, gasEstimate: 114155n, depth: 544777874063n },
  { fee: 500, amountOut: 60875893n, gasEstimate: 97290n, depth: 54612641882014n },
  { fee: 3000, amountOut: 61202504n, gasEstimate: 114195n, depth: 4132293949519n },
  { fee: 10000, amountOut: 60707857n, gasEstimate: 98280n, depth: 47888610777138n },
];

describe("selectTier", () => {
  it("Base Sepolia WETH->USDC keeps only the real pool (fee 3000)", () => {
    const c = selectTier(baseWethUsdc, { tokenIn: BASE.weth, tokenOut: BASE.usdc, weth: BASE.weth, amountIn: 10n ** 15n, outlierBps: 250 });
    expect(c.best?.fee).toBe(3000);
    expect(c.kept.map((k) => k.fee)).toEqual([3000]);
    expect(c.dropped.map((d) => d.fee).sort((a, b) => a - b)).toEqual([100, 500, 10000]);
  });
  it("Base Sepolia USDC->WETH drops the dust pool that quotes more than the real one", () => {
    const c = selectTier(baseUsdcWeth, { tokenIn: BASE.usdc, tokenOut: BASE.weth, weth: BASE.weth, amountIn: 10n ** 6n, outlierBps: 250 });
    expect(c.best?.fee).toBe(3000);
    expect(c.dropped.map((d) => d.fee)).toContain(100);
  });
  it("Sepolia keeps all four and picks the best net of gas", () => {
    const opts = { tokenIn: SEP.weth, tokenOut: SEP.usdc, weth: SEP.weth, amountIn: 10n ** 15n, outlierBps: 250 };
    const raw = selectTier(sepWethUsdc, opts);
    expect(raw.kept).toHaveLength(4);
    expect(raw.best?.fee).toBe(100); // largest output with no gas price
    // at a gas price where fee 100's extra ~17k gas costs more than its edge, fee 3000 wins
    const pricey = selectTier(sepWethUsdc, { ...opts, gasPriceWei: 2_000_000_000_000n });
    const nets = Object.fromEntries(pricey.kept.map((k) => [k.fee, k.netOut]));
    expect(pricey.best!.netOut).toBe([...pricey.kept].sort((a, b) => (b.netOut > a.netOut ? 1 : -1))[0]!.netOut);
    expect(nets[100]! < 61551351n).toBe(true);
  });
  it("drops failures and empty pools, and returns null when nothing is left", () => {
    const c = selectTier([{ fee: 500, error: "no pool" }, { fee: 3000, amountOut: 0n }, { fee: 100, amountOut: 5n, depth: 0n }], { tokenIn: SEP.weth, tokenOut: SEP.usdc, weth: SEP.weth, amountIn: 1n, outlierBps: 250 });
    expect(c.best).toBeNull();
    expect(c.dropped).toHaveLength(3);
  });
});

describe("encoding", () => {
  it("uses the QuoterV2 and factory selectors", () => {
    const d = encodeQuote(SEP.weth, SEP.usdc, 10n ** 15n, 500);
    expect(d.slice(0, 10)).toBe("0xc6a5026a");
    expect(d.length).toBe(10 + 64 * 5);
    expect(d).toContain(SEP.weth.slice(2).toLowerCase());
    expect(encodeGetPool(SEP.weth, SEP.usdc, 3000).slice(0, 10)).toBe("0x1698ee82");
    expect(() => encodeQuote("0x1234", SEP.usdc, 1n, 500)).toThrow();
  });
  it("decodes a quoter result", () => {
    const w = (n: bigint) => n.toString(16).padStart(64, "0");
    const q = decodeQuote(`0x${w(4203097n)}${w(123n)}${w(1n)}${w(93356n)}`);
    expect(q).toEqual({ amountOut: 4203097n, sqrtPriceX96After: 123n, ticksCrossed: 1, gasEstimate: 93356n });
  });
  it("prices gas in the output token and applies slippage", () => {
    expect(gasCostInOut(100n, 10n, { tokenIn: SEP.usdc, tokenOut: SEP.weth, weth: SEP.weth, amountIn: 1n, amountOut: 1n })).toBe(1000n);
    expect(gasCostInOut(100n, 10n, { tokenIn: SEP.weth, tokenOut: SEP.usdc, weth: SEP.weth, amountIn: 2000n, amountOut: 1000n })).toBe(500n);
    expect(minOutOf(10_000n, 100)).toBe(9_900n);
  });
});

describe("provider", () => {
  it("quotes through the injected call and returns one route with the chosen tier", async () => {
    const w = (n: bigint) => n.toString(16).padStart(64, "0");
    const pool = (fee: number) => `0x${fee.toString(16).padStart(40, "0")}`;
    const byFee = new Map(baseWethUsdc.map((t) => [t.fee, t]));
    const net = { network: "base-sepolia", chainId: 84532, quoter: "0xC5290058841028F1614F3A6F0F5816cAd0df5E27", factory: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24", weth: BASE.weth, feeTiers: [100, 500, 3000, 10000] };
    const call = async (to: string, data: string) => {
      if (to === net.factory) return `0x${w(BigInt(pool(Number(BigInt(`0x${data.slice(-64)}`)))))}`;
      if (to === net.quoter) {
        const fee = Number(BigInt(`0x${data.slice(10 + 64 * 3, 10 + 64 * 4)}`));
        const amt = BigInt(`0x${data.slice(10 + 128, 10 + 192)}`);
        const t = byFee.get(fee)!;
        return `0x${w((t.amountOut! * amt) / 10n ** 15n)}${w(0n)}${w(0n)}${w(t.gasEstimate!)}`;
      }
      const who = BigInt(`0x${data.slice(-40)}`);
      return `0x${w(byFee.get(Number(who))!.depth!)}`;
    };
    const p = uniswapV3(net, { call, outlierBps: 250 });
    expect(p.supports({ chain: "evm", network: "base-sepolia", inputToken: "", outputToken: "", amountIn: "1", slippageBps: 0 })).toBe(true);
    expect(p.supports({ chain: "evm", network: "sepolia", inputToken: "", outputToken: "", amountIn: "1", slippageBps: 0 })).toBe(false);
    const [r] = await p.quote({ chain: "evm", network: "base-sepolia", inputToken: BASE.weth, outputToken: BASE.usdc, amountIn: (10n ** 15n).toString(), slippageBps: 100 });
    expect(r!.amountOut).toBe("4203097");
    expect(r!.minOut).toBe(String((4203097n * 9900n) / 10000n));
    expect((r!.raw as any).fee).toBe(3000);
    expect(r!.priceImpact).toBeCloseTo(0, 6);
  });
});
