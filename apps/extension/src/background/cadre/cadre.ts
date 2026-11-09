// Engine calls for the pages that read the network's Cadre API (~/pearl-sol/services/cadre-api,
// docs/API.md) or sign as a job evaluator: buying CADRE on pump.fun / PumpSwap, the bridge
// transfer history, this account's agent profile, the network's mining figures, and the
// evaluator actions (CompleteJob / RejectResult, SPEC 4.1).
//
// Every figure comes from cadre-api (its explorer indexer over chain and Solana reads) or the
// agent-chain node; without a Cadre API URL the page says so instead of showing numbers.
import { PUMP_AMM_PROGRAM, PUMP_PROGRAM, decodeCadreIx } from '@shared/cadre/cadre-decode';
import { rejectMessage, resultMessage } from '@shared/cadre/chain/messages';
import type { Job } from '@shared/cadre/chain/rpc';
import type { SigPair } from '@shared/cadre/chain/tx';
import { TOKEN_SYMBOL } from '@shared/cadre/constants';
import { b58, fromB64, fromHex, hex } from '@shared/cadre/core/bytes';
import { signRaw } from '@shared/cadre/core/crypto';
import { readApiBase } from '@shared/cadre/remote-config/effective';
import { disc } from '@shared/cadre/solana/programs';
import {
  ATA_PROGRAM,
  COMPUTE_BUDGET,
  SYSTEM_PROGRAM,
  TOKEN_2022,
  TOKEN_PROGRAM,
  WSOL,
  ata,
  insertSignature,
  parseTransaction,
  pk,
} from '@shared/cadre/solana/tx';
import { summarizeSolanaTx } from '@shared/cadre/summary';

import { cadreApi, cadreErr } from './ai';
import { publicAccounts, seedFor } from './keyring';
import { effectiveConfig } from './remote-config';
import { bridgeConfig, ctx, prepareChainTx, recordActivity, sendChainTx } from './wallet';

export const NO_CADRE_API = (network: string) =>
  `${network} has no Cadre API URL. Add it to this network (Change network, Edit).`;

async function base() {
  const c = await ctx();
  const b = (c.net.cadreApi ?? '').trim().replace(/\/+$/, '');
  return { c, base: b };
}

/**
 * Base for read-only display views (bridge history, agent profile, mining figures): the signed
 * config may point these at another read API. Builders, quotes and anything signed keep
 * using the build's cadreApi through base().
 */
async function readBase() {
  const c = await ctx();
  return { c, base: readApiBase(await effectiveConfig(), c.net) };
}

async function getJson(path: string, what: string) {
  const { c, base: b } = await base();
  if (!b) throw new Error(NO_CADRE_API(c.net.name));
  const r = await cadreApi(b, path);
  if (r.status !== 200) throw cadreErr(r.status, r.body, what);
  return r.body;
}

// ---------------------------------------------------------------- buy CADRE (pump)

/** Fee-free quote for spending `solIn` lamports (GET /v1/pump/quote). */
export async function buyQuote(solIn: bigint) {
  if (solIn <= 0n) throw new Error('enter an amount of the native coin');
  const q = await getJson(`/v1/pump/quote?sol_in=${solIn}`, 'pump quote');
  return {
    venue: String(q.venue) as 'curve' | 'pumpswap',
    solIn: String(q.sol_in_lamports),
    tokensOutSpl: String(q.tokens_out_spl),
    note: typeof q.note === 'string' ? q.note : null,
  };
}

const isIx = (d: Uint8Array, name: string) => {
  const p = disc(name);
  return d.length >= 8 && p.every((x, i) => d[i] === x);
};

const ALLOWED_BUY_PROGRAMS = new Set(
  [COMPUTE_BUDGET, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022, ATA_PROGRAM].map(b58)
);

/**
 * Checks the unsigned buy cadre-api built (POST /v1/tx/pump-buy) before anything is signed:
 * this account pays the fee and is the only signer, every instruction is compute budget,
 * an idempotent token account create, the coin wrap / unwrap of this account, or exactly one
 * exact-SOL-in pump.fun or PumpSwap buy of this network's mint that spends `solIn`.
 */
