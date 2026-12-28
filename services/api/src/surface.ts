// The Chrome Web Store does not allow prediction markets in an extension (review rejection, 2026-12-28).
// So for a caller that is the extension, the server refuses everything about them: Hyperliquid outcome
// markets ("outcome:<id>:<side>"), their books and history, Polymarket data (top traders, a trader's
// trades) and the polymarket signal. The web app is unchanged.
//
// The extension is known by how it signs in, not by what it says about itself: its tome_ access token
// (made only for the extension, access-routes.ts) or its chrome-extension:// origin.
import type http from "node:http";

export const EXT_NO_PM = "Prediction markets are not available in the tome extension. Open tome on the web for them.";

export function isExtension(req: http.IncomingMessage, caller: { tokenId?: string }): boolean {
  const origin = req.headers.origin;
  return Boolean(caller.tokenId) || (typeof origin === "string" && origin.startsWith("chrome-extension://"));
}

const EXT = Symbol("tome.ext");

/** A prediction market side, by market id or by the coin Hyperliquid books it under ("#<enc>"). */
export const isPredictionMarket = (m: unknown) => typeof m === "string" && (/^outcome:/i.test(m.trim()) || m.trim().startsWith("#"));

/** True when a value (a tool input, a request body) names a prediction market anywhere in it. */
export function mentionsPredictionMarket(v: unknown, depth = 0): boolean {
  if (depth > 12 || v == null) return false;
  if (typeof v === "string") return /^outcome:\d/i.test(v.trim());
  if (Array.isArray(v)) return v.some((x) => mentionsPredictionMarket(x, depth + 1));
  if (typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if ((k === "venue" || k === "kind" || k === "source") && typeof x === "string" && x.toLowerCase() === "polymarket") return true;
      if (mentionsPredictionMarket(x, depth + 1)) return true;
    }
  }
  return false;
}

/** Paths the extension may not read at all. */
export function blockedPath(url: URL): boolean {
  const p = url.pathname;
  if (p.startsWith("/api/outcomes")) return true;
  if (p === "/api/traders/trades") return true;
  if (p === "/api/market/candles" && isPredictionMarket(url.searchParams.get("coin") ?? "")) return true;
  return false;
}

/** Chat tools the extension's chat never sees. */
export const EXT_HIDDEN_TOOLS = new Set(["find_outcomes"]);

const isPmRow = (x: any) => x && typeof x === "object" && !Array.isArray(x) && (isPredictionMarket(x.market) || isPredictionMarket(x.order?.market) || x.venue === "polymarket");

/** The same value without the rows about a prediction market (a held outcome share, a waiting outcome trade). */
export function stripPredictionMarkets<T>(v: T, depth = 0): T {
  if (depth > 12 || v == null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.filter((x) => !isPmRow(x)).map((x) => stripPredictionMarkets(x, depth + 1)) as T;
  if (v instanceof Date) return v;
  const out: any = {};
  for (const [k, x] of Object.entries(v as any)) out[k] = stripPredictionMarkets(x, depth + 1);
  return out;
}
export const markExtensionRes = (res: http.ServerResponse) => { (res as any)[EXT] = true; };
export const toExtension = (res: http.ServerResponse) => (res as any)[EXT] === true;
