// Chain operations for the selected account: balances, sends, bridge in/out with
// pending tracking, agents, jobs, mining rewards.
import {
  ContractFeeParams,
  contractActivity,
  contractFeeFor,
  contractFeeParams,
  isContractKind,
} from '@shared/cadre/chain/contracts';
import { dmActivity, isDmKind, socialFeeFloor } from '@shared/cadre/chain/dm';
import { jobHeaderProblem } from '@shared/cadre/chain/job';
import { AccountTx, ChainRpc } from '@shared/cadre/chain/rpc';
import { TxBody, UnsignedTx, decodeEither, signTx, signingBytes } from '@shared/cadre/chain/tx';
import { activityStatus, needsRefresh } from '@shared/cadre/chain/txstatus';
import { BLOB_URI, SPL_DECIMALS, SPL_TO_NATIVE } from '@shared/cadre/constants';
import {
  b58,
  b64,
  chainAddressError,
  fromB64,
  fromHex,
  hex,
  isSolanaAddress,
  key32,
  utf8,
} from '@shared/cadre/core/bytes';
import { blake3, blake3Keyed, pubkeyOf } from '@shared/cadre/core/crypto';
import { normalizeToBase58 } from '@shared/cadre/core/cx-address';
import {
  MarketContractContext,
  decodeMarketCall,
  fetchMarketInfo,
} from '@shared/cadre/market-decode';
import { Network } from '@shared/cadre/networks';
import {
  BridgeConfig,
  bridgeConfigPda,
  bridgeDepositIx,
  createAtaIdempotent,
  decodeBridgeConfig,
  mintDecimals,
  processedPda,
  systemTransfer,
  tokenAccountAmount,
  transferChecked,
} from '@shared/cadre/solana/programs';
import { SolanaRpc } from '@shared/cadre/solana/rpc';
import { Instruction, ata, buildSigned, pk } from '@shared/cadre/solana/tx';
import type { ActivityItem, Balances, PendingTransfer } from '@shared/cadre/types';

import { seedFor } from './keyring';
import { activeNetwork, getLocal, setLocal } from './store';

const rid = () => hex(crypto.getRandomValues(new Uint8Array(8)));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function ctx() {
  const net = await activeNetwork();
  return {
    net,
    sol: new SolanaRpc(net.solanaRpc),
    chain: new ChainRpc(net.chainRpc),
    bridge: pk(net.programs.bridge),
    storefront: pk(net.programs.storefront),
  };
}
type Ctx = Awaited<ReturnType<typeof ctx>>;

// ---------------------------------------------------------------- activity

export async function recordActivity(a: Omit<ActivityItem, 'id' | 'at'> & { id?: string }) {
  const list = (await getLocal('activity')) ?? [];
  const item: ActivityItem = { id: a.id ?? rid(), at: Date.now(), ...a };
  list.unshift(item);
  await setLocal({ activity: list.slice(0, 300) });
  return item;
}
async function patchActivity(ref: string, patch: Partial<ActivityItem>) {
  const list = (await getLocal('activity')) ?? [];
  const it = list.find(x => x.ref === ref);
  if (it) {
    Object.assign(it, patch);
    await setLocal({ activity: list });
  }
}

export interface ChainActivity {
  txs: (AccountTx & { summary: string; amount?: string; counterparty?: string })[];
  next: string | null;
  tipHeight: number;
  finalizedHeight: number;
  finalityK: number;
}

/** One line per agent-chain tx from getAccountTxs, decoded locally. */
/**
 * One line per agent-chain tx from getAccountTxs, decoded locally. `flow` is how
 * the tx moved this account's balance: in, out, or none (e.g. a storefront order
 * unlock, whose tokens go straight into the job escrow and the mining pool).
 */