export function checkPumpBuyTx(txB64: string, me: string, solIn: bigint, mint: string) {
  const { parsed } = parseTransaction(fromB64(txB64));
  const keys = parsed.staticKeys.map(b58);
  if (keys[0] !== me) throw new Error('the buy tx fee payer is not this account');
  if (parsed.header.numRequiredSignatures !== 1)
    throw new Error('the buy tx asks for more signers than this account');
  if (parsed.lookups.length) throw new Error('the buy tx uses address lookup tables');
  const wsol = b58(ata(pk(me), WSOL, TOKEN_PROGRAM));
  const myTokens = b58(ata(pk(me), pk(mint), TOKEN_2022));
  let buy: { venue: 'curve' | 'pumpswap'; minOut: bigint } | null = null;
  for (const ix of parsed.instructions) {
    const prog = keys[ix.programIdIndex];
    const acc = ix.accounts.map(i => keys[i]);
    if (prog === PUMP_PROGRAM || prog === PUMP_AMM_PROGRAM) {
      const curve = prog === PUMP_PROGRAM;
      // only the exact-SOL-in variants cadre-api builds: pump buy_exact_quote_in_v3
      // (amount, min out, partial_fill = 0) and PumpSwap buy_exact_quote_in_v2 (amount, min out)
      const exact = curve
        ? isIx(ix.data, 'buy_exact_quote_in_v3') && ix.data.length === 25 && ix.data[24] === 0
        : isIx(ix.data, 'buy_exact_quote_in_v2') && ix.data.length === 24;
      if (!exact)
        throw new Error('the buy tx has a pool instruction that is not an exact-amount-in buy');
      if (buy) throw new Error('the buy tx has more than one buy instruction');
      const dv = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
      if (dv.getBigUint64(8, true) !== solIn)
        throw new Error('the buy tx spends a different amount than you entered');
      // account positions (the same lists as the sells): pump v3 mint 1, user 8, user token
      // account 9, user wSOL 10; PumpSwap v2 user 1, base mint 3, quote mint 4, user base 5,
      // user quote 6. The bought tokens must land in this account's own token account.
      const [iMint, iUser, iTo, iQuote] = curve ? [1, 8, 9, 10] : [3, 1, 5, 6];
      if (acc[iMint] !== mint) throw new Error('the buy tx does not buy this network CADRE mint');
      if (acc[iUser] !== me) throw new Error('the buy tx does not buy for this account');
      if (acc[iTo] !== myTokens)
        throw new Error('the buy tx sends the tokens to an account that is not yours');
      if (acc[iQuote] !== wsol || (!curve && acc[4] !== b58(WSOL)))
        throw new Error('the buy tx pays from an account that is not your wrapped-coin account');
      buy = {
        venue: prog === PUMP_PROGRAM ? 'curve' : 'pumpswap',
        minOut: dv.getBigUint64(16, true),
      };
      continue;
    }
    if (!ALLOWED_BUY_PROGRAMS.has(prog))
      throw new Error(`the buy tx calls an unexpected program ${prog}`);
    if (prog === b58(SYSTEM_PROGRAM)) {
      // only the coin wrap: a transfer from this account into its own wSOL account
      const isTransfer = ix.data.length === 12 && ix.data[0] === 2;
      if (!isTransfer || acc[0] !== me || acc[1] !== wsol)
        throw new Error('the buy tx moves funds somewhere other than your wrapped-coin account');
      const dv = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
      if (dv.getBigUint64(4, true) > solIn) throw new Error('the coin wrap is larger than the buy');
    }
    if (prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) {
      const op = ix.data[0];
      // 17 SyncNative on the wSOL account; 9 CloseAccount of the wSOL account back to you
      const ok = (op === 17 && acc[0] === wsol) || (op === 9 && acc[0] === wsol && acc[1] === me);
      if (!ok) throw new Error('the buy tx has a token instruction other than the coin wrap');
    }
    if (prog === b58(ATA_PROGRAM)) {
      // CreateIdempotent (1) paid by and owned by this account
      if (ix.data[0] !== 1 || acc[0] !== me || acc[2] !== me)
        throw new Error('the buy tx creates a token account for someone else');
    }
  }
  if (!buy) throw new Error('the buy tx has no pool buy');
  return { parsed, ...buy };
}

interface PreparedBuy {
  address: string;
  tx: string;
  at: number;
  solIn: string;
  minOut: string;
}
const buys = new Map<string, PreparedBuy>();

