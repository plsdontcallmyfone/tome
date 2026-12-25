// A market's real logo, as Hyperliquid serves it (app.hyperliquid.xyz/coins/<COIN>.svg covers its perps, stock
// perps like xyz:NVDA, and common spot tokens). Markets with no logo (prediction markets, unknown tokens) show the
// caller's fallback, so a wrong or missing picture is never drawn. The web CSP allows that host for images.
import { useEffect, useState, type ReactNode } from "react";

// Known token addresses to their ticker, so a Solana or EVM market named by address still gets its logo.
const BY_ADDRESS: Record<string, string> = {
  So11111111111111111111111111111111111111112: "SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "ETH", // WETH, Ethereum
  "0x4200000000000000000000000000000000000006": "ETH", // WETH, Base
  "0x82af49447d8a07e3bd95bd0d56f35241523fbab1": "ETH", // WETH, Arbitrum
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "USDC", // Ethereum
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC", // Base
  "0xaf88d065e77c8cc2239327c5edb3a432268e5831": "USDC", // Arbitrum
};
// Wrapped tokens share the logo of what they wrap.
const ALIAS: Record<string, string> = { WETH: "ETH", WBTC: "BTC", CBBTC: "BTC", WSOL: "SOL", UBTC: "BTC", UETH: "ETH", USOL: "SOL" };

/** A token named by its address (Solana or EVM), so a spot market. */
export const isAddress = (m: string) => /^0x[0-9a-fA-F]{40}$/.test(m) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m);

/** The coin name to fetch a logo for, or null when the market has no logo to show. */
export function logoCoin(market: string | null | undefined): string | null {
  const s = String(market ?? "").trim();
  if (!s || s.startsWith("outcome:")) return null;
  const addr = BY_ADDRESS[s] ?? BY_ADDRESS[s.toLowerCase()];
  if (addr) return addr;
  if (isAddress(s)) return null;
  if (/^[a-z]+:[A-Za-z0-9]+$/.test(s)) return s; // a builder dex market (xyz:NVDA): Hyperliquid names its logo this way
  if (!/^[A-Za-z0-9]{1,15}$/.test(s)) return null;
  const up = s.toUpperCase();
  return ALIAS[up] ?? (s === s.toLowerCase() ? up : s); // keep Hyperliquid's own casing (kPEPE), lift all-lowercase names
}

export function coinLogoUrl(coin: string): string {
  return `https://app.hyperliquid.xyz/coins/${encodeURIComponent(coin).replace("%3A", ":")}.svg`;
}

/** The logo inside `className`, or `fallback` when the market has none or the picture does not load. */
export function CoinMark({ market, className, fallback, title }: { market: string | null | undefined; className?: string; fallback: ReactNode; title?: string }) {
  const coin = logoCoin(market);
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [coin]);
  if (!coin || bad) return <>{fallback}</>;
  return (
    <span className={className} aria-hidden title={title}>
      <img src={coinLogoUrl(coin)} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setBad(true)} />
    </span>
  );
}