export function describeChainTx(t: { tx: string; kind: string; role: string }, me: string) {
  interface D {
    summary: string;
    amount?: string;
    counterparty?: string;
    flow: 'in' | 'out' | 'none';
  }
  try {
    const { tx } = decodeEither(fromB64(t.tx));
    const b = tx.body;
    switch (b.kind) {
      case 'Transfer':
        if (b58(tx.from) === me && b58(b.to) === me)
          return { summary: 'Sent to self', amount: b.amount.toString(), flow: 'none' } as D;
        return (
          t.role === 'recipient'
            ? {
                summary: 'Received',
                amount: b.amount.toString(),
                counterparty: b58(tx.from),
                flow: 'in',
              }
            : { summary: 'Sent', amount: b.amount.toString(), counterparty: b58(b.to), flow: 'out' }
        ) as D;
      case 'BridgeLock':
        return {
          summary: 'Bridged to Native',
          amount: b.amount.toString(),
          counterparty: b58(b.solanaRecipient),
          flow: 'out',
        } as D;
      case 'BridgeUnlock':
        if (b.jobOrder)
          return {
            summary: 'Storefront order (job)',
            amount: (b.amountSpl * SPL_TO_NATIVE).toString(),
            flow: 'none',
          } as D;
        return {
          summary: 'Bridged in from Native',
          amount: (b.amountSpl * SPL_TO_NATIVE).toString(),
          counterparty: b58(b.recipient) === me ? undefined : b58(b.recipient),
          flow: b58(b.recipient) === me ? 'in' : 'none',
        } as D;
      case 'RegisterAgent':
        return { summary: `Registered agent ${b.name}`, flow: 'none' } as D;
      case 'PostJob':
        return {
          summary: 'Posted a job',
          amount: (b.workerPay + b.protocolFee).toString(),
          flow: 'out',
        } as D;
      case 'SubmitResult':
        return { summary: 'Submitted a result', flow: 'none' } as D;
      case 'CompleteJob':
        return { summary: 'Completed a job', flow: 'none' } as D;
      case 'ExpireJob':
        return { summary: 'Expired a job', flow: 'none' } as D;
      case 'SetRoute':
        return {
          summary: `Set payout lien (${(b.routeBps / 100).toFixed(2)}%)`,
          counterparty: b58(b.solanaRecipient),
          flow: 'none',
        } as D;
      case 'ClearRoute':
        return {
          summary: b58(b.account) === me ? 'Payout lien cleared' : 'Cleared a payout lien',
          flow: 'none',
        } as D;
      case 'SendMessage':
      case 'ReclaimMessage':
      case 'SetConsent':
      case 'ChannelConfig':
      case 'ChannelMember':
      case 'ChannelKey':
        return dmActivity(b, tx.from, me) as D;
      default: {
        const ca = contractActivity(tx, me);
        return (ca ?? { summary: t.kind, flow: 'none' }) as D;
      }
    }
  } catch {
    return { summary: t.kind, flow: 'none' as const };
  }
}

export async function chainActivity(
  address: string,
  before?: string | null,
  limit = 25
): Promise<ChainActivity> {
  const c = await ctx();
  const [r, info] = await Promise.all([
    c.chain.accountTxs(address, limit, before),
    c.chain.chainInfo(),
  ]);
  return {
    txs: r.txs.map(t => ({ ...t, ...describeChainTx(t, address) })),
    next: r.next,
    tipHeight: r.tip_height,
    finalizedHeight: r.finalized_height,
    finalityK: info.finality_k,
  };
}