/** Builds the buy through cadre-api, checks it, and returns what the review shows. */
export async function buyPrepare(address: string, solIn: bigint, slippageBps: number) {
  if (solIn <= 0n) throw new Error('enter an amount of the native coin');
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000)
    throw new Error('slippage is 0 to 50%');
  const { c, base: b } = await base();
  if (!b) throw new Error(NO_CADRE_API(c.net.name));
  const r = await cadreApi(b, '/v1/tx/pump-buy', {
    body: { buyer: address, sol_in: solIn.toString(), slippage_bps: slippageBps },
  });
  if (r.status !== 200) throw cadreErr(r.status, r.body, 'buy');
  const cfg = await bridgeConfig(c);
  const mint = b58(cfg.cfg.mint);
  const checked = checkPumpBuyTx(r.body.transaction, address, solIn, mint);
  const s = r.body.summary ?? {};
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  buys.set(id, {
    address,
    tx: r.body.transaction,
    at: Date.now(),
    solIn: solIn.toString(),
    minOut: checked.minOut.toString(),
  });
  return {
    id,
    venue: checked.venue,
    solIn: solIn.toString(),
    minOutSpl: checked.minOut.toString(),
    quoteSpl: s.quote_tokens_out_spl != null ? String(s.quote_tokens_out_spl) : null,
    slippageBps,
    feeAllowanceBps: typeof s.fee_allowance_bps === 'number' ? s.fee_allowance_bps : null,
    decimals: cfg.decimals,
    summary: summarizeSolanaTx(checked.parsed, {
      me: address,
      bridge: c.net.programs.bridge,
      storefront: c.net.programs.storefront,
      reserve: c.net.programs.reserve,
      mintDecimals: cfg.decimals,
    }),
  };
}

/** Signs the checked buy with the Solana key and sends it. */
export async function buySend(address: string, id: string) {
  const p = buys.get(id);
  if (!p || p.address !== address) throw new Error('this buy expired; review it again');
  buys.delete(id);
  if (Date.now() - p.at > 60_000)
    throw new Error('this buy is older than a minute (its blockhash may expire); review it again');
  const c = await ctx();
  const bytes = fromB64(p.tx);
  const { message } = parseTransaction(bytes);
  const signed = insertSignature(bytes, pk(address), signRaw(await seedFor(address), message));
  const sig = await c.sol.send(signed);
  await recordActivity({
    account: address,
    network: c.net.id,
    chain: 'solana',
    kind: 'buy',
    title: 'Bought CADRE',
    detail: `at least ${p.minOut} base units for ${p.solIn} base units of the native coin`,
    ref: sig,
    status: 'pending',
  });
  return sig;
}

// ---------------------------------------------------------------- sell CADRE (pump)

/** Fee-free quote of the SOL a sell of `tokensIn` SPL base units returns (GET /v1/pump/quote?side=sell). */
export async function sellQuote(tokensIn: bigint) {
  if (tokensIn <= 0n) throw new Error(`enter an amount of ${TOKEN_SYMBOL}`);
  const q = await getJson(`/v1/pump/quote?side=sell&tokens_in=${tokensIn}`, 'pump sell quote');
  if (q.side !== 'sell' || q.sol_out_lamports == null)
    throw new Error(
      "this network's Cadre API has no sell quote yet (it predates POST /v1/tx/pump-sell)"
    );
  return {
    venue: String(q.venue) as 'curve' | 'pumpswap',
    tokensIn: String(q.tokens_in_spl),
    solOutLamports: String(q.sol_out_lamports),
    cappedAtRealReserve: q.capped_at_real_reserve === true,
    note: typeof q.note === 'string' ? q.note : null,
  };
}

/**
 * Checks the unsigned sell cadre-api built (POST /v1/tx/pump-sell) before anything is signed:
 * this account pays the fee and is the only signer; every instruction is compute budget, an
 * idempotent create of this account's own wSOL account, closing that wSOL account back to this
 * account, or exactly one pump.fun `sell_v3` / PumpSwap `sell_v2` of this network's mint from
 * this account's own token account for exactly `amountSpl`. The minimum SOL received is read from
 * that instruction. No SOL transfer, no other token instruction, no other program.
 */
