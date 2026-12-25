// A user's Solana side. Live trades are mainnet through Jupiter since 2026-12-25 (solMainnetStatus); the rest is
// devnet. Since docs/VAULT.md V2 the server holds no key: a live Solana trade
// is a swap from a key in the user's device vault, prepared here and signed there (services/executor
// sign.ts). This file reports where that stands (solStatus), quotes the pool, and still serves the OWNER'S
// OWN transactions for a mandate vault opened before V2: deposit, withdraw, limits, pause, revoke. Those are
// built unsigned, signed by the owner's wallet and relayed.
//
// What is gone: opening a vault (it sealed a trading key on the server) and "resume" (it named tome's
// trading key, which no longer exists). The mandate trading path is not reachable from the API any more;
// the on-chain program and packages/sol are untouched, and royalties still settle through them.
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { one, q, config } from "@tome/db";
import { KeyError, assertDevnet, jupiterDeps, keyState, liveAccount, noKeyMessage, solAccount, solClient, solUsd } from "@tome/executor";
import { cpOut, minOut, type Limits, type MandateState } from "@tome/sol";
import { market } from "@tome/signals";

const Address = z.string().refine((s) => { try { return new PublicKey(s).toBase58() === s; } catch { return false; } }, "not a Solana address");
const Lamports = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,18}$/)]).transform((v) => BigInt(v));

export const LimitsInput = z.object({
  mints: z.array(Address).max(4).default([]),
  anyMint: z.boolean().default(false),
  maxInPerTradeLamports: Lamports,
  windowCapLamports: Lamports,
  windowSecs: z.number().int().positive().max(30 * 86400),
  maxTradesPerWindow: z.number().int().positive(),
  expiryTs: z.number().int().nonnegative().default(0),
});
const str = (v: bigint) => v.toString();
const limitsOut = (l: Limits) => ({ ...l, maxInPerTrade: str(l.maxInPerTrade), windowCap: str(l.windowCap) });

async function toLimits(i: z.infer<typeof LimitsInput>, paused = false): Promise<Limits> {
  const cap = await config<number>("sol.max_trades_per_window");
  if (i.maxTradesPerWindow > cap) throw new Error(`at most ${cap} trades per window`);
  if (i.maxInPerTradeLamports > i.windowCapLamports) throw new Error("the per-trade limit cannot be above the window limit");
  if (i.expiryTs !== 0 && i.expiryTs * 1000 <= Date.now()) throw new Error("the expiry is in the past");
  const onchain = await solClient().config();
  // every venue the program has configured (on devnet: the test pool)
  const venues = onchain.venues.reduce((mask, v, k) => (v !== PublicKey.default.toBase58() ? mask | (1 << k) : mask), 0);
  return { venues, anyMint: i.anyMint, mints: i.mints, maxInPerTrade: i.maxInPerTradeLamports, windowCap: i.windowCapLamports, windowSecs: i.windowSecs, maxTradesPerWindow: i.maxTradesPerWindow, expiryTs: i.expiryTs, paused };
}

async function row(userId: string, owner?: string) {
  return owner
    ? one<any>("select * from accounts where user_id = $1 and venue = 'solana' and network = 'devnet' and address = $2", [userId, owner])
    : one<any>("select * from accounts where user_id = $1 and venue = 'solana' and network = 'devnet' and address <> 'practice' and mandate is not null order by created_at desc limit 1", [userId]);
}

function view(m: MandateState, su: number | null) {
  return {
    mandate: m.address, vault: m.vault, owner: m.user, agent: m.agent, revoked: m.revoked, paused: m.limits.paused,
    limits: limitsOut(m.limits), terms: m.terms,
    equityLamports: str(m.equity), equitySol: Number(m.equity) / 1e9, equityUsd: su === null ? null : (Number(m.equity) / 1e9) * su,
    windowUsedLamports: str(m.windowUsed), windowTrades: m.windowTrades, trades: str(m.trades),
    depositedLamports: str(m.deposited), withdrawnLamports: str(m.withdrawn),
  };
}

const SOL_MINT = "So11111111111111111111111111111111111111112";

/**
 * Live = mainnet (owner 2026-12-25): live Solana trades go through Jupiter on mainnet from a registered key, signed
 * on the device. `ready` means the kill switch is on, a key is on, and it holds more SOL than the fee reserve.
 * Read only: nothing is sent.
 */
