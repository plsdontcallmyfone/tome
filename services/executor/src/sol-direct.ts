// Solana spot from an imported key (docs/KEYS.md N4), devnet only. The wallet itself signs a swap through
// the pool: SOL in, tokens out to the same wallet, and the reverse on a close. This file builds exactly
// two kinds of transaction (buy, sell) from packages/sol's directSwapTestammIxs; it has no instruction
// that sends SOL or tokens to any other address.
import { PublicKey } from "@solana/web3.js";
import { one, q, config } from "@tome/db";
import { market } from "@tome/signals";
import { SIDE_BUY, SIDE_SELL, cpOut, minOut, type PoolQuote } from "@tome/sol";
import type { ExecInput, ExecResult } from "./execute.ts";
import { solAgentFromSealed } from "./keys.ts";
import { markKeyUsed } from "./live-account.ts";
import { exitPrices, pnlUsd, tokenUsdFromFill } from "./sizing.ts";
import { assertDevnet, poolFor, solClient, solUsd } from "./sol.ts";

const sol = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(4);
const rawOf = (tokens: number, decimals: number) => BigInt(Math.floor(tokens * 10 ** decimals));

export async function buySolDirect(
  x: ExecInput, acct: any,
  o: { mint: PublicKey; usd: number; lamports: bigint; quote: bigint; pool: PoolQuote; solUsd: number },
): Promise<ExecResult> {
  await assertDevnet();
  const a = x.action, c = solClient();
  const kp = solAgentFromSealed(acct.key_enc);
  if (kp.publicKey.toBase58() !== acct.address) throw new Error("the stored key does not match this account's address");
  // the wallet pays the swap, the network fee and the rent of its token account
  const [balance, reserve, slippage] = await Promise.all([
    c.conn.getBalance(kp.publicKey), config<number>("sol.direct_fee_reserve_lamports"), config<number>("sol.max_slippage_bps"),
  ]);
  if (BigInt(balance) < o.lamports + BigInt(reserve)) {
    throw new Error(`this Solana key holds ${sol(BigInt(balance))} SOL; the trade needs ${sol(o.lamports)} SOL plus ${sol(BigInt(reserve))} SOL kept for fees`);
  }
  const least = minOut(o.quote, slippage);
  const ixs = await c.directSwapTestammIxs({ user: kp.publicKey, mint: o.mint, side: SIDE_BUY, amountIn: o.lamports, minOut: least });
  const before = await c.walletTokens(kp.publicKey, o.mint);
  const request = { action: a, wallet: acct.address, tradeKey: acct.trade_key_id, lamportsIn: o.lamports.toString(), quoteOut: o.quote.toString(), minOut: least.toString(), slippageBps: slippage, solUsd: o.solUsd, solUsdSource: `Hyperliquid SOL mark (${market.network})` };
  await markKeyUsed(acct);
  let signature: string;
  x.onSend?.();
  try {
    signature = await c.send(ixs, [kp]);
  } catch (e) {
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status)
       values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'rejected') returning id`,
      [x.strategyId ?? null, acct.id, a.market, o.usd, JSON.stringify(request), JSON.stringify({ error: (e as Error).message })],
    );
    return { ok: false, status: "rejected", detail: (e as Error).message, orderId: order!.id };
  }
  // the pool takes exactly the amount sent in; what came out is read from the wallet's token account
  const got = (await c.walletTokens(kp.publicKey, o.mint)) - before;
  const f = tokenUsdFromFill(o.lamports, got, o.pool.decimals, o.solUsd);
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'filled',$7,$8) returning id`,
    [x.strategyId ?? null, acct.id, a.market, o.usd, JSON.stringify(request), JSON.stringify({ signature, spentLamports: o.lamports.toString(), gotRaw: got.toString(), decimals: o.pool.decimals, solPerToken: f.solPerToken }), f.usd, f.tokens],
  );
  const { stop, target } = exitPrices(f.usd, "long", 1, a.stopPct, a.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
     values ($1,$2,'live','solana',$3,'long',$4,$5,$6,$7,$8) returning id`,
    [x.strategyId ?? null, acct.id, a.market, f.usd, f.tokens, stop, target, f.usd * f.tokens],
  );
  return { ok: true, status: "filled", detail: `bought ${f.tokens} tokens for ${sol(o.lamports)} SOL at $${f.usd.toPrecision(6)} each on devnet (${signature})`, orderId: order!.id, positionId: pos!.id };
}

/** Sell a position's tokens from the wallet that holds them. `acct` comes from accountWithKey with its key on. */
export async function closeSolDirect(p: any, acct: any, reason: string): Promise<string> {
  await assertDevnet();
  const mint = new PublicKey(p.market);
  const size = Number(p.size), entry = Number(p.entry_px);
  const short = `${p.market.slice(0, 4)}...${p.market.slice(-4)}`;
  const c = solClient();
  const kp = solAgentFromSealed(acct.key_enc);
  const [held, pool, su, slippage] = await Promise.all([c.walletTokens(kp.publicKey, mint), poolFor(mint), solUsd(), config<number>("sol.max_slippage_bps")]);
  const want = rawOf(size, pool.decimals);
  const raw = held < want ? held : want;
  if (raw === 0n) {
    // the user moved the tokens themselves; there is nothing left to sell and no exit price to record
    await q("update positions set closed_at = now() where id = $1", [p.id]);
    return `closed ${short} (${reason}): the tokens are no longer in the wallet, so no sale was made`;
  }
  const quote = cpOut(pool.reserveBase, pool.reserveQuote, raw);
  await markKeyUsed(acct);
  let signature: string;
  try {
    signature = await c.send(await c.directSwapTestammIxs({ user: kp.publicKey, mint, side: SIDE_SELL, amountIn: raw, minOut: minOut(quote, slippage) }), [kp]);
  } catch (e) {
    return `close ${short} rejected: ${(e as Error).message}`;
  }
  // what the pool paid out, from the transaction; if the node cannot return it, the quote taken just before
  const delta = await c.poolQuoteDelta(signature, mint);
  const received = delta !== null && delta < 0n ? -delta : quote;
  const f = tokenUsdFromFill(received, raw, pool.decimals, su);
  const pnl = pnlUsd("long", entry, f.usd, f.tokens);
  await q(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'sell',$4,1,$5,$6,'filled',$7,$8)`,
    [p.strategy_id, acct.id, p.market, f.usd * f.tokens, JSON.stringify({ close: p.id, reason, wallet: acct.address, rawIn: raw.toString(), quoteLamports: quote.toString(), slippageBps: slippage, solUsd: su, solUsdSource: `Hyperliquid SOL mark (${market.network})` }),
      JSON.stringify({ signature, receivedLamports: received.toString(), receivedSource: delta !== null && delta < 0n ? "transaction" : "pool quote before the sale", solPerToken: f.solPerToken }), f.usd, f.tokens],
  );
  const sign = pnl >= 0 ? "+" : "";
  if (raw < want) {
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3, size = $4 where id = $1", [p.id, f.usd, pnl, f.tokens]);
    return `closed ${short} (${reason}): sold the ${f.tokens} tokens still in the wallet at $${f.usd.toPrecision(6)}, ${sign}$${pnl.toFixed(2)} (${signature})`;
  }
  await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, f.usd, pnl]);
  return `closed ${short} (${reason}) at $${f.usd.toPrecision(6)}, ${sign}$${pnl.toFixed(2)} (${signature})`;
}
