// find_outcomes through the real chat tool runner, against the real Hyperliquid testnet (read only, no model).
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx tsx evals/outcomes-tool.ts [query]
import { runTool } from "../src/tools.ts";
const r = await runTool("find_outcomes", { query: process.argv[2] ?? "BTC", limit: 3 }, { userId: "00000000-0000-0000-0000-000000000000", chatId: undefined } as any);
console.log(JSON.stringify({ isError: r.isError ?? false, result: r.result, card: r.card?.kind }, null, 1).slice(0, 1500));
process.exit(0);
