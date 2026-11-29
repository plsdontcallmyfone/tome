// @tome/route: one interface for every swap route provider (docs/KEYS.md N6).
// A provider turns an order into candidate routes; pickBest takes the one with the highest net output
// (what the user receives after fees, gas and price impact, in base units of the output token).
// Exports are append-only: other lanes add providers beside this file (jupiter.ts, uniswap.ts).

export interface RouteOrder {
  /** chain family, e.g. "solana" or "evm" */
  chain: string;
  /** network inside the chain family, e.g. "mainnet", "devnet", "sepolia" */
  network: string;
  /** token spent (mint or contract address) */
  inputToken: string;
  /** token received (mint or contract address) */
  outputToken: string;
  /** amount in, base units, integer string */
  amountIn: string;
  /** max slippage in basis points */
  slippageBps: number;
  /** the wallet that signs and pays (optional for a pure quote) */
  taker?: string;
}

export interface Route {
  provider: string;
  inputToken: string;
  outputToken: string;
  amountIn: string;
  /** expected output, base units, after the venue's own fees and price impact */
  amountOut: string;
  /** minimum output after slippage, base units */
  minOut: string;
  /** what the user nets in output base units after every cost the provider knows (platform fee, gas) */
  netOut: string;
  /** price impact as a fraction (0.01 = 1%) */
  priceImpact: number;
  /** venue labels along the route */
  hops: string[];
  /** provider-specific data needed to build the transaction later */
  raw?: unknown;
}

export interface RouteProvider {
  name: string;
  supports(order: RouteOrder): boolean;
  quote(order: RouteOrder): Promise<Route[]>;
}

/** Highest net output wins; ties go to lower price impact. Null when there is no route. */
export function pickBest(routes: Route[]): Route | null {
  let best: Route | null = null;
  for (const r of routes) {
    if (!best) { best = r; continue; }
    const a = BigInt(r.netOut), b = BigInt(best.netOut);
    if (a > b || (a === b && r.priceImpact < best.priceImpact)) best = r;
  }
  return best;
}

/** Ask every provider that supports the order, ignore the ones that fail, return the best route. */
export async function quote(providers: RouteProvider[], order: RouteOrder): Promise<{ best: Route | null; routes: Route[]; errors: string[] }> {
  const routes: Route[] = [];
  const errors: string[] = [];
  for (const p of providers.filter((p) => p.supports(order))) {
    try { routes.push(...(await p.quote(order))); } catch (e) { errors.push(`${p.name}: ${(e as Error).message}`); }
  }
  return { best: pickBest(routes), routes, errors };
}

// uniswap-v3 (EVM testnets, lane 2c)
export * from "./uniswap.ts";