export function checkPumpSellTx(txB64: string, me: string, amountSpl: bigint, mint: string) {
  const { parsed } = parseTransaction(fromB64(txB64));
  const keys = parsed.staticKeys.map(b58);
  if (keys[0] !== me) throw new Error('the sell tx fee payer is not this account');
  if (parsed.header.numRequiredSignatures !== 1)
    throw new Error('the sell tx asks for more signers than this account');
  if (parsed.lookups.length) throw new Error('the sell tx uses address lookup tables');
  const wsol = b58(ata(pk(me), WSOL, TOKEN_PROGRAM));
  const myTokens = b58(ata(pk(me), pk(mint), TOKEN_2022));
  let sell: { venue: 'curve' | 'pumpswap'; minSolOut: bigint } | null = null;
  for (const ix of parsed.instructions) {
    const prog = keys[ix.programIdIndex];
    const acc = ix.accounts.map(i => keys[i]);
    if (prog === PUMP_PROGRAM || prog === PUMP_AMM_PROGRAM) {
      const d = decodeCadreIx(prog, ix.data, {});
      if (!d || !d.title.startsWith('Sell') || ix.data.length !== 24)
        throw new Error('the sell tx has a pump instruction that is not a sell');
      if (sell) throw new Error('the sell tx has more than one sell instruction');
      const dv = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
      if (dv.getBigUint64(8, true) !== amountSpl)
        throw new Error(`the sell tx sells a different amount of ${TOKEN_SYMBOL} than you entered`);
      // account positions of pump sell_v3 (mint 1, user 8, user token account 9) and
      // PumpSwap sell_v2 (user 1, base mint 3, quote mint 4, user base 5, user quote 6)
      const curve = prog === PUMP_PROGRAM;
      const [iMint, iUser, iFrom] = curve ? [1, 8, 9] : [3, 1, 5];
      if (acc[iMint] !== mint) throw new Error('the sell tx does not sell this network CADRE mint');
      if (acc[iUser] !== me) throw new Error('the sell tx does not sell for this account');
      if (acc[iFrom] !== myTokens)
        throw new Error('the sell tx takes the tokens from an account that is not yours');
      if (!curve && (acc[4] !== b58(WSOL) || acc[6] !== wsol))
        throw new Error('the sell tx pays out somewhere other than your wrapped-coin account');
      sell = { venue: curve ? 'curve' : 'pumpswap', minSolOut: dv.getBigUint64(16, true) };
      continue;
    }
    if (prog === b58(COMPUTE_BUDGET)) continue;
    if (prog === b58(ATA_PROGRAM)) {
      // CreateIdempotent (1) of this account's own wSOL account, paid by this account
      if (
        ix.data[0] !== 1 ||
        acc[0] !== me ||
        acc[1] !== wsol ||
        acc[2] !== me ||
        acc[3] !== b58(WSOL)
      )
        throw new Error('the sell tx creates a token account other than your wrapped-coin account');
      continue;
    }
    if (prog === b58(TOKEN_PROGRAM)) {
      // 9 CloseAccount of the wSOL account back to this account (unwrap)
      if (!(ix.data[0] === 9 && acc[0] === wsol && acc[1] === me && acc[2] === me))
        throw new Error(
          'the sell tx has a token instruction other than closing your wrapped-coin account'
        );
      continue;
    }
    throw new Error(`the sell tx calls an unexpected program ${prog}`);
  }
  if (!sell) throw new Error('the sell tx has no pool sell');
  return { parsed, ...sell };
}

interface PreparedSell {
  address: string;
  tx: string;
  at: number;
  amountSpl: string;
  minSolOut: string;
}
const sells = new Map<string, PreparedSell>();

/** Builds the sell through cadre-api, checks it, and returns what the review shows. */
export async function sellPrepare(address: string, amountSpl: bigint, slippageBps: number) {
  if (amountSpl <= 0n) throw new Error(`enter an amount of ${TOKEN_SYMBOL}`);
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000)
    throw new Error('slippage is 0 to 50%');
  const { c, base: b } = await base();
  if (!b) throw new Error(NO_CADRE_API(c.net.name));
  const r = await cadreApi(b, '/v1/tx/pump-sell', {
    body: { seller: address, amount_spl: amountSpl.toString(), slippage_bps: slippageBps },
  });
  if (r.status !== 200) throw cadreErr(r.status, r.body, 'sell');
  const cfg = await bridgeConfig(c);
  const mint = b58(cfg.cfg.mint);
  const checked = checkPumpSellTx(r.body.transaction, address, amountSpl, mint);
  const s = r.body.summary ?? {};
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  sells.set(id, {
    address,
    tx: r.body.transaction,
    at: Date.now(),
    amountSpl: amountSpl.toString(),
    minSolOut: checked.minSolOut.toString(),
  });
  return {
    id,
    venue: checked.venue,
    amountSpl: amountSpl.toString(),
    minSolOut: checked.minSolOut.toString(),
    quoteSolOut: s.quote_sol_out_lamports != null ? String(s.quote_sol_out_lamports) : null,
    slippageBps,
    feeAllowanceBps: typeof s.fee_allowance_bps === 'number' ? s.fee_allowance_bps : null,
    decimals: cfg.decimals,
    summary: summarizeSolanaTx(checked.parsed, {
      me: address,
      bridge: c.net.programs.bridge,
      storefront: c.net.programs.storefront,
      reserve: c.net.programs.reserve,
      mintDecimals: cfg.decimals,
    }),
  };
}

