// AI gateway screen (SPEC 5.4) through the network's Cadre site API
// (~/pearl-sol/services/cadre-api): the prepaid balance, a prepaid top-up paid with x402
// over the storefront, and the inference receipts this account posted on the chain.
//
// Top-up: POST /v1/inference/prepaid/topup without X-PAYMENT -> 402 with the storefront's
// requirements; POST /v1/inference/x402/payment-tx {payer, requirements} -> the unsigned
// legacy tx (fee payer = the storefront wallet); the wallet checks it is exactly one
// transfer of the required lamports to the pay-to, partially signs it with the Solana key,
// and resends the top-up with X-PAYMENT = base64(JSON {x402Version: 1, scheme: 'exact',
// network, payload: {transaction}}). Until the gateway's prepaid API is deployed cadre-api
// answers 501 pending_upstream; that is reported as such, never as a balance.
import { b58, b64, fromB64, hex, utf8 } from '@shared/cadre/core/bytes';
import { sha256, signRaw } from '@shared/cadre/core/crypto';
import { insertSignature, parseTransaction, pk } from '@shared/cadre/solana/tx';
import { summarizeSolanaTx, x402Payment } from '@shared/cadre/summary';

import { seedFor } from './keyring';
import { getLocal, setLocal } from './store';
import { ctx } from './wallet';

export const PREPAID_UNAVAILABLE =
  "Prepaid balance unavailable: the gateway's prepaid API is not deployed on this network";

export class CadreApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body?: any
  ) {
    super(message);
  }
}

