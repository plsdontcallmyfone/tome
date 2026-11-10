// Solana spot on devnet. Two ways in:
// - an imported Solana key that is switched on (docs/KEYS.md N4): swaps go straight from that wallet
//   through the pool (sol-direct.ts). This is the main flow.
// - the older mandate vault: the user's SOL stays in a vault they own; tome holds a trading key that the
//   on-chain program limits to swaps inside the user's own limits. Still works for vaults that exist.
//
// Prices: a position's entry and exit are stored in USD per token, like every other position, so P&L
// adds up across venues. They are computed from the SOL actually moved on chain times the SOL price
// (Hyperliquid's SOL mark); the SOL amounts and that SOL price are kept on the order row.
import { PublicKey } from "@solana/web3.js";
import { one, q, config } from "@tome/db";
import { market } from "@tome/signals";
import { MandateClient, SIDE_BUY, SIDE_SELL, cpOut, limitsAllow, minOut, ataOf, vaultPda, type PoolQuote } from "@tome/sol";
import type { ExecInput, ExecResult } from "./execute.ts";
import { solAgentFromSealed } from "./keys.ts";
import { exitPrices, lamportsForUsd, pnlUsd, tokenUsdFromFill, usdOf } from "./sizing.ts";
import { guardOpenOrKill } from "./guard.ts";
import { accountWithKey, keyState, liveAccount, noKeyMessage, signRefusal } from "./live-account.ts";
import { buySolDirect, closeSolDirect } from "./sol-direct.ts";

let client: MandateClient | null = null;
export const solClient = () => (client ??= new MandateClient());

/** Solana work runs on devnet only until the owner says otherwise (config sol.network). */
export async function assertDevnet(): Promise<"devnet"> {
  const network = await config<string>("sol.network");
  if (network !== "devnet") throw new Error(`Solana trading runs on devnet only (sol.network is ${network})`);
  return "devnet";
}

export async function solUsd(): Promise<number> {
  const c = await market.perp("SOL");
  return c.mid ?? c.mark;
}

/**
 * The account live Solana trades go through: an imported key that is switched on, else a confirmed vault.
 * Never the practice row. Throws the refusal the user reads when there is nothing to trade with.
 */
export async function solLiveAccount(userId: string): Promise<any> {
  const acct = await liveAccount(userId, "solana", "devnet");
  if (!acct) throw new Error(noKeyMessage("solana"));
  return acct;
}

/** The user's confirmed vault, or null. A row whose mandate was never confirmed on chain does not count. (The vault routes use this.) */
export async function solAccount(userId: string) {
  return one<any>(
    "select * from accounts where user_id = $1 and venue = 'solana' and network = 'devnet' and mandate is not null and mandate_opened_at is not null order by mandate_opened_at desc limit 1",
    [userId],
  );
}

const sol = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(4);

export async function poolFor(mint: PublicKey): Promise<PoolQuote> {
  const p = await solClient().pool(mint);
  if (!p) throw new Error(`no pool for ${mint.toBase58()} on devnet, so it cannot be traded yet`);
  return p;
}

/** What selling `raw` tokens returns right now, in USD per token (the pool's quote at that size). */
async function sellQuoteUsd(mint: PublicKey, raw: bigint): Promise<{ usd: number; lamports: bigint; pool: PoolQuote; solUsd: number }> {
  const [pool, su] = await Promise.all([poolFor(mint), solUsd()]);
  const lamports = cpOut(pool.reserveBase, pool.reserveQuote, raw);
  const tokens = Number(raw) / 10 ** pool.decimals;
  return { usd: tokens > 0 ? (Number(lamports) / 1e9 / tokens) * su : 0, lamports, pool, solUsd: su };
}

const rawOf = (tokens: number, decimals: number) => BigInt(Math.floor(tokens * 10 ** decimals));

/** The price the engine checks a Solana position's stop and target against: USD per token if sold now. */
export async function solMark(p: { market: string; size: string | number }): Promise<number> {
  const mint = new PublicKey(p.market);
  const pool = await poolFor(mint);
  return (await sellQuoteUsd(mint, rawOf(Number(p.size), pool.decimals))).usd;
}

export async function solPracticeAccount(userId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'solana','devnet','practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`,
    [userId],
  );
  return row!.id;
}