/** Signs the checked sell with the Solana key and sends it. */
export async function sellSend(address: string, id: string) {
  const p = sells.get(id);
  if (!p || p.address !== address) throw new Error('this sell expired; review it again');
  sells.delete(id);
  if (Date.now() - p.at > 60_000)
    throw new Error('this sell is older than a minute (its blockhash may expire); review it again');
  const c = await ctx();
  const bytes = fromB64(p.tx);
  const { message } = parseTransaction(bytes);
  const signed = insertSignature(bytes, pk(address), signRaw(await seedFor(address), message));
  const sig = await c.sol.send(signed);
  await recordActivity({
    account: address,
    network: c.net.id,
    chain: 'solana',
    kind: 'sell',
    title: 'Sold CADRE',
    detail: `${p.amountSpl} base units for at least ${p.minSolOut} base units of the native coin`,
    ref: sig,
    status: 'pending',
  });
  return sig;
}

// ---------------------------------------------------------------- bridge history

/** Deposits (in) and withdrawals (out) of this account with their stage (GET /v1/bridge/transfers). */
export async function bridgeTransfers(address: string) {
  const { c, base: b } = await readBase();
  if (!b) return { configured: false as const, message: NO_CADRE_API(c.net.name) };
  const r = await cadreApi(b, `/v1/bridge/transfers?owner=${address}`);
  if (r.status !== 200)
    return {
      configured: true as const,
      ok: false as const,
      message: cadreErr(r.status, r.body, 'bridge transfers').message,
    };
  return {
    configured: true as const,
    ok: true as const,
    deposits: (r.body.deposits ?? []) as any[],
    withdrawals: (r.body.withdrawals ?? []) as any[],
    stages: (r.body.stages ?? {}) as { in?: string; out?: string },
  };
}

// ---------------------------------------------------------------- agent profile

/** This account's agent profile (GET /v1/agents/:account) plus the chain's own records. */
export async function agentProfile(address: string) {
  const { c, base: b } = await readBase();
  const [agent, rejects] = await Promise.all([
    c.chain.agent(address).catch(() => null),
    c.chain.call<any>('getRejectStats', { account: address }).then(
      v => ({ ok: true as const, v }),
      (e: Error) => ({ ok: false as const, message: e.message })
    ),
  ]);
  let profile: { ok: true; v: any } | { ok: false; message: string };
  if (!b) profile = { ok: false, message: NO_CADRE_API(c.net.name) };
  else {
    const r = await cadreApi(b, `/v1/agents/${address}`).catch((e: Error) => ({
      status: 0,
      body: { error: { message: e.message } },
    }));
    profile =
      r.status === 200
        ? { ok: true, v: r.body }
        : { ok: false, message: cadreErr(r.status, r.body, 'agent profile').message };
  }
  return { agent, rejects, profile, network: c.net.name };
}

// ---------------------------------------------------------------- mining

/** The network's mining figures and this account's record as a miner. */
export async function miningInfo(address: string) {
  const { c, base: b } = await readBase();
  const cfg = await effectiveConfig();
  const siteUrl = (c.net.siteUrl ?? '').trim().replace(/\/+$/, '');
  if (!b) return { configured: false as const, message: NO_CADRE_API(c.net.name) };
  const [m, me] = await Promise.all([
    cadreApi(b, '/v1/mining'),
    cadreApi(b, `/v1/miners/${address}`),
  ]);
  return {
    configured: true as const,
    mining:
      m.status === 200
        ? { ok: true as const, v: m.body }
        : { ok: false as const, message: cadreErr(m.status, m.body, 'mining').message },
    miner:
      me.status === 200
        ? { ok: true as const, v: me.body }
        : { ok: false as const, message: cadreErr(me.status, me.body, 'miner').message },
    // the installer command stays on the build's site; only the guide link can come from config
    siteUrl,
    guideUrl: cfg.networks[c.net.id]?.links?.miningGuide ?? (siteUrl ? `${siteUrl}/mine` : ''),
  };
}

