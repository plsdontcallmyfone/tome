// Plain words for what the server says: errors a strategy recorded, request and order statuses.
// The message is kept when it is already a sentence for people; known technical shapes get a sentence of
// their own. Nothing here invents a cause: an unknown message is shown as it came, tidied.

const RULES: [RegExp, string][] = [
  [/PracticeCashError|not enough practice (usdc|cash)/i, "Not enough practice USDC for this trade. Make it smaller, or reset practice cash in Portfolio."],
  [/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|socket hang up|network ?error/i, "tome could not reach the market data just now. It tries again on the next check."],
  [/\b429\b|rate.?limit|too many requests/i, "The market data service asked tome to slow down. It tries again shortly."],
  [/\b5\d\d\b.*(hyperliquid|info)|hyperliquid.*\b5\d\d\b/i, "Hyperliquid did not answer properly just now. It tries again on the next check."],
  [/switched off/i, "The key for this trade is switched off. Turn it on in Keys."],
  [/no (hyperliquid|solana) key|add a hyperliquid key/i, "Live trading needs a key in your device vault, switched on in Keys."],
  [/daily loss/i, "Today's loss limit for this strategy was reached, so it waits until tomorrow."],
  [/budget/i, "This trade would go past the strategy's budget, so it was not placed."],
  [/drift|price (had )?moved/i, "The price moved too far before the trade went out, so it was not placed."],
  [/unknown (coin|market)|no such (coin|market)/i, "The venue does not list this market."],
];

export function friendlyError(raw: string | null | undefined): string {
  let s = String(raw ?? "").trim();
  if (!s) return "Something went wrong.";
  for (const [re, say] of RULES) if (re.test(s)) return say;
  // tidy: no "Error:" prefix, no stack, no JSON blobs, a capital and a full stop
  s = s.replace(/^(\w*Error|Error):\s*/i, "").split("\n")[0]!.replace(/\s+at\s+\S+\(.*$/, "");
  if (/^[{[]/.test(s)) return "Something went wrong on tome's side. Nothing was changed.";
  s = s[0]!.toUpperCase() + s.slice(1);
  return /[.!?]$/.test(s) ? s : s + ".";
}

/** A request's or an order's status in words. */
export function statusWord(status: string, kind: "order" | "request"): { text: string; tone: "good" | "info" | "warn" | "bad" | "" } {
  switch (status) {
    case "pending": return { text: "Waiting for you", tone: "warn" };
    case "approved": return { text: kind === "request" ? "Approved, sending" : "Approved", tone: "warn" };
    case "sent": return { text: "Sent", tone: "warn" };
    case "executed": return { text: "Done", tone: "good" };
    case "filled": return { text: "Filled", tone: "good" };
    case "practice": return { text: "Practice fill", tone: "info" };
    case "rejected": return { text: "Turned down", tone: "" };
    case "expired": return { text: "Not answered in time", tone: "" };
    case "cancelled": case "canceled": return { text: "Cancelled", tone: "" };
    case "failed": return { text: "Did not go through", tone: "bad" };
    default: return { text: status ? status[0]!.toUpperCase() + status.slice(1) : "", tone: "" };
  }
}
