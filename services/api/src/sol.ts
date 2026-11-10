// Connect and manage a user's Solana vault (the mandate program, devnet only). The server makes a fresh
// trading key and keeps it sealed. The user's OWN wallet signs every transaction that opens the vault,
// moves money in or out, changes limits or revokes the key: the API only builds those transactions
// (unsigned, the user pays the fee) and can relay them once signed. The trading key can swap inside
// the user's on-chain limits and nothing else; the user can always withdraw.
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { z } from "zod";
import { one, q, config } from "@tome/db";
import { KeyError, assertDevnet, keyState, liveAccount, newSolAgent, seal, solAccount, solClient, solUsd } from "@tome/executor";
import { cpOut, mandatePda, minOut, vaultPda, type Limits, type MandateState, type Terms } from "@tome/sol";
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
export const ConnectInput = z.object({
  owner: Address,
  depositLamports: Lamports,
  limits: LimitsInput,
  royaltyBps: z.number().int().nonnegative().optional(),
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

/** Where the user's vault stands. `ready` means a live Solana strategy can trade right now; `why` says what is missing. */
export async function solStatus(userId: string) {
  const network = await config<string>("sol.network");
  if (network !== "devnet") return { network, connected: false, ready: false, why: `Solana trading runs on devnet only (sol.network is ${network})` };
  // an imported Solana key (Keys page) comes first: it trades from its own wallet, no vault
  let live: any;
  try { live = await liveAccount(userId, "solana", "devnet"); } catch (e) {
    if (!(e instanceof KeyError)) throw e;
    return { network, connected: true, ready: false, why: e.message };
  }
  if (live && keyState(live) === "on") {
    const key = { id: live.trade_key_id, label: live.key_label, kind: live.key_kind };
    let lamports: number;
    try { lamports = await solClient().conn.getBalance(new PublicKey(live.address)); } catch { return { network, connected: true, ready: false, why: "Solana devnet is not reachable right now", owner: live.address, key }; }
    const reserve = Number(await config<number>("sol.direct_fee_reserve_lamports"));
    return { network, connected: true, ready: lamports > reserve, why: lamports > reserve ? null : "this Solana key holds too little SOL to trade and pay fees", owner: live.address, key, balanceLamports: String(lamports), balanceSol: lamports / 1e9 };
  }
  const a = await row(userId);
  if (!a) return { network, connected: false, ready: false, why: "Import a Solana key in Keys and switch it on before trading live." };
  const c = solClient();
  let m: MandateState | null;
  try { m = await c.mandate(new PublicKey(a.mandate)); } catch { return { network, connected: Boolean(a.mandate_opened_at), ready: false, why: "Solana devnet is not reachable right now", mandate: a.mandate, owner: a.address }; }
  if (!m) return { network, connected: false, pending: true, ready: false, why: "the vault is not open on chain yet: sign the open transaction, then finish", mandate: a.mandate, owner: a.address, agent: a.agent_address };
  const [agentLamports, su, minAgent] = await Promise.all([
    c.conn.getBalance(new PublicKey(a.agent_address)),
    solUsd().catch(() => null),
    config<number>("sol.min_agent_lamports"),
  ]);
  const tokens = await Promise.all(m.limits.mints.map(async (mint) => {
    const [raw, pool] = await Promise.all([c.vaultTokens(new PublicKey(m!.address), new PublicKey(mint)), c.pool(new PublicKey(mint))]);
    return { mint, amountRaw: str(raw), decimals: pool?.decimals ?? null, amount: pool ? Number(raw) / 10 ** pool.decimals : null, tradeable: Boolean(pool) };
  }));
  const confirmed = Boolean(a.mandate_opened_at);
  const expired = m.limits.expiryTs !== 0 && Date.now() / 1000 >= m.limits.expiryTs;
  const why =
    !confirmed ? "finish connecting: the vault is open on chain but not confirmed with tome yet"
    : m.agent !== a.agent_address || m.revoked ? "tome's trading key is revoked on this vault; resume it to trade"
    : m.limits.paused ? "the vault is paused"
    : expired ? "the vault's trading permission has expired"
    : agentLamports < minAgent ? "tome's trading key is out of SOL for network fees"
    : m.equity === 0n ? "the vault holds no SOL"
    : null;
  return {
    network, connected: confirmed, pending: !confirmed, ready: why === null, why, ...view(m, su),
    solUsd: su, solUsdSource: su === null ? null : `Hyperliquid SOL mark (${market.network})`,
    agentLamports, agentCanPayFees: agentLamports >= minAgent, tokens,
  };
}

/** Step 1: a fresh trading key and the unsigned transaction that opens the vault with the user's limits. */
export async function solConnectStart(userId: string, input: z.infer<typeof ConnectInput>) {
  await assertDevnet();
  const c = solClient();
  const existing = await row(userId, input.owner);
  if (existing?.mandate_opened_at && existing.mandate) {
    const m = await c.mandate(new PublicKey(existing.mandate));
    if (m) throw new Error("this wallet already has a tome vault; change its limits, deposit or resume it instead of opening another");
  }
  const [minDeposit, agentFee, perf, interval, feeTo, defRoyalty, maxRoyalty, onchain] = await Promise.all([
    config<number>("sol.min_deposit_lamports"), config<number>("sol.agent_fee_lamports"), config<number>("sol.perf_fee_bps"),
    config<number>("sol.settle_interval_secs"), config<string>("sol.fee_to"), config<number>("royalty.default_bps"), config<number>("royalty.max_bps"), c.config(),
  ]);
  if (input.depositLamports < BigInt(minDeposit)) throw new Error(`the first deposit must be at least ${minDeposit / 1e9} SOL`);
  const royaltyCap = Math.min(maxRoyalty, onchain.maxRoyaltyBps);
  const royaltyBps = input.royaltyBps ?? Math.min(defRoyalty, royaltyCap);
  if (royaltyBps > royaltyCap) throw new Error(`the idea royalty can be at most ${royaltyCap / 100}%`);
  const limits = await toLimits(input.limits);
  const terms: Terms = { perfFeeBps: perf, royaltyBps, settleIntervalSecs: interval };
  const owner = new PublicKey(input.owner);
  const agent = newSolAgent();
  const mandateId = BigInt(Date.now());
  const mandate = mandatePda(owner, mandateId);
  await q(
    `insert into accounts (user_id, venue, network, address, agent_address, agent_key_enc, mandate, mandate_id, mandate_opened_at)
     values ($1,'solana','devnet',$2,$3,$4,$5,$6,null)
     on conflict (user_id, venue, network, address) do update set agent_address = excluded.agent_address, agent_key_enc = excluded.agent_key_enc,
       mandate = excluded.mandate, mandate_id = excluded.mandate_id, mandate_opened_at = null`,
    [userId, input.owner, agent.address, seal(agent.secretKey), mandate.toBase58(), mandateId.toString()],
  );
  const ixs = [
    // SOL for the trading key's network fees; it is the only money that key ever holds
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: new PublicKey(agent.address), lamports: agentFee }),
    await c.openIx({ user: owner, mandateId, agent: new PublicKey(agent.address), feeTo: new PublicKey(feeTo), limits, terms, deposit: input.depositLamports }),
  ];
  const built = await c.unsignedTx(owner, ixs);
  return {
    network: "devnet", ...built, mandate: mandate.toBase58(), vault: vaultPda(mandate).toBase58(), mandateId: mandateId.toString(),
    agent: agent.address, agentFeeLamports: agentFee, depositLamports: str(input.depositLamports), feeTo, terms, limits: limitsOut(limits),
    summary: [
      `Opens your vault with ${Number(input.depositLamports) / 1e9} SOL. Only you can withdraw from it, at any time.`,
      `Lets tome's trading key swap up to ${Number(limits.maxInPerTrade) / 1e9} SOL per trade and ${Number(limits.windowCap) / 1e9} SOL per ${limits.windowSecs} seconds, in ${limits.anyMint ? "any token" : `${limits.mints.length} allowed token(s)`}. It cannot withdraw or send funds.`,
      `Sends ${agentFee / 1e9} SOL to that key for network fees.`,
      `On profit above your previous high: ${perf / 100}% performance fee, and up to ${royaltyBps / 100}% to authors of ideas your trades used.`,
    ],
  };
}

/** Step 2: after the user's wallet sent the open transaction, check the vault on chain and record it. */
export async function solConnectFinish(userId: string, owner: string) {
  await assertDevnet();
  const a = await row(userId, owner);
  if (!a?.mandate) throw new Error("start connecting first");
  const m = await solClient().mandate(new PublicKey(a.mandate));
  if (!m) throw new Error("the vault is not on chain yet; send the signed open transaction, then try again");
  if (m.user !== a.address) throw new Error("this vault belongs to another wallet");
  if (m.revoked || m.agent !== a.agent_address) throw new Error("the vault does not name tome's trading key for this account");
  await q("update accounts set mandate_opened_at = coalesce(mandate_opened_at, now()) where id = $1", [a.id]);
  return solStatus(userId);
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
  z.object({ kind: z.literal("resume") }),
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
      summary = "Removes tome's trading key from your vault. Nothing can trade it until you add a key again. You can still withdraw.";
      break;
    case "resume":
      ix = await c.setAgentIx(owner, mandate, new PublicKey(a.agent_address));
      summary = "Lets tome's trading key trade your vault again, within your limits. It still cannot withdraw.";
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