async function solMainnetStatus(userId: string) {
  const network = "mainnet";
  const enabled = (await config<boolean>("sol.mainnet_enabled").catch(() => false)) === true;
  let live: any;
  try { live = await liveAccount(userId, "solana", "mainnet"); } catch (e) {
    if (!(e instanceof KeyError)) throw e;
    return { network, enabled, connected: true, ready: false, why: e.message };
  }
  if (!live || keyState(live) !== "on") return { network, enabled, connected: false, ready: false, why: noKeyMessage("solana") };
  const key = { id: live.trade_key_id, label: live.key_label, kind: live.key_kind, address: live.key_address, location: live.key_location };
  let lamports: bigint;
  try { lamports = await jupiterDeps.balance(String(live.address), SOL_MINT); } catch { return { network, enabled, connected: true, ready: false, why: "Solana is not reachable right now", owner: live.address, key }; }
  const reserve = BigInt(Number(await config<number>("sol.jup_fee_reserve_lamports")));
  const why = !enabled ? "Live trading on Solana is switched off right now. Practice still works." : lamports > reserve ? null : "this Solana key holds too little SOL to trade and pay fees";
  return { network, enabled, connected: true, ready: why === null, why, owner: live.address, key, balanceLamports: String(lamports), balanceSol: Number(lamports) / 1e9 };
}

/** Where the user's vault stands. `ready` means a live Solana strategy can trade right now; `why` says what is missing. */
export async function solStatus(userId: string) {
  const network = await config<string>("sol.network");
  if (network === "mainnet") return solMainnetStatus(userId);
  if (network !== "devnet") return { network, connected: false, ready: false, why: `Solana trading runs on mainnet (sol.network is ${network})` };
  // a registered Solana key trades from its own wallet; the device signs each swap
  let live: any;
  try { live = await liveAccount(userId, "solana", "devnet"); } catch (e) {
    if (!(e instanceof KeyError)) throw e;
    return { network, connected: true, ready: false, why: e.message };
  }
  if (live && keyState(live) === "on") {
    const key = { id: live.trade_key_id, label: live.key_label, kind: live.key_kind, address: live.key_address, location: live.key_location };
    let lamports: number;
    try { lamports = await solClient().conn.getBalance(new PublicKey(live.address)); } catch { return { network, connected: true, ready: false, why: "Solana devnet is not reachable right now", owner: live.address, key }; }
    const reserve = Number(await config<number>("sol.direct_fee_reserve_lamports"));
    return { network, connected: true, ready: lamports > reserve, why: lamports > reserve ? null : "this Solana key holds too little SOL to trade and pay fees", owner: live.address, key, balanceLamports: String(lamports), balanceSol: lamports / 1e9 };
  }
  // a vault from before V2 is shown so its owner can withdraw; nothing can trade it (tome holds no key for it)
  const a = await row(userId);
  if (!a?.mandate_opened_at) return { network, connected: false, ready: false, why: noKeyMessage("solana") };
  const why = `${noKeyMessage("solana")} Your older vault cannot trade any more; you can withdraw from it.`;
  let m: MandateState | null;
  try { m = await solClient().mandate(new PublicKey(a.mandate)); } catch { return { network, connected: false, ready: false, why, mandate: a.mandate, owner: a.address }; }
  if (!m) return { network, connected: false, ready: false, why: noKeyMessage("solana") };
  const su = await solUsd().catch(() => null);
  return { network, connected: false, ready: false, why, legacyVault: true, ...view(m, su), solUsd: su, solUsdSource: su === null ? null : `Hyperliquid SOL mark (${market.network})` };
}

async function opened(userId: string) {
  await assertDevnet();
  const a = await solAccount(userId);
  if (!a) throw new Error("open a Solana vault first");
  const c = solClient();
  const mandate = new PublicKey(a.mandate), owner = new PublicKey(a.address);
  const m = await c.mandate(mandate);
  if (!m) throw new Error("your vault was not found on chain");
  return { a, c, mandate, owner, m };
}

