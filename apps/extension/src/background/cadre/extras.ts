// Engine operations added for the wallet screens: fee data for the send form, payout
// liens (SetRoute / ClearRoute, SPEC 4.4) and the Agent Credit read API with its unsigned
// transaction routes (~/agent-credit services/api), signed here with the Solana key.
import { routeClearMessage } from '@shared/cadre/chain/messages';
import { activityStatus } from '@shared/cadre/chain/txstatus';
import { b58, b64, fromB64, fromHex, isSolanaAddress, key32 } from '@shared/cadre/core/bytes';
import { signRaw } from '@shared/cadre/core/crypto';
import { insertSignature, parseTransaction, pk } from '@shared/cadre/solana/tx';
import { summarizeSolanaTx } from '@shared/cadre/summary';

import { publicAccounts, seedFor } from './keyring';
import {
  bridgeConfig,
  chainParams,
  ctx,
  nextNonce,
  prepareChainTx,
  recordActivity,
  sendChainTx,
} from './wallet';

/** Solana's base fee per signature (lamports); priority fees are not set by this wallet. */
export const SOLANA_FEE_PER_SIGNATURE = 5000n;

export async function fees(address: string) {
  const c = await ctx();
  const out: {
    chain: { minFee: string; nonce: number; chainId: number; finalityK: number } | null;
    solana: { feePerSignature: string };
    errors: { chain?: string };
  } = { chain: null, solana: { feePerSignature: SOLANA_FEE_PER_SIGNATURE.toString() }, errors: {} };
  try {
    const p = await chainParams(c);
    out.chain = {
      minFee: p.minFee.toString(),
      nonce: Number(await nextNonce(c, address)),
      chainId: p.chainId,
      finalityK: p.k,
    };
  } catch (e) {
    out.errors.chain = e instanceof Error ? e.message : String(e);
  }
  return out;
}

// ---------------------------------------------------------------- payout liens

export async function route(address: string) {
  const c = await ctx();
  const [r, info] = await Promise.all([c.chain.route(address), c.chain.chainInfo()]);
  return { route: r, height: info.height, chainId: info.chain_id, finalityK: info.finality_k };
}

export interface SetRouteInput {
  solanaRecipient: string;
  routeBps: number;
  untilHeight: number;
  /** chain base units */
  cap: string;
  /** base58, empty = the lien cannot be cleared early */
  releaseKey: string;
}

function parseSetRoute(i: SetRouteInput) {
  if (!isSolanaAddress(i.solanaRecipient)) throw new Error('recipient is not a valid address');
  const bps = Number(i.routeBps);
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000)
    throw new Error('route share must be 1 to 10000 bps');
  const until = Number(i.untilHeight);
  if (!Number.isInteger(until) || until <= 0)
    throw new Error('until height must be a block height');
  const cap = BigInt(i.cap);
  if (cap <= 0n) throw new Error('cap must be positive');
  const releaseKey = i.releaseKey.trim() ? key32(i.releaseKey.trim()) : new Uint8Array(32);
  return {
    kind: 'SetRoute' as const,
    solanaRecipient: key32(i.solanaRecipient),
    routeBps: bps,
    untilHeight: BigInt(until),
    cap,
    releaseKey,
  };
}

export async function setRoute(address: string, i: SetRouteInput) {
  const body = parseSetRoute(i);
  const t = await prepareChainTx(address, body);
  return sendChainTx(
    address,
    t,
    `Payout lien: ${(body.routeBps / 100).toFixed(2)}% to ${i.solanaRecipient.slice(0, 4)}...`,
    'set-route'
  );
}

/**
 * ClearRoute for `account`'s current lien. The release signature is made here when the
 * release key is one of this wallet's accounts; otherwise pass the 64-byte signature the
 * release key holder made over the route-clear message (hex or base64).
 */
export async function clearRoute(address: string, account: string, signature?: string) {
  const c = await ctx();
  const [r, info] = await Promise.all([c.chain.route(account), c.chain.chainInfo()]);
  if (!r) throw new Error('this account has no payout lien');
  if (!r.active) throw new Error('the lien is not active');
  if (!r.release_key) throw new Error('this lien has no release key: it cannot be cleared early');
  const msg = routeClearMessage(info.chain_id, key32(account), BigInt(r.route_nonce));
  let sig: Uint8Array;
  const own = (await publicAccounts()).find(a => a.address === r.release_key);
  if (own) sig = signRaw(await seedFor(own.address), msg);
  else {
    const s = (signature ?? '').trim();
    if (!s) throw new Error('the release key is not in this wallet: paste its signature');
    sig = /^[0-9a-fA-F]{128}$/.test(s) ? fromHex(s) : fromB64(s);
    if (sig.length !== 64) throw new Error('the signature must be 64 bytes');
  }
  const t = await prepareChainTx(address, {
    kind: 'ClearRoute',
    account: key32(account),
    routeNonce: BigInt(r.route_nonce),
    sig,
  });
  return sendChainTx(address, t, 'Cleared payout lien', 'clear-route');
}