export async function activity(account: string) {
  const { net, sol, chain } = await ctx();
  const local = ((await getLocal('activity')) ?? []).filter(
    a => a.account === account && a.network === net.id
  );
  // reconcile pending local Solana items
  const pend = local.filter(a => a.chain === 'solana' && a.status === 'pending');
  if (pend.length) {
    try {
      const st = await sol.statuses(pend.map(p => p.ref));
      for (let i = 0; i < pend.length; i++) {
        const s = st[i];
        if (s?.err)
          await patchActivity(pend[i].ref, { status: 'failed', error: JSON.stringify(s.err) });
        else if (s && s.confirmationStatus !== 'processed')
          await patchActivity(pend[i].ref, { status: 'confirmed' });
      }
    } catch {
      /* offline */
    }
  }
  const chainPend = local.filter(a => needsRefresh(a));
  const info = chainPend.length ? await chain.chainInfo().catch(() => null) : null;
  for (const p of chainPend) {
    try {
      const t = await chain.tx(p.ref);
      const st = activityStatus(t, info);
      if (st && (st.status !== p.status || st.detail !== p.detail)) await patchActivity(p.ref, st);
      else if (!t && p.status === 'pending' && Date.now() - p.at > 15 * 60_000)
        await patchActivity(p.ref, { status: 'failed', error: 'dropped from the mempool' });
    } catch {
      /* offline */
    }
  }
  let onchain: { signature: string; slot: number; err: unknown; blockTime: number | null }[] = [];
  let solanaError: string | undefined;
  try {
    onchain = await sol.signatures(account, 15);
  } catch (e) {
    solanaError = errMsg(e);
  }
  let chainTxs: ChainActivity | null = null;
  let chainError: string | undefined;
  try {
    chainTxs = await chainActivity(account);
  } catch (e) {
    chainError = errMsg(e);
  }
  const fresh = ((await getLocal('activity')) ?? []).filter(
    a => a.account === account && a.network === net.id
  );
  const known = new Set(fresh.map(a => a.ref));
  const extra: ActivityItem[] = onchain
    .filter(s => !known.has(s.signature))
    .map(s => ({
      id: s.signature,
      account,
      network: net.id,
      chain: 'solana',
      kind: 'solana',
      title: 'Native transaction',
      ref: s.signature,
      status: s.err ? 'failed' : 'confirmed',
      at: (s.blockTime ?? 0) * 1000,
    }));
  return {
    items: [...fresh, ...extra].sort((a, b) => b.at - a.at).slice(0, 60),
    solanaError,
    chain: chainTxs,
    chainError,
  };
}

// ---------------------------------------------------------------- blobs (job data, results)

/** PSD1 job data blob (docs/RPC.md "Blobs"): "PSD1" || m || n || k (u32 LE) || A (m*k i8) || B (k*n i8). */
export async function jobResult(jobId: string) {
  const c = await ctx();
  const j = await c.chain.job(jobId);
  if (!j) throw new Error('job not found');
  if (!j.result_uri) return { available: false as const, reason: 'no result submitted yet' };
  if (!BLOB_URI.test(j.result_uri))
    return {
      available: false as const,
      reason: `result is at ${j.result_uri} (not in the chain blob store)`,
    };
  const id = j.result_uri.slice(5).toLowerCase();
  const r = await c.chain.getBlob(id);
  if (!r)
    return {
      available: false as const,
      reason: 'this node does not hold the result yet; it is fetching it, retry shortly',
    };
  const data = fromB64(r.data);
  const idOk = hex(blake3(data)) === id;
  const sizeOk = data.length === j.m * j.n * 4;
  const resultHash = hex(blake3Keyed(fromHex(j.job_key), data));
  const preview: number[] = [];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i + 4 <= data.length && preview.length < 16; i += 4)
    preview.push(dv.getInt32(i, true));
  return {
    available: true as const,
    size: data.length,
    idOk,
    sizeOk,
    resultHash,
    hashOk: !!j.result_hash && resultHash === j.result_hash,
    expected: j.result_hash,
    preview,
    dataB64: r.data,
  };
}

// ---------------------------------------------------------------- bridge config / balances

const bridgeCache = new Map<
  string,
  { at: number; cfg: BridgeConfig; decimals: number; raw: Uint8Array }
>();

export async function bridgeConfig(
  c: Ctx,
  fresh = false
): Promise<{ cfg: BridgeConfig; decimals: number; raw: Uint8Array }> {
  const key = `${c.net.id}:${c.net.solanaRpc}:${c.net.programs.bridge}`;
  const hit = bridgeCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 20_000) return hit;
  const acc = await c.sol.account(bridgeConfigPda(c.bridge));
  if (!acc)
    throw new Error(`bridge not initialized at ${c.net.programs.bridge} on ${c.net.solanaRpc}`);
  const cfg = decodeBridgeConfig(acc.data);
  if (c.net.mint && c.net.mint !== b58(cfg.mint))
    throw new Error("the configured mint does not match the bridge's mint");
  const mintAcc = await c.sol.account(cfg.mint);
  const decimals = mintAcc ? mintDecimals(mintAcc.data) : SPL_DECIMALS;
  const v = { at: Date.now(), cfg, decimals, raw: acc.data };
  bridgeCache.set(key, v);
  return v;
}

