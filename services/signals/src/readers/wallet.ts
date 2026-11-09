// A Solana wallet: new transactions since the last check, or its SOL / token balance. Read-only RPC
// (Helius when a key is configured, the public endpoint otherwise).
import { cached } from "../cache.ts";
import { countNew, type ReadCtx } from "../deps.ts";
import { no, ok, type Reader } from "./types.ts";

const PUBLIC: Record<string, string> = { solana: "https://api.mainnet-beta.solana.com", "solana-devnet": "https://api.devnet.solana.com" };
const READ_METHODS = new Set(["getSignaturesForAddress", "getBalance", "getTokenAccountsByOwner"]);
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function rpc(ctx: ReadCtx, chain: string, method: string, params: unknown[]): Promise<any> {
  if (!READ_METHODS.has(method)) throw new Error(`rpc method ${method} is not allowed here`);
  const url = (await ctx.deps.secret(chain === "solana" ? "helius_mainnet" : "helius_devnet")) ?? PUBLIC[chain]!;
  const r = await ctx.deps.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!r.ok) throw new Error(`Solana RPC answered ${r.status}`); // never include the url: it carries the key
  const j: any = await r.json();
  if (j.error) throw new Error(`Solana RPC: ${String(j.error.message ?? "error").slice(0, 120)}`);
  return j.result;
}

export const wallet: Reader<"wallet"> = {
  kind: "wallet", wired: true,
  params: "{ address, chain: solana (default) | solana-devnet, metric: txs (default) | sol_balance | token_balance, mint? }",
  note: "A Solana wallet. txs: successful transactions since this strategy's last check (0 on the first; without a strategy, those in the last hour, up to 25). sol_balance in SOL, token_balance in whole tokens of `mint`. It counts activity; it does not yet tell buys from sells. Free.",
  async read(p, ctx) {
    if (!ADDR.test(p.address)) return no(`"${p.address}" is not a Solana address`);
    const ttl = (await ctx.deps.cfg<number>("wallet_ttl_secs")) * 1000;
    const src = `${p.chain} rpc`;
    const wait = { maxWaitMs: ctx.maxWaitMs };
    if (p.metric === "sol_balance") {
      const r = await cached(`sol:bal:${p.chain}:${p.address}`, ttl, () => rpc(ctx, p.chain, "getBalance", [p.address, { commitment: "confirmed" }]), wait);
      return ok(ctx, Number(r?.value ?? NaN) / 1e9, "sol", src);
    }
    if (p.metric === "token_balance") {
      if (!p.mint || !ADDR.test(p.mint)) return no("token_balance needs the token's mint address");
      const r = await cached(`sol:tok:${p.chain}:${p.address}:${p.mint}`, ttl, () => rpc(ctx, p.chain, "getTokenAccountsByOwner", [p.address, { mint: p.mint }, { encoding: "jsonParsed", commitment: "confirmed" }]), wait);
      const total = (r?.value ?? []).reduce((s: number, a: any) => s + Number(a?.account?.data?.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0);
      return ok(ctx, total, "tokens", src);
    }
    const sigs: any[] = await cached(`sol:sigs:${p.chain}:${p.address}`, ttl, () => rpc(ctx, p.chain, "getSignaturesForAddress", [p.address, { limit: 25, commitment: "confirmed" }]), wait);
    const good = sigs.filter((s) => s && s.err === null);
    const n = await countNew(ctx, good.map((s) => String(s.signature)));
    if (n !== null) return ok(ctx, n, "count", src);
    const since = ctx.deps.now() / 1000 - 3600;
    return ok(ctx, good.filter((s) => Number(s.blockTime ?? 0) >= since).length, "count", src);
  },
};