/** The bytes the release key signs for ClearRoute (hex), for an outside signer. */
export async function routeClearPayload(account: string) {
  const c = await ctx();
  const [r, info] = await Promise.all([c.chain.route(account), c.chain.chainInfo()]);
  if (!r) throw new Error('this account has no payout lien');
  const m = routeClearMessage(info.chain_id, key32(account), BigInt(r.route_nonce));
  return Array.from(m, x => x.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- Agent Credit

async function acBase() {
  const c = await ctx();
  const base = (c.net.agentCreditApi ?? '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('no Agent Credit API for this network (Change network, Edit)');
  return { c, base };
}

async function acFetch(base: string, path: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!r.ok) throw new Error(data?.error?.message ?? data?.error ?? `Agent Credit API ${r.status}`);
  return data;
}

/** Work record, payout lien view and route terms for this chain key. */
export async function agentCredit(address: string) {
  const { base } = await acBase();
  const [work, lien, terms] = await Promise.all([
    acFetch(base, `/v1/cadre/work/${address}`).catch((e: Error) => ({ error: e.message })),
    acFetch(base, `/v1/cadre/liens/${address}`).catch((e: Error) => ({ error: e.message })),
    acFetch(base, `/v1/cadre/route-terms`).catch((e: Error) => ({ error: e.message })),
  ]);
  return { api: base, work, lien, terms };
}

export async function agentCreditLine(agentId: string) {
  const { base } = await acBase();
  if (!/^[0-9a-fA-F]{64}$/.test(agentId)) throw new Error('agent id is 64 hex characters');
  return acFetch(base, `/v1/cadre/agents/${agentId.toLowerCase()}`);
}

/** Builds a draw (cadre.draw_job / cadre.draw_mining) as an unsigned tx; returns its summary. */
export async function agentCreditPrepare(address: string, action: string, params: object) {
  if (action !== 'cadre.draw_job' && action !== 'cadre.draw_mining')
    throw new Error('only cadre.draw_job and cadre.draw_mining are offered here');
  const { c, base } = await acBase();
  const built = await acFetch(base, `/v1/tx/${action}`, {
    ...params,
    wallet: address,
    feePayer: address,
    simulate: true,
  });
  const txB64: string | undefined = built?.transaction;
  if (!txB64) throw new Error('the Agent Credit API returned no transaction');
  const { parsed } = parseTransaction(fromB64(txB64));
  let decimals: number | undefined;
  try {
    decimals = (await bridgeConfig(c)).decimals;
  } catch {
    decimals = undefined;
  }
  const summary = summarizeSolanaTx(parsed, {
    me: address,
    bridge: c.net.programs.bridge,
    storefront: c.net.programs.storefront,
    reserve: c.net.programs.reserve,
    mintDecimals: decimals,
  });
  return {
    tx: txB64,
    summary,
    signers: (built.signers ?? []) as string[],
    simulation: built.simulation ?? null,
  };
}

export async function agentCreditSend(address: string, txB64: string, title: string) {
  const c = await ctx();
  const bytes = fromB64(txB64);
  const { message } = parseTransaction(bytes);
  const seed = await seedFor(address);
  const signed = insertSignature(bytes, pk(address), signRaw(seed, message));
  const sig = await c.sol.send(signed);
  await recordActivity({
    account: address,
    network: c.net.id,
    chain: 'solana',
    kind: 'agent-credit',
    title,
    ref: sig,
    status: 'pending',
  });
  return sig;
}

export const _test = { parseSetRoute, b58, b64 };

/** Reachability of a network's two endpoints (Change network sheet). */
export async function probeNetwork(solanaRpc: string, chainRpc: string) {
  const { jsonRpc } = await import('@shared/cadre/chain/rpc');
  const [chain, solana] = await Promise.all([
    jsonRpc<{ height: number }>(chainRpc, 'getChainInfo', {}, 3000).then(
      r => ({ ok: true, height: r.height }),
      () => ({ ok: false, height: null })
    ),
    jsonRpc<unknown>(solanaRpc, 'getHealth', [], 3000).then(
      () => ({ ok: true }),
      () => ({ ok: false })
    ),
  ]);
  return { chain, solana };
}

/** Live status of one tx: agent chain (confirmations of K) or Solana (commitment). */
export async function txStatus(chainSide: 'cadre' | 'solana', ref: string) {
  const c = await ctx();
  if (chainSide === 'cadre') {
    const [t, info] = await Promise.all([c.chain.tx(ref), c.chain.chainInfo()]);
    // pending / preconfirmed (weak blocks, the Cadre repo docs/SPEED.md 2.4) / included / final;
    // final = at or below the finalized height (an older node sends no `final` flag)
    const a = activityStatus(t, info);
    const final = a?.status === 'final';
    return {
      status: final ? 'final' : t?.status === 'final' ? 'included' : (t?.status ?? 'unknown'),
      height: t?.height ?? null,
      confirmations: t?.confirmations ?? 0,
      finalityK: info.finality_k,
      final,
      preconf: t?.preconf ?? null,
      detail: a?.detail,
    };
  }
  const [s] = await c.sol.statuses([ref]);
  return {
    status: s ? (s.err ? 'failed' : (s.confirmationStatus ?? 'processed')) : 'unknown',
    error: s?.err ? JSON.stringify(s.err) : undefined,
  };
}