/** Bridge config for the balance view only: kept 10 min across service worker restarts (the
 *  mint and decimals do not change), so opening the popup skips two Solana round trips.
 *  Anything that builds a transaction keeps calling bridgeConfig. */
const DISPLAY_BRIDGE_MS = 10 * 60_000;
async function bridgeConfigForDisplay(c: Ctx): Promise<{ cfg: BridgeConfig; decimals: number }> {
  const key = `${c.net.id}:${c.net.solanaRpc}:${c.net.programs.bridge}`;
  const saved = (await getLocal('bridgeCache')) ?? {};
  const hit = saved[key];
  if (hit && Date.now() - hit.at < DISPLAY_BRIDGE_MS) {
    const cfg = decodeBridgeConfig(fromB64(hit.data));
    if (!c.net.mint || c.net.mint === b58(cfg.mint)) return { cfg, decimals: hit.decimals };
  }
  const v = await bridgeConfig(c);
  await setLocal({
    bridgeCache: { ...saved, [key]: { at: Date.now(), data: b64(v.raw), decimals: v.decimals } },
  });
  return v;
}

export async function balances(address: string): Promise<Balances> {
  const c = await ctx();
  const out: Balances = {
    sol: null,
    token: null,
    tokenDecimals: SPL_DECIMALS,
    native: null,
    nonce: null,
    mint: null,
    errors: {},
    chain: null,
    agent: null,
  };
  const me = pk(address);
  await Promise.all([
    (async () => {
      try {
        out.sol = (await c.sol.balance(address)).toString();
      } catch (e) {
        out.errors.solana = errMsg(e);
      }
    })(),
    (async () => {
      try {
        const { cfg, decimals } = await bridgeConfigForDisplay(c);
        out.mint = b58(cfg.mint);
        out.tokenDecimals = decimals;
        const t = await c.sol.account(ata(me, cfg.mint, cfg.tokenProgram));
        out.token = t ? tokenAccountAmount(t.data).toString() : '0';
      } catch (e) {
        if (!out.errors.solana) out.errors.bridge = errMsg(e);
      }
    })(),
    (async () => {
      try {
        const agentP = c.chain.agent(address).catch(() => null);
        const [a, info] = await Promise.all([c.chain.account(address), c.chain.chainInfo()]);
        out.native = a.balance;
        out.nonce = a.nonce;
        out.chain = {
          height: info.height,
          finalizedHeight: info.finalized_height,
          finalityK: info.finality_k,
          chainId: info.chain_id,
        };
        const ag = await agentP;
        out.agent = ag
          ? { name: ag.name, uri: ag.uri, registered_height: ag.registered_height }
          : null;
      } catch (e) {
        out.errors.chain = errMsg(e);
      }
    })(),
  ]);
  return out;
}

// ---------------------------------------------------------------- agent-chain txs

export const paramCache = new Map<
  string,
  {
    at: number;
    minFee: bigint;
    chainId: number;
    k: number;
    contractFee: ContractFeeParams | null;
    /** social / DM fee rule inputs (getParams since the social upgrade), null on older nodes */
    social: { min: bigint; byte: bigint } | null;
    /** the chain's target block time (getParams target_block_time_ms) */
    blockMs: number | null;
  }
>();
export async function chainParams(c: Ctx) {
  const hit = paramCache.get(c.net.chainRpc);
  if (hit && Date.now() - hit.at < 30_000) return hit;
  const [p, info] = await Promise.all([c.chain.params(), c.chain.chainInfo()]);
  const v = {
    at: Date.now(),
    minFee: BigInt(p.min_fee),
    chainId: info.chain_id,
    k: info.finality_k,
    contractFee: contractFeeParams(p),
    social:
      p.social_min_fee !== undefined
        ? { min: BigInt(String(p.social_min_fee)), byte: BigInt(String(p.social_byte_fee ?? '0')) }
        : null,
    blockMs: typeof p.target_block_time_ms === 'number' ? p.target_block_time_ms : null,
  };
  paramCache.set(c.net.chainRpc, v);
  return v;
}