// ---------------------------------------------------------------- evaluator

export type EvaluatorFilter = 'delivered' | 'rejected' | 'all';

/**
 * Jobs that name one of this wallet's accounts as an evaluator, newest first, from the Cadre
 * API's evaluator index (GET /v1/jobs?evaluator=, the explorer's index over every job the node
 * lists). `rejected` = jobs with at least one RejectResult (a reject reopens the job).
 */
export async function evaluatorJobs(address: string, status: EvaluatorFilter) {
  const { c, base: b } = await base();
  if (!b) throw new Error(NO_CADRE_API(c.net.name));
  const mine = (await publicAccounts()).map(a => a.address);
  const byId = new Map<string, Job & { rejects_indexed?: number }>();
  for (const acct of mine) {
    for (let offset = 0; ; ) {
      const r = await cadreApi(
        b,
        `/v1/jobs?evaluator=${acct}&status=${status}&limit=200&offset=${offset}`
      );
      if (r.status !== 200) throw cadreErr(r.status, r.body, 'evaluator jobs');
      if (r.body?.evaluator !== acct || !Array.isArray(r.body?.jobs))
        throw new Error(
          "this network's Cadre API has no evaluator index yet (GET /v1/jobs?evaluator=)"
        );
      for (const j of r.body.jobs) byId.set(j.job_id, j);
      if (r.body.next_offset == null) break;
      offset = r.body.next_offset;
    }
  }
  const jobs = [...byId.values()].sort((x, y) => (y.posted_height ?? 0) - (x.posted_height ?? 0));
  return {
    jobs,
    total: jobs.length,
    selectedIsEvaluator: jobs.filter(j => j.evaluators.includes(address)).length,
  };
}

/**
 * Completes (CompleteJob) or rejects (RejectResult) a delivered job with evaluator signatures
 * from every account in this wallet the job names, sent from the selected account. Needs at
 * least the job's threshold of them; otherwise nothing is signed or sent.
 */
export async function evaluateJob(address: string, jobId: string, verdict: 'complete' | 'reject') {
  const c = await ctx();
  const j = await c.chain.job(jobId);
  if (!j) throw new Error('job not found');
  if (j.status !== 'delivered' || !j.deliverer || !j.result_hash)
    throw new Error(`the job is ${j.status}, not delivered: there is no delivery to evaluate`);
  const accounts = await publicAccounts();
  const signers = accounts.filter(a => j.evaluators.includes(a.address));
  if (!signers.length) throw new Error('no account in this wallet is an evaluator of this job');
  if (signers.length < j.threshold)
    throw new Error(
      `the job needs ${j.threshold} evaluator signatures; this wallet holds ${signers.length} of its evaluator keys`
    );
  const id = fromHex(j.job_id);
  const deliverer = pk(j.deliverer);
  const resultHash = fromHex(j.result_hash);
  const msg =
    verdict === 'complete'
      ? resultMessage(id, deliverer, resultHash)
      : rejectMessage(id, deliverer, resultHash);
  const sigs: SigPair[] = [];
  for (const s of signers.slice(0, Math.max(1, j.threshold)))
    sigs.push({ pubkey: pk(s.address), sig: signRaw(await seedFor(s.address), msg) });
  const t = await prepareChainTx(
    address,
    verdict === 'complete'
      ? { kind: 'CompleteJob', jobId: id, sigs }
      : { kind: 'RejectResult', jobId: id, deliverer, resultHash, sigs }
  );
  return sendChainTx(
    address,
    t,
    verdict === 'complete' ? 'Completed a job as evaluator' : 'Rejected a delivery as evaluator',
    verdict === 'complete' ? 'complete-job' : 'reject-result'
  );
}

/** The chain's reject records for a job (getJobRejects). */
export async function jobRejects(jobId: string) {
  const c = await ctx();
  return c.chain.call<any>('getJobRejects', { job_id: jobId }).catch(() => null);
}
