// What the user reads while a tool runs: one plain line per step, made from the tool's input where it
// helps ("Getting the ETH price"). Labels never carry a number the tool has not returned yet.

const clip = (s: unknown, n = 32) => {
  const t = String(s ?? "").trim();
  return t.length > n ? `${t.slice(0, n - 1)}...` : t;
};

/** A market as the user would say it: a mint or contract address is "token", an outcome side "prediction market". */
function marketName(m: unknown): string {
  const s = String(m ?? "").trim();
  if (!s) return "";
  if (s.startsWith("outcome:")) return "prediction market";
  if (/^0x[0-9a-fA-F]{40}$/.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return "token";
  return clip(s.toUpperCase().replace(/^XYZ:/, ""), 16);
}

function list(ms: unknown): string {
  const names = Array.isArray(ms) ? ms.map(marketName).filter(Boolean) : [];
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.length} markets`;
}

const SIGNAL_WORDS: Record<string, string> = {
  price: "price", funding: "funding", open_interest: "open interest", indicator: "indicator", fear_greed: "Fear and Greed index",
  polymarket: "Polymarket odds", news: "news", x_posts: "posts", x_mentions: "mentions", wallet: "wallet", forecast: "forecast", calendar: "calendar",
};

export function stepLabel(name: string, input: any): string {
  switch (name) {
    case "market_quote": {
      const n = Array.isArray(input?.markets) ? input.markets.length : 0;
      const l = list(input?.markets);
      return !l ? "Getting live prices" : n > 3 ? `Getting prices for ${l}` : `Getting the ${l} price${n > 1 ? "s" : ""}`;
    }
    case "read_signal": {
      const s = input?.signal ?? {};
      const what = SIGNAL_WORDS[String(s.kind)] ?? "signal";
      const on = ["price", "funding", "open_interest", "indicator"].includes(String(s.kind)) ? marketName(s.params?.market) : "";
      return on ? `Reading ${on} ${what}` : `Reading the ${what}`;
    }
    case "rank_expressions": return "Comparing ways to trade it";
    case "find_ideas": return "Looking at what tome users think";
    case "save_idea": return "Saving your idea";
    case "set_rules": return "Preparing your rules";
    case "research": { const m = marketName(input?.coin); return m ? `Researching ${m}` : "Researching"; }
    case "my_trading": return "Looking at your trading";
    case "propose_trade": return "Checking your limits and preparing the trade";
    case "find_outcomes": return "Finding prediction markets";
    case "close_position": { const m = marketName(input?.market); return m ? `Closing your ${m} position` : "Closing your position"; }
    case "draft_strategy": return "Drafting the strategy";
    case "revise_strategy": return "Revising the strategy";
    case "fear_greed": return "Reading the Fear and Greed index";
    case "news": return input?.query ? `Reading news on ${clip(input.query, 28)}` : "Reading the news";
    case "posts": return input?.handle ? `Reading @${clip(String(input.handle).replace(/^@/, ""), 24)}` : "Reading posts";
    case "top_traders": return "Finding top traders";
    case "quick_trade": return "Opening a ticket";
    case "watch": return "Setting up the watch";
    case "my_account": return "Checking your account";
    case "my_portfolio": return "Opening your portfolio";
    case "ask_choice": return "Preparing choices";
    default: return "Working";
  }
}

/** Shown between model steps, after the tools of one step have answered. */
export const STILL_WORKING = "Still working";