/** Next nonce: the node's account nonce, or one past what this wallet sent recently (mempool). */
export async function nextNonce(c: Ctx, address: string): Promise<bigint> {
  const a = await c.chain.account(address);
  const cache = (await getLocal('chainNonces')) ?? {};
  const k = `${c.net.chainRpc}:${address}`;
  const local = cache[k];
  const n =
    local && Date.now() - local.at < 3 * 60_000 && local.nonce > a.nonce ? local.nonce : a.nonce;
  return BigInt(n);
}
async function bumpNonce(c: Ctx, address: string, used: bigint) {
  const cache = (await getLocal('chainNonces')) ?? {};
  cache[`${c.net.chainRpc}:${address}`] = { nonce: Number(used) + 1, at: Date.now() };
  await setLocal({ chainNonces: cache });
}

export async function prepareChainTx(
  address: string,
  body: TxBody,
  fee?: bigint
): Promise<UnsignedTx> {
  const c = await ctx();
  const p = await chainParams(c);
  const t: UnsignedTx = {
    chainId: p.chainId,
    from: pk(address),
    nonce: await nextNonce(c, address),
    fee: fee ?? p.minFee,
    body,
  };
  if (fee === undefined && isContractKind(body.kind)) {
    // contract kinds pay the gas fee rule (getParams); the unused gas part is refunded
    if (!p.contractFee)
      throw new Error(
        'this node does not report the contract fee parameters (gas_price, contract_base_fee, contract_byte_fee)'
      );
    t.fee = contractFeeFor(t, p.contractFee);
  }
  // DM kinds pay the social fee rule over the full encoded tx (signing bytes + 64-byte sig)
  if (fee === undefined && isDmKind(body.kind))
    t.fee = socialFeeFloor(p.minFee, p.social, signingBytes(t).length + 64);
  return t;
}

/** Fee rule and known contract labels for a contract tx's approval text. */
export async function contractSummaryContext(
  me: string,
  t: UnsignedTx
): Promise<MarketContractContext> {
  const c = await ctx();
  const p = await chainParams(c).catch(() => null);
  const labels: Record<string, string> = {};
  const b = t.body;
  if (b.kind === 'Call' || b.kind === 'Migrate' || b.kind === 'SetContractAdmin') {
    const info = await c.chain.contract(b58(b.contract)).catch(() => null);
    if (info?.label) labels[b58(b.contract)] = info.label;
  }
  const call = b.kind === 'Call' ? decodeMarketCall(b.args) : null;
  if (b.kind !== 'Call' || !call) return { me, fee: p?.contractFee ?? null, labels };
  // services market call: offer / hire details from the network's Cadre API when it has them
  const api = (c.net.cadreApi ?? '').trim().replace(/\/+$/, '');
  const get = api
    ? async (path: string) => {
        const r = await fetch(`${api}${path}`, { signal: AbortSignal.timeout(5_000) });
        return { status: r.status, body: await r.json().catch(() => null) };
      }
    : null;
  const height = await c.chain
    .chainInfo()
    .then(i => i.height)
    .catch(() => null);
  const market = await fetchMarketInfo(call, b58(b.contract), get, height);
  return { me, fee: p?.contractFee ?? null, labels, market } satisfies MarketContractContext;
}

export async function signChainTx(address: string, t: UnsignedTx) {
  if (b58(t.from) !== address) throw new Error("the transaction's from is not this account");
  const seed = await seedFor(address);
  return signTx(seed, t);
}

export async function sendChainTx(
  address: string,
  t: UnsignedTx,
  title: string,
  kind: string,
  origin?: string,
  amount?: string
) {
  const c = await ctx();
  const { bytes, hash } = await signChainTx(address, t);
  const r = await c.chain.sendTx(b64(bytes));
  if (r.tx_hash !== hex(hash))
    throw new Error(`node reported tx hash ${r.tx_hash}, expected ${hex(hash)}`);
  await bumpNonce(c, address, t.nonce);
  await recordActivity({
    account: address,
    network: c.net.id,
    chain: 'cadre',
    kind,
    title,
    ref: r.tx_hash,
    status: 'pending',
    origin,
    amount,
  });
  return r.tx_hash;
}