export const TxInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("deposit"), lamports: Lamports }),
  z.object({ kind: z.literal("withdraw"), lamports: Lamports.optional(), all: z.boolean().optional() }),
  z.object({ kind: z.literal("withdraw-token"), mint: Address, amountRaw: Lamports.optional(), all: z.boolean().optional() }),
  z.object({ kind: z.literal("limits"), limits: LimitsInput }),
  z.object({ kind: z.literal("pause"), paused: z.boolean() }),
  z.object({ kind: z.literal("revoke") }),
  z.object({ kind: z.literal("add-mint"), mint: Address }),
]);

/** An unsigned transaction for the user's wallet, plus one plain sentence saying what it does. */
export async function solBuildTx(userId: string, input: z.infer<typeof TxInput>) {
  const { a, c, mandate, owner, m } = await opened(userId);
  let ix, summary: string;
  switch (input.kind) {
    case "deposit":
      ix = await c.depositIx(owner, mandate, input.lamports);
      summary = `Deposits ${Number(input.lamports) / 1e9} SOL into your vault.`;
      break;
    case "withdraw": {
      const lamports = input.all ? m.equity : input.lamports;
      if (!lamports || lamports <= 0n) throw new Error("nothing to withdraw");
      if (lamports > m.equity) throw new Error(`the vault holds ${Number(m.equity) / 1e9} SOL`);
      ix = await c.withdrawSolIx(owner, mandate, lamports);
      summary = `Withdraws ${Number(lamports) / 1e9} SOL from your vault to your wallet.`;
      break;
    }
    case "withdraw-token": {
      const mint = new PublicKey(input.mint);
      const held = await c.vaultTokens(mandate, mint);
      const amount = input.all ? held : input.amountRaw;
      if (!amount || amount <= 0n) throw new Error("nothing to withdraw");
      if (amount > held) throw new Error("the vault holds less of this token than that");
      ix = await c.withdrawTokenIx(owner, mandate, mint, amount);
      summary = `Withdraws ${amount.toString()} units of token ${input.mint} from your vault to your wallet.`;
      break;
    }
    case "limits": {
      const limits = await toLimits(input.limits, m.limits.paused);
      ix = await c.setLimitsIx(owner, mandate, limits);
      summary = `Changes your vault's limits: up to ${Number(limits.maxInPerTrade) / 1e9} SOL per trade and ${Number(limits.windowCap) / 1e9} SOL per ${limits.windowSecs} seconds, in ${limits.anyMint ? "any token" : `${limits.mints.length} allowed token(s)`}.`;
      break;
    }
    case "pause":
      ix = await c.setLimitsIx(owner, mandate, { ...m.limits, paused: input.paused });
      summary = input.paused ? "Pauses trading on your vault. Your funds stay there and you can still withdraw." : "Resumes trading on your vault within your limits.";
      break;
    case "revoke":
      ix = await c.revokeIx(owner, mandate);
      summary = "Removes the old trading key from your vault. You can still withdraw.";
      break;
    case "add-mint":
      ix = await c.addMintIx(owner, mandate, new PublicKey(input.mint));
      summary = `Creates your vault's account for token ${input.mint} (it must be on your allowed list).`;
      break;
  }
  return { kind: input.kind, summary, mandate: a.mandate, ...(await c.unsignedTx(owner, [ix])) };
}

/** Relay a transaction the user signed. Only tome's own kinds of transaction are accepted. */
export async function solSubmit(signedTx: string) {
  await assertDevnet();
  return { signature: await solClient().submitSigned(signedTx) };
}

/** What a buy or sell of a token returns right now through the devnet pool. */
export async function solQuote(mintStr: string, side: "buy" | "sell", amount: bigint) {
  await assertDevnet();
  const pool = await solClient().pool(new PublicKey(mintStr));
  if (!pool) throw new Error("no pool for this token on devnet");
  const slippage = await config<number>("sol.max_slippage_bps");
  const out = side === "buy" ? cpOut(pool.reserveQuote, pool.reserveBase, amount) : cpOut(pool.reserveBase, pool.reserveQuote, amount);
  const su = await solUsd().catch(() => null);
  return {
    mint: mintStr, side, amountIn: str(amount), out: str(out), minOut: str(minOut(out, slippage)), slippageBps: slippage, decimals: pool.decimals,
    spotSolPerToken: pool.spotSolPerToken, spotUsdPerToken: su === null ? null : pool.spotSolPerToken * su,
    solUsd: su, solUsdSource: su === null ? null : `Hyperliquid SOL mark (${market.network})`, venue: "devnet test pool",
  };
}
