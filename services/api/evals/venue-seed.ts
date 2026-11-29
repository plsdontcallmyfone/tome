// Raises one LIVE trade request for a dev user, with no model call, so a browser check can approve and sign it
// from the extension or the web app. The user must already have a registered, switched-on key for the venue.
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx tsx evals/venue-seed.ts <username> <venue> <market> [network] [usd] [pay]
// Prints the request id (or the refusal). Point Hyperliquid at the fake exchange with TOME_HL_API_URL.
import { one } from "@tome/db";
import { requestTrade } from "@tome/executor";
import type { Action } from "@tome/core";

if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
const [username, venue, market, network, usdArg, pay] = process.argv.slice(2);
if (!username || !venue || !market) throw new Error("usage: venue-seed.ts <username> <venue> <market> [network] [usd]");
const usd = Number(usdArg ?? 20);
const user = await one<{ id: string }>("select id from users where username = $1", [username]);
if (!user) throw new Error(`no user ${username}`);
const perp = venue === "hyperliquid" && !market.startsWith("outcome:");
const action: Action = {
  id: `seed-${Date.now()}`, venue: venue as Action["venue"], kind: perp ? "open" : "buy", market, network: network || undefined, pay: pay === "USDC" || pay === "SOL" ? pay : undefined,
  side: perp ? "long" : undefined, size: { usd }, leverage: perp ? 2 : undefined, stopPct: 10, targetPct: 20,
  label: perp ? `Long ${market} 2x with $${usd}` : `Buy ${market} with $${usd}`,
};
try {
  const r = await requestTrade({ userId: user.id, source: "chat", mode: "live", action, limits: { budgetUsd: usd, maxPerTradeUsd: usd, maxLeverage: 3, maxRuns: 1 }, plan: "A seeded request for the signing check." });
  console.log(JSON.stringify({ id: r.id }));
} catch (e) {
  console.log(JSON.stringify({ error: (e as Error).message }));
}
process.exit(0);