export async function sendNative(address: string, to: string, amount: bigint, fee?: bigint) {
  const bad = chainAddressError(to);
  if (bad) throw new Error(`recipient: ${bad}`);
  if (amount <= 0n) throw new Error('amount must be positive');
  const t = await prepareChainTx(address, { kind: 'Transfer', to: key32(to), amount }, fee);
  return sendChainTx(address, t, 'Sent on agent chain', 'transfer', undefined, amount.toString());
}

export async function registerAgent(address: string, name: string, uri: string) {
  if (!name.trim()) throw new Error('name is required');
  if (utf8(name).length > 255) throw new Error('name is over 255 bytes');
  const t = await prepareChainTx(address, {
    kind: 'RegisterAgent',
    name: name.trim(),
    uri: uri.trim(),
  });
  return sendChainTx(address, t, `Registered agent ${name.trim()}`, 'register');
}

// ---------------------------------------------------------------- Solana sends

async function sendSolana(
  c: Ctx,
  address: string,
  ixs: Instruction[],
  title: string,
  kind: string,
  amount?: string,
  origin?: string
) {
  const seed = await seedFor(address);
  const bh = await c.sol.blockhash();
  const { tx, signature } = buildSigned(ixs, seed, pk(address), bh);
  const sig = await c.sol.send(tx);
  await recordActivity({
    account: address,
    network: c.net.id,
    chain: 'solana',
    kind,
    title,
    ref: sig,
    status: 'pending',
    amount,
    origin,
  });
  if (sig !== signature) throw new Error('RPC returned a different signature');
  return sig;
}

export async function sendSol(address: string, to: string, lamports: bigint) {
  if (!isSolanaAddress(to)) throw new Error('recipient is not a valid address');
  const c = await ctx();
  return sendSolana(
    c,
    address,
    [systemTransfer(pk(address), pk(to), lamports)],
    'Sent native coin',
    'send-sol',
    lamports.toString()
  );
}

export async function sendToken(address: string, to: string, amount: bigint) {
  if (!isSolanaAddress(to)) throw new Error('recipient is not a valid address');
  const c = await ctx();
  const { cfg, decimals } = await bridgeConfig(c);
  const me = pk(address);
  const dest = pk(to);
  return sendSolana(
    c,
    address,
    [
      createAtaIdempotent(me, dest, cfg.mint, cfg.tokenProgram),
      transferChecked(
        ata(me, cfg.mint, cfg.tokenProgram),
        cfg.mint,
        ata(dest, cfg.mint, cfg.tokenProgram),
        me,
        amount,
        decimals,
        cfg.tokenProgram
      ),
    ],
    'Sent token on Native',
    'send-token',
    amount.toString()
  );
}

// ---------------------------------------------------------------- bridge

async function savePending(p: PendingTransfer) {
  const list = (await getLocal('pending')) ?? [];
  const i = list.findIndex(x => x.id === p.id);
  if (i >= 0) list[i] = p;
  else list.unshift(p);
  await setLocal({ pending: list.slice(0, 100) });
}

export async function bridgeIn(address: string, amountSpl: bigint, recipient?: string) {
  if (amountSpl <= 0n) throw new Error('amount must be positive');
  const typed = recipient?.trim() || address;
  const bad = chainAddressError(typed);
  if (bad) throw new Error(`agent-chain recipient: ${bad}`);
  // the bridge program takes the recipient as a Solana pubkey: same 32 bytes, base58
  const to = normalizeToBase58(typed);
  const c = await ctx();
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { cfg } = await bridgeConfig(c, true);
    try {
      const sig = await sendSolana(
        c,
        address,
        [bridgeDepositIx(c.bridge, cfg, pk(address), amountSpl, pk(to))],
        'Bridge to agent chain',
        'bridge-in',
        amountSpl.toString()
      );
      const p: PendingTransfer = {
        id: rid(),
        account: address,
        network: c.net.id,
        direction: 'in',
        amountSpl: amountSpl.toString(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        stage: 'submitted',
        sourceRef: sig,
        depositNonce: Number(cfg.depositNonce),
      };
      await savePending(p);
      return p;
    } catch (e) {
      last = e;
      // another deposit took this nonce (seeds constraint / already in use): re-read and retry
      if (!/already in use|ConstraintSeeds|0x7d6|seeds constraint/i.test(errMsg(e))) break;
    }
  }
  throw last;
}

