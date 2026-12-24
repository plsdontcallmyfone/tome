// The chat's research cards by hand, with real data and no model: a stand-in for /api/chat that picks a tool from a
// word in the message, runs the REAL tool and streams its card; every other call goes to a real API.
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test TOME_API=http://127.0.0.1:12247 npx tsx evals/cards-serve.ts [port]
import http from "node:http";
import { runTool } from "../src/tools.ts";

const API = process.env.TOME_API ?? "http://127.0.0.1:12247", PORT = Number(process.argv[2] ?? 12227);
if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
const PICK: [RegExp, string, unknown, string][] = [
  [/fed/i, "find_outcomes", { query: "federal funds" }, "The market leans one way on the next Fed decision. Open a line to see how it moved."],
  [/prediction/i, "find_outcomes", {}, "These are the most traded prediction markets right now."],
  [/stock|nvda/i, "market_quote", { markets: ["xyz:NVDA"] }, "Here is NVDA."],
  [/markets/i, "market_quote", { markets: ["HYPE", "BTC", "ETH"] }, "Here they are side by side."],
  [/mood|fear/i, "fear_greed", {}, "This is where sentiment stands."],
  [/news/i, "news", { query: "bitcoin" }, "The latest on bitcoin."],
  [/hyperliquid traders/i, "top_traders", { venue: "hyperliquid", period: "week" }, "The most profitable accounts this week."],
  [/traders/i, "top_traders", { venue: "polymarket", period: "week" }, "The most profitable traders this week."],
  [/posts/i, "posts", { handle: "federalreserve" }, "Recent posts."],
  [/portfolio/i, "my_portfolio", {}, "Your practice book."],
];
http.createServer(async (req, res) => {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return void res.end(); }
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  const headers: Record<string, string> = { "content-type": "application/json" };
  for (const h of ["authorization", "x-tome-user"]) if (req.headers[h]) headers[h] = String(req.headers[h]);
  if (req.method === "POST" && req.url === "/api/chat") {
    const { message } = JSON.parse(body.toString());
    res.writeHead(200, { ...cors, "content-type": "text/event-stream" });
    const emit = (e: string, d: unknown) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
    const hit = PICK.find(([re]) => re.test(message));
    if (!hit) { emit("text", `No model here. You said: ${message}`); return void res.end(); }
    try {
    const me: any = await (await fetch(`${API}/api/me`, { headers })).json();
    const out = await runTool(hit[1], hit[2], { userId: me.user.id, chatId: "" } as any);
    if (out.card) emit("card", out.card);
    emit("text", out.isError ? JSON.stringify(out.result) : hit[3]); emit("done", {});
    } catch (e) { emit("error", (e as Error).message); }
    return void res.end();
  }
  try {
    const ac = new AbortController(); res.on("close", () => ac.abort());
    const r = await fetch(API + req.url, { signal: ac.signal, method: req.method, headers, body: body.length ? body : undefined });
    res.writeHead(r.status, { ...cors, "content-type": r.headers.get("content-type") ?? "application/json" });
    // passed on as it comes: the events stream never ends
    if (r.body) for await (const c of r.body as any) res.write(c);
    res.end();
  } catch (e) { if (res.destroyed) return; if (!res.headersSent) res.writeHead(502, cors); res.end(JSON.stringify({ error: (e as Error).message })); }
}).listen(PORT, "127.0.0.1", () => console.log(`cards on http://127.0.0.1:${PORT}`));