export function cadreBase(raw: string | undefined) {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

export async function cadreApi(
  base: string,
  path: string,
  init: { method?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}
) {
  let r: Response;
  const payload = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
  try {
    r = await fetch(`${base}${path}`, {
      method: init.method ?? (payload === undefined ? 'GET' : 'POST'),
      headers: {
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        ...init.headers,
      },
      body: payload,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new CadreApiError(
      0,
      'unreachable',
      `Cadre API at ${base} is unreachable (${(e as Error).message})`
    );
  }
  const text = await r.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: { message: text.slice(0, 200) } };
  }
  return { status: r.status, body };
}

export const cadreErr = (status: number, body: any, what: string) =>
  new CadreApiError(
    status,
    body?.error?.code ?? 'error',
    body?.error?.message ??
      (typeof body?.error === 'string' ? body.error : `${what}: HTTP ${status}`),
    body
  );

const isPendingUpstream = (status: number, body: any) =>
  status === 501 && body?.error?.code === 'pending_upstream';

export interface AiReceipt {
  ticketId: string;
  status: string;
  modelId: string | null;
  workerPay: string | null;
  blocksMined: number | null;
  postedHeight: number | null;
  explorer: string | null;
  receipt: string | null;
}

export function mapReceipts(base: string, body: any): AiReceipt[] {
  const abs = (u: unknown) =>
    typeof u !== 'string'
      ? null
      : /^https?:\/\//.test(u)
        ? u
        : `${base}${u.startsWith('/') ? '' : '/'}${u}`;
  return (Array.isArray(body?.receipts) ? body.receipts : []).map((r: any) => ({
    ticketId: String(r.ticket_id),
    status: String(r.status ?? 'unknown'),
    modelId: r.model_id ?? null,
    workerPay: r.worker_pay !== undefined && r.worker_pay !== null ? String(r.worker_pay) : null,
    blocksMined: typeof r.blocks_mined === 'number' ? r.blocks_mined : null,
    postedHeight: typeof r.posted_height === 'number' ? r.posted_height : null,
    explorer: abs(r.links?.explorer),
    receipt: abs(r.links?.receipt),
  }));
}

/** Balance, receipts and the API it came from; each part reports its own failure. */
export async function aiState(address: string) {
  const c = await ctx();
  const base = cadreBase(c.net.cadreApi);
  if (!base) return { configured: false as const, network: c.net.name };
  const [prepaid, receipts] = await Promise.all([
    cadreApi(base, `/v1/inference/prepaid/${address}`).then(
      ({ status, body }) =>
        status === 200
          ? { available: true as const, balance: body }
          : isPendingUpstream(status, body)
            ? { available: false as const, pending: true, message: PREPAID_UNAVAILABLE }
            : {
                available: false as const,
                pending: false,
                message: cadreErr(status, body, 'prepaid balance').message,
              },
      (e: Error) => ({ available: false as const, pending: false, message: e.message })
    ),
    cadreApi(base, `/v1/inference/receipts?account=${address}&limit=20`).then(
      ({ status, body }) =>
        status === 200
          ? { ok: true as const, total: Number(body.total ?? 0), items: mapReceipts(base, body) }
          : { ok: false as const, message: cadreErr(status, body, 'receipts').message },
      (e: Error) => ({ ok: false as const, message: e.message })
    ),
  ]);
  return { configured: true as const, api: base, network: c.net.name, prepaid, receipts };
}

interface PendingTopup {
  address: string;
  base: string;
  tx: string;
  network: string;
  rows: number | undefined;
  lamports: string;
  payTo: string;
  at: number;
}
const topups = new Map<string, PendingTopup>();

/** Checks the payment tx cadre-api built against the 402 requirements; returns the lamports. */
export function checkPaymentTx(txB64: string, me: string, payTo: string, lamports: bigint) {
  const { parsed } = parseTransaction(fromB64(txB64));
  if (b58(parsed.staticKeys[0]) !== payTo)
    throw new Error('the payment tx fee payer is not the pay-to wallet of the 402 requirements');
  const p = x402Payment(parsed, me);
  if (!p)
    throw new Error(
      'the payment tx is not a single native-coin transfer from this account to the pay-to wallet'
    );
  if (p.lamports !== lamports)
    throw new Error(
      `the payment tx moves ${p.lamports} base units, the requirements ask ${lamports}`
    );
  return parsed;
}

/** Step 1: the 402 requirements and the unsigned payment tx; nothing is signed yet. */
export async function aiTopupPrepare(address: string, rows?: number) {
  const c = await ctx();
  const base = cadreBase(c.net.cadreApi);
  if (!base) throw new Error('no Cadre API for this network (Change network, Edit)');
  const reqBody = rows ? { rows } : {};
  const q = await cadreApi(base, '/v1/inference/prepaid/topup', { body: reqBody });
  if (isPendingUpstream(q.status, q.body))
    throw new CadreApiError(501, 'pending_upstream', PREPAID_UNAVAILABLE);
  if (q.status !== 402) throw cadreErr(q.status, q.body, 'top-up');
  const req = Array.isArray(q.body?.accepts) ? q.body.accepts[0] : null;
  if (!req || req.scheme !== 'exact')
    throw new Error('the 402 reply has no exact-scheme payment requirements');
  const built = await cadreApi(base, '/v1/inference/x402/payment-tx', {
    body: { payer: address, requirements: q.body },
  });
  if (built.status !== 200) throw cadreErr(built.status, built.body, 'payment tx');
  const lamports = BigInt(req.maxAmountRequired);
  const parsed = checkPaymentTx(built.body.transaction, address, req.payTo, lamports);
  const summary = summarizeSolanaTx(parsed, {
    me: address,
    bridge: c.net.programs.bridge,
    storefront: c.net.programs.storefront,
    reserve: c.net.programs.reserve,
  });
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  topups.set(id, {
    address,
    base,
    tx: built.body.transaction,
    network: req.network,
    rows,
    lamports: lamports.toString(),
    payTo: req.payTo,
    at: Date.now(),
  });
  return {
    id,
    lamports: lamports.toString(),
    payTo: req.payTo as string,
    feePayer: b58(parsed.staticKeys[0]),
    network: req.network as string,
    rows: rows ?? null,
    description: (req.description as string | undefined) ?? null,
    resource: (req.resource as string | undefined) ?? null,
    summary,
  };
}

export function xPaymentHeader(network: string, signedTxB64: string) {
  return b64(
    utf8(
      JSON.stringify({
        x402Version: 1,
        scheme: 'exact',
        network,
        payload: { transaction: signedTxB64 },
      })
    )
  );
}

/** Step 2 (after the confirm screen): partially sign and send the paid top-up. */
export async function aiTopupPay(address: string, id: string) {
  const p = topups.get(id);
  if (!p || p.address !== address) throw new Error('this top-up expired; start again');
  topups.delete(id);
  if (Date.now() - p.at > 60_000)
    throw new Error(
      'this top-up is older than a minute (its blockhash may have expired); start again'
    );
  const bytes = fromB64(p.tx);
  const { message } = parseTransaction(bytes);
  const signed = insertSignature(bytes, pk(address), signRaw(await seedFor(address), message));
  const r = await cadreApi(p.base, '/v1/inference/prepaid/topup', {
    body: p.rows ? { rows: p.rows } : {},
    headers: { 'X-PAYMENT': xPaymentHeader(p.network, b64(signed)) },
  });
  if (r.status !== 200 && r.status !== 201) throw cadreErr(r.status, r.body, 'paid top-up');
  // no activity row: the tx id is the storefront's fee-payer signature, added at settlement;
  // the ticket shows up under receipts once it is posted on the chain
  return r.body;
}

// ---------------------------------------------------------------- wallet-signed gateway calls

/**
 * The cadre-auth-v2 text the gateway verifies (SPEC 5.4, security pass V-9): AUDIENCE is the
 * gateway's server key, so the signature is good at that gateway only; PATH is the gateway's
 * own path.
 */
export const cadreAuthText = (
  audience: string,
  method: string,
  path: string,
  ts: number,
  body: string
) => `cadre-auth-v2\n${audience}\n${method}\n${path}\n${ts}\n${hex(sha256(utf8(body)))}`;

const B58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const audiences = new Map<string, string>();

/** The gateway's server key (the cadre-auth-v2 audience) from cadre-api's /v1/openai/models. */
export async function gatewayAudience(base: string): Promise<string> {
  const hit = audiences.get(base);
  if (hit) return hit;
  const r = await cadreApi(base, '/v1/openai/models');
  if (r.status !== 200) throw cadreErr(r.status, r.body, 'gateway models');
  const s = r.body?.data?.[0]?.cadre?.server;
  if (typeof s !== 'string' || !B58_KEY.test(s))
    throw new CadreApiError(
      502,
      'no_audience',
      'the gateway does not name its server key (cadre-auth-v2)'
    );
  audiences.set(base, s);
  return s;
}

/** X-Cadre-Wallet / -Timestamp / -Signature for one request, signed with this account's key. */
export async function cadreAuthHeaders(
  address: string,
  audience: string,
  method: string,
  gatewayPath: string,
  body: string,
  now = Date.now()
) {
  const sig = signRaw(
    await seedFor(address),
    utf8(cadreAuthText(audience, method, gatewayPath, now, body))
  );
  return {
    'X-Cadre-Wallet': address,
    'X-Cadre-Timestamp': String(now),
    'X-Cadre-Signature': hex(sig),
  };
}

async function gatewayBase() {
  const c = await ctx();
  const base = cadreBase(c.net.cadreApi);
  if (!base) throw new Error('no Cadre API for this network (Change network, Edit)');
  return { c, base };
}

const KEYS_UNAVAILABLE =
  'API keys are not available: the Cadre API on this network does not reach an inference gateway';

const keysId = (net: string, address: string) => `${net}:${address}`;

export interface AiKeyRow {
  keyId: string;
  createdAt: number;
  /** null until the key authenticates a request on the gateway */
  lastUsedAt: number | null;
  /** kept on this device for keys made here */
  label?: string;
}

/**
 * The account's API keys from the gateway (GET /v1/keys through cadre-api, wallet-signed with
 * cadre-auth-v2 over the gateway path): every key, wherever it was made, with created and last
 * used times; never the secret. Labels typed here are kept locally by key id. Without the list
 * call (no gateway, or a gateway before it) the page says unavailable with the reason.
 */
export async function aiKeys(address: string) {
  const c = await ctx();
  const base = cadreBase(c.net.cadreApi);
  const local = ((await getLocal('aiKeys')) ?? {})[keysId(c.net.id, address)] ?? [];
  const labels = new Map(local.filter(k => k.label).map(k => [k.keyId, k.label!]));
  if (!base) return { network: c.net.name, available: false as const, reason: null, keys: [] };
  let audience: string;
  try {
    audience = await gatewayAudience(base);
  } catch (e) {
    if (
      e instanceof CadreApiError &&
      (e.status === 404 || e.status === 501 || e.code === 'upstream_not_configured')
    )
      return {
        network: c.net.name,
        available: false as const,
        reason: `${KEYS_UNAVAILABLE} (${e.message})`,
        keys: [],
      };
    throw e;
  }
  const r = await cadreApi(base, '/v1/openai/keys', {
    headers: await cadreAuthHeaders(address, audience, 'GET', '/v1/keys', ''),
  });
  if (r.status === 404 || r.status === 501 || r.body?.error?.code === 'upstream_not_configured') {
    const why = r.body?.error?.message ? ` (${r.body.error.message})` : '';
    return {
      network: c.net.name,
      available: false as const,
      reason: `${KEYS_UNAVAILABLE}${why}`,
      keys: [],
    };
  }
  if (r.status !== 200) throw cadreErr(r.status, r.body, 'list API keys');
  const rows: AiKeyRow[] = (Array.isArray(r.body?.keys) ? r.body.keys : []).map((k: any) => ({
    keyId: String(k.key_id),
    createdAt: Number(k.created_ms),
    lastUsedAt: typeof k.last_used_ms === 'number' ? k.last_used_ms : null,
    label: labels.get(String(k.key_id)),
  }));
  // newest first, as the page lists them
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return { network: c.net.name, available: true as const, reason: null, keys: rows };
}

/** POST /v1/keys (wallet-signed): returns the key once; remembers its id. */
export async function aiKeyCreate(address: string, label?: string) {
  const { c, base } = await gatewayBase();
  const body = '{}';
  const r = await cadreApi(base, '/v1/openai/keys', {
    method: 'POST',
    raw: body,
    headers: await cadreAuthHeaders(address, await gatewayAudience(base), 'POST', '/v1/keys', body),
  });
  if (r.status === 404 || r.status === 501 || r.body?.error?.code === 'upstream_not_configured')
    throw new CadreApiError(r.status, 'unavailable', KEYS_UNAVAILABLE);
  if (r.status !== 200 && r.status !== 201) throw cadreErr(r.status, r.body, 'create API key');
  const keyId = String(r.body.key_id ?? '');
  const apiKey = String(r.body.api_key ?? '');
  if (!keyId || !apiKey) throw new Error('the gateway returned no key');
  const all = (await getLocal('aiKeys')) ?? {};
  const k = keysId(c.net.id, address);
  all[k] = [{ keyId, createdAt: Date.now(), label: label?.trim() || undefined }, ...(all[k] ?? [])];
  await setLocal({ aiKeys: all });
  return { keyId, apiKey, baseUrl: `${base}/v1/openai` };
}

/** DELETE /v1/keys/:id (wallet-signed); forgets it locally once the gateway confirms. */
export async function aiKeyRevoke(address: string, keyId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(keyId)) throw new Error('not a key id');
  const { c, base } = await gatewayBase();
  const r = await cadreApi(base, `/v1/openai/keys/${keyId}`, {
    method: 'DELETE',
    headers: await cadreAuthHeaders(
      address,
      await gatewayAudience(base),
      'DELETE',
      `/v1/keys/${keyId}`,
      ''
    ),
  });
  if (r.status === 404 || r.status === 501 || r.body?.error?.code === 'upstream_not_configured')
    throw new CadreApiError(r.status, 'unavailable', KEYS_UNAVAILABLE);
  if (r.status !== 200) throw cadreErr(r.status, r.body, 'revoke API key');
  const all = (await getLocal('aiKeys')) ?? {};
  const k = keysId(c.net.id, address);
  all[k] = (all[k] ?? []).filter(x => x.keyId !== keyId);
  await setLocal({ aiKeys: all });
  return { revoked: keyId };
}

/** POST /v1/balance/close (wallet-signed): settle the open prepaid tickets now. */
export async function aiClose(address: string) {
  const { base } = await gatewayBase();
  const body = '{}';
  const r = await cadreApi(base, '/v1/inference/balance/close', {
    method: 'POST',
    raw: body,
    headers: await cadreAuthHeaders(
      address,
      await gatewayAudience(base),
      'POST',
      '/v1/balance/close',
      body
    ),
  });
  if (isPendingUpstream(r.status, r.body))
    throw new CadreApiError(501, 'pending_upstream', PREPAID_UNAVAILABLE);
  if (r.status !== 200 && r.status !== 201) throw cadreErr(r.status, r.body, 'close balance');
  return r.body;
}