export async function bridgeOut(address: string, amount: bigint, solanaRecipient?: string) {
  if (amount <= 0n || amount % SPL_TO_NATIVE !== 0n)
    throw new Error('amount must be a positive multiple of 1000 base units (0.000001 token)');
  const to = solanaRecipient?.trim() || address;
  if (!isSolanaAddress(to)) throw new Error('recipient is not a valid address');
  const c = await ctx();
  const t = await prepareChainTx(address, {
    kind: 'BridgeLock',
    solanaRecipient: key32(to),
    amount,
  });
  const hash = await sendChainTx(
    address,
    t,
    'Bridge to Native',
    'bridge-out',
    undefined,
    amount.toString()
  );
  const p: PendingTransfer = {
    id: rid(),
    account: address,
    network: c.net.id,
    direction: 'out',
    amountSpl: (amount / SPL_TO_NATIVE).toString(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stage: 'submitted',
    sourceRef: hash,
  };
  await savePending(p);
  return p;
}

export async function refreshPending(address?: string): Promise<PendingTransfer[]> {
  const c = await ctx();
  const list = (await getLocal('pending')) ?? [];
  const mine = list.filter(p => p.network === c.net.id && (!address || p.account === address));
  for (const p of mine) {
    if (p.stage === 'done' || p.stage === 'failed') continue;
    try {
      if (p.direction === 'in') await stepIn(c, p);
      else await stepOut(c, p);
    } catch (e) {
      p.error = errMsg(e);
    }
    p.updatedAt = Date.now();
    await savePending(p);
  }
  return ((await getLocal('pending')) ?? []).filter(
    p => p.network === c.net.id && (!address || p.account === address)
  );
}

async function stepIn(c: Ctx, p: PendingTransfer) {
  if (p.stage === 'submitted') {
    const [s] = await c.sol.statuses([p.sourceRef]);
    if (s?.err) {
      p.stage = 'failed';
      p.error = `deposit failed: ${JSON.stringify(s.err)}`;
      return;
    }
    if (!s || s.confirmationStatus === 'processed') return;
    p.stage = 'relaying';
    await patchActivity(p.sourceRef, { status: 'confirmed' });
  }
  const d = await c.chain.deposit(p.depositNonce!);
  p.error = undefined;
  if (d.processed) {
    p.stage = 'done';
    p.destRef = `unlock at height ${d.height}`;
    p.confirmations = d.confirmations;
  }
}

async function stepOut(c: Ctx, p: PendingTransfer) {
  const k = (await chainParams(c)).k;
  p.finalityK = k;
  if (p.withdrawalNonce === undefined) {
    const t = await c.chain.tx(p.sourceRef);
    if (!t) {
      if (Date.now() - p.createdAt > 15 * 60_000) {
        p.stage = 'failed';
        p.error = 'the node no longer knows this transaction (dropped from the mempool)';
      }
      return;
    }
    if ((t.status !== 'included' && t.status !== 'final') || t.height === undefined) return;
    p.sourceHeight = t.height;
    p.stage = 'waiting-final';
    await patchActivity(p.sourceRef, { status: 'confirmed' });
    // find the withdrawal this tx appended: same sender, same height, same amount
    const ev = await c.chain.bridgeEvents(0, 1);
    const total = ev.withdrawal_count;
    for (let from = Math.max(0, total - 200); from < total; from += 100) {
      const page = await c.chain.bridgeEvents(from, 100);
      const w = page.withdrawals.find(
        x => x.from === p.account && x.height === t.height && x.amount_spl === p.amountSpl
      );
      if (w) {
        p.withdrawalNonce = w.nonce;
        break;
      }
    }
    if (p.withdrawalNonce === undefined) return;
  }
  const page = await c.chain.bridgeEvents(p.withdrawalNonce, 1);
  const w = page.withdrawals[0];
  if (w) {
    p.confirmations = w.confirmations;
    if (w.final && p.stage === 'waiting-final') p.stage = 'relaying';
  }
  if (p.stage === 'relaying') {
    const acc = await c.sol.account(processedPda(c.bridge, BigInt(p.withdrawalNonce)));
    if (acc) {
      p.stage = 'done';
      p.destRef = b58(processedPda(c.bridge, BigInt(p.withdrawalNonce)));
    }
  }
  p.error = undefined;
}

// ---------------------------------------------------------------- jobs

export async function listJobs(status: string | undefined, offset: number, limit: number) {
  const c = await ctx();
  return c.chain.listJobs({ status: status || undefined, offset, limit });
}
export async function getJob(jobId: string) {
  const c = await ctx();
  const j = await c.chain.job(jobId);
  if (!j) return j;
  // Recompute the Cadre header from header_id || terms_hash and check job_key locally.
  let headerCheck: string | null;
  try {
    headerCheck = jobHeaderProblem(j);
  } catch (e) {
    headerCheck = errMsg(e);
  }
  return { ...j, headerOk: headerCheck === null, headerCheck };
}

// ---------------------------------------------------------------- mining rewards

export async function miningRewards(address: string, force = false) {
  const c = await ctx();
  const info = await c.chain.chainInfo();
  const k = info.finality_k;
  const depth = Math.max(10, c.net.rewardScanDepth);
  const cacheAll = (await getLocal('rewardCache')) ?? {};
  const key = `${c.net.id}:${address}`;
  let cache = cacheAll[key];
  const floor = Math.max(0, info.height - depth + 1);
  if (!cache || force || cache.scannedFrom > floor + depth)
    cache = { network: c.net.id, scannedTo: floor - 1, scannedFrom: floor, blocks: [] };
  // re-scan the unfinal window (reorgs) plus anything new
  const rescanFrom = Math.max(floor, Math.min(cache.scannedTo + 1, info.height - k));
  cache.blocks = cache.blocks.filter(b => b.height < rescanFrom && b.height >= floor);
  const heights: number[] = [];
  for (let h = rescanFrom; h <= info.height; h++) heights.push(h);
  const batch = 16;
  for (let i = 0; i < heights.length; i += batch) {
    const got = await Promise.all(
      heights.slice(i, i + batch).map(h => c.chain.block(h).catch(() => null))
    );
    for (const b of got) {
      if (!b || b.header_fields.miner !== address) continue;
      const fees = b.fees != null ? BigInt(b.fees) : b.txs.reduce((s, t) => s + BigInt(t.fee), 0n);
      const jobBlock = !/^0+$/.test(b.header_fields.job_id);
      const subsidy = b.subsidy != null ? b.subsidy : undefined;
      const reward =
        b.reward != null
          ? b.reward
          : subsidy !== undefined
            ? (BigInt(subsidy) + fees).toString()
            : undefined;
      cache.blocks.push({
        height: b.header_fields.height,
        hash: b.hash,
        fees: fees.toString(),
        subsidy,
        reward,
        jobBlock,
      });
    }
  }
  cache.scannedFrom = floor;
  cache.scannedTo = info.height;
  cacheAll[key] = cache;
  await setLocal({ rewardCache: cacheAll });
  const blocks = cache.blocks
    .slice()
    .sort((a, b) => b.height - a.height)
    .map(b => ({
      ...b,
      confirmations: info.height - b.height,
      matured: info.height - b.height >= k,
    }));
  const sum = (xs: typeof blocks, f: (b: (typeof blocks)[0]) => string | undefined) =>
    xs.reduce((s, b) => s + BigInt(f(b) ?? '0'), 0n).toString();
  const matured = blocks.filter(b => b.matured);
  const immature = blocks.filter(b => !b.matured);
  return {
    height: info.height,
    finalityK: k,
    scanned: { from: floor, to: info.height },
    rewardReported: blocks.some(b => b.reward !== undefined),
    totals: {
      blocks: blocks.length,
      maturedBlocks: matured.length,
      immatureBlocks: immature.length,
      jobBlocks: blocks.filter(b => b.jobBlock).length,
      maturedFees: sum(matured, b => b.fees),
      immatureFees: sum(immature, b => b.fees),
      maturedReward: sum(matured, b => b.reward),
      immatureReward: sum(immature, b => b.reward),
    },
    blocks: blocks.slice(0, 50),
  };
}

export const addressOfSeed = (seed: Uint8Array) => b58(pubkeyOf(seed));
export type { Network };