export async function executeSol(x: ExecInput): Promise<ExecResult> {
  const a = x.action;
  await assertDevnet();
  if (a.kind === "sell" || a.kind === "close") return closeSolForStrategy(x, a.market, a.label);
  if (a.side === "short") return { ok: false, status: "rejected", detail: "Solana is spot only: tome can buy and sell tokens there, not short them" };
  let mint: PublicKey;
  try { mint = new PublicKey(a.market); } catch { return { ok: false, status: "rejected", detail: `${a.market} is not a Solana token address` }; }

  const usd = usdOf(a, x.limits);
  // strategy budget, daily loss and expiry, then the user's account limits (guard.ts); spot has no leverage
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode as "practice" | "live", limits: x.limits, usd, leverage: 1 });
  const [su, pool] = await Promise.all([solUsd(), poolFor(mint)]);
  const lamports = lamportsForUsd(usd, su);
  const quote = cpOut(pool.reserveQuote, pool.reserveBase, lamports);
  if (quote <= 0n) throw new Error("the pool quotes nothing for this size");

  if (x.mode === "practice") {
    const slip = await config<number>("sol.practice_slippage_bps");
    const got = minOut(quote, slip);
    const f = tokenUsdFromFill(lamports, got, pool.decimals, su);
    const { stop, target } = exitPrices(f.usd, "long", 1, a.stopPct, a.targetPct);
    const accountId = await solPracticeAccount(x.userId);
    x.onSend?.();
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
       values ($1,$2,'practice','solana',$3,'long',$4,1,$5,'practice',$6,$7) returning id`,
      [x.strategyId ?? null, accountId, a.market, usd, JSON.stringify({ action: a, lamportsIn: lamports.toString(), solUsd: su, solUsdSource: `Hyperliquid SOL mark (${market.network})`, priceSource: "devnet pool quote", solPerToken: f.solPerToken }), f.usd, f.tokens],
    );
    const pos = await one<{ id: string }>(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
       values ($1,$2,'practice','solana',$3,'long',$4,$5,$6,$7,$8) returning id`,
      [x.strategyId ?? null, accountId, a.market, f.usd, f.tokens, stop, target, usd],
    );
    return { ok: true, status: "practice", detail: `practice buy ${f.tokens} tokens for ${sol(lamports)} SOL ($${usd}) at $${f.usd.toPrecision(6)} each`, orderId: order!.id, positionId: pos!.id };
  }

  const acct = await solLiveAccount(x.userId);
  // an imported key trades from its own wallet
  if (keyState(acct) === "on") return buySolDirect(x, acct, { mint, usd, lamports, quote, pool, solUsd: su });
  // an older vault: the agent key signs a swap the program checks against the user's limits
  const c = solClient();
  const mandate = new PublicKey(acct.mandate);
  const m = await c.mandate(mandate);
  if (!m) throw new Error("your Solana vault was not found on chain");
  if (m.revoked || m.agent !== acct.agent_address) throw new Error("tome's trading key is not allowed on your vault (revoked or replaced); resume it in settings");
  if (m.limits.paused) throw new Error("your vault is paused");
  if (m.limits.expiryTs !== 0 && Date.now() / 1000 >= m.limits.expiryTs) throw new Error("your vault's trading permission has expired");
  if (!limitsAllow(m.limits, a.market)) throw new Error("this token is not on your vault's allowed list");
  if (lamports > m.limits.maxInPerTrade) throw new Error(`${sol(lamports)} SOL is above your vault's per-trade limit of ${sol(m.limits.maxInPerTrade)} SOL`);
  if (lamports > m.equity) throw new Error(`your vault holds ${sol(m.equity)} SOL, less than the ${sol(lamports)} SOL this trade needs`);

  const agent = solAgentFromSealed(acct.agent_key_enc);
  const slippage = await config<number>("sol.max_slippage_bps");
  const least = minOut(quote, slippage);
  const ixs = [];
  // the vault's token account for this mint is made once, paid by the trading key
  if (!(await c.conn.getAccountInfo(ataOf(vaultPda(mandate), mint)))) ixs.push(await c.addMintIx(agent.publicKey, mandate, mint));
  ixs.push(await c.swapTestammIx({ agent: agent.publicKey, mandate, mint, side: SIDE_BUY, amountIn: lamports, minOut: least }));
  const tokensBefore = await c.vaultTokens(mandate, mint);
  const request = { action: a, mandate: acct.mandate, lamportsIn: lamports.toString(), quoteOut: quote.toString(), minOut: least.toString(), slippageBps: slippage, solUsd: su, solUsdSource: `Hyperliquid SOL mark (${market.network})` };
  let signature: string;
  x.onSend?.();
  try {
    signature = await c.send(ixs, [agent]);
  } catch (e) {
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status)
       values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'rejected') returning id`,
      [x.strategyId ?? null, acct.id, a.market, usd, JSON.stringify(request), JSON.stringify({ error: (e as Error).message })],
    );
    return { ok: false, status: "rejected", detail: (e as Error).message, orderId: order!.id };
  }
  const [after, tokensAfter] = await Promise.all([c.mandate(mandate), c.vaultTokens(mandate, mint)]);
  const got = tokensAfter - tokensBefore;
  const spent = m.equity - (after?.equity ?? m.equity);
  const f = tokenUsdFromFill(spent > 0n ? spent : lamports, got, pool.decimals, su);
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'filled',$7,$8) returning id`,
    [x.strategyId ?? null, acct.id, a.market, usd, JSON.stringify(request), JSON.stringify({ signature, spentLamports: spent.toString(), gotRaw: got.toString(), decimals: pool.decimals, solPerToken: f.solPerToken }), f.usd, f.tokens],
  );
  const { stop, target } = exitPrices(f.usd, "long", 1, a.stopPct, a.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
     values ($1,$2,'live','solana',$3,'long',$4,$5,$6,$7,$8) returning id`,
    [x.strategyId ?? null, acct.id, a.market, f.usd, f.tokens, stop, target, f.usd * f.tokens],
  );
  return { ok: true, status: "filled", detail: `bought ${f.tokens} tokens for ${sol(spent)} SOL at $${f.usd.toPrecision(6)} each on devnet (${signature})`, orderId: order!.id, positionId: pos!.id };
}

/** A sell or close action: sell what the strategy holds of that token. */
async function closeSolForStrategy(x: { strategyId?: string; userId: string }, mintStr: string, reason: string): Promise<ExecResult> {
  if (!x.strategyId) return { ok: false, status: "rejected", detail: "nothing to close: this trade does not belong to a strategy" };
  const open = await q<any>(
    "select p.*, a.agent_key_enc from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null and p.venue = 'solana' and p.market = $2",
    [x.strategyId, mintStr],
  );
  const notes: string[] = [];
  for (const p of open) notes.push(await closeSolPosition(p, reason));
  return { ok: true, status: open.some((p) => p.mode === "live") ? "filled" : "practice", detail: notes.join("; ") || "nothing open in that token" };
}

export async function closeSolPosition(p: any, reason: string): Promise<string> {
  await assertDevnet();
  const mint = new PublicKey(p.market);
  const size = Number(p.size), entry = Number(p.entry_px);
  const short = `${p.market.slice(0, 4)}...${p.market.slice(-4)}`;
  if (p.mode === "practice") {
    const pool = await poolFor(mint);
    const slip = await config<number>("sol.practice_slippage_bps");
    const qd = await sellQuoteUsd(mint, rawOf(size, pool.decimals));
    const px = qd.usd * (1 - slip / 10_000);
    const pnl = pnlUsd("long", entry, px, size);
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, px, pnl]);
    return `closed ${short} (${reason}) at $${px.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
  }
  // the key is read fresh: one switched off or removed since the position opened must not sign
  const acct = await accountWithKey(p.account_id);
  const no = signRefusal(acct);
  if (no) return `close ${short} not possible: ${no}`;
  if (keyState(acct) === "on") return closeSolDirect(p, acct, reason);
  if (!acct?.mandate || !acct.agent_key_enc) return `close ${short} not possible: no vault on this position's account`;
  const c = solClient();
  const mandate = new PublicKey(acct.mandate);
  const [m, held, pool, su] = await Promise.all([c.mandate(mandate), c.vaultTokens(mandate, mint), poolFor(mint), solUsd()]);
  if (!m) return `close ${short} not possible: the vault was not found on chain`;
  const want = rawOf(size, pool.decimals);
  const raw = held < want ? held : want;
  if (raw === 0n) {
    // the user took the tokens out themselves; there is nothing left to sell and no exit price to record
    await q("update positions set closed_at = now() where id = $1", [p.id]);
    return `closed ${short} (${reason}): the tokens are no longer in the vault, so no sale was made`;
  }
  const quote = cpOut(pool.reserveBase, pool.reserveQuote, raw);
  const slippage = await config<number>("sol.max_slippage_bps");
  const agent = solAgentFromSealed(acct.agent_key_enc);
  let signature: string;
  try {
    signature = await c.send([await c.swapTestammIx({ agent: agent.publicKey, mandate, mint, side: SIDE_SELL, amountIn: raw, minOut: minOut(quote, slippage) })], [agent]);
  } catch (e) {
    return `close ${short} rejected: ${(e as Error).message}`;
  }
  const after = await c.mandate(mandate);
  const received = (after?.equity ?? m.equity) - m.equity;
  const f = tokenUsdFromFill(received > 0n ? received : quote, raw, pool.decimals, su);
  const pnl = pnlUsd("long", entry, f.usd, f.tokens);
  await q(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'sell',$4,1,$5,$6,'filled',$7,$8)`,
    [p.strategy_id, acct.id, p.market, f.usd * f.tokens, JSON.stringify({ close: p.id, reason, rawIn: raw.toString(), quoteLamports: quote.toString(), slippageBps: slippage, solUsd: su, solUsdSource: `Hyperliquid SOL mark (${market.network})` }),
      JSON.stringify({ signature, receivedLamports: received.toString(), solPerToken: f.solPerToken }), f.usd, f.tokens],
  );
  if (raw < want) {
    // only part of the position was still in the vault: record the sold part, keep nothing open that cannot be sold
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3, size = $4 where id = $1", [p.id, f.usd, pnl, f.tokens]);
    return `closed ${short} (${reason}): sold the ${f.tokens} tokens still in the vault at $${f.usd.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)} (${signature})`;
  }
  await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, f.usd, pnl]);
  return `closed ${short} (${reason}) at $${f.usd.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)} (${signature})`;
}

/** The current price for any open position, by venue (the engine's stop and target watcher uses it). */
export async function markFor(p: { venue: string; market: string; size: string | number }): Promise<number> {
  if (p.venue === "solana") return solMark(p);
  return (await market.perp(p.market)).mark;
}
