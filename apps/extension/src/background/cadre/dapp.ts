// dApp provider backend: per-origin permissions, approval windows, and the
// Solana (Wallet Standard) and agent-chain (window.cadre) request handlers.
// The origin always comes from chrome's MessageSender, never from the page.
import {
  contractBodyFromJson,
  dappContractWarnings,
  isContractKind,
} from '@shared/cadre/chain/contracts';
import { dmBodyFromJson, isDmKind } from '@shared/cadre/chain/dm';
import { isSocialKind, socialBodyFromJson } from '@shared/cadre/chain/social';
import { TxBody, UnsignedTx, decodeEither } from '@shared/cadre/chain/tx';
import {
  MESSAGE_NAMESPACE,
  NATIVE_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
} from '@shared/cadre/constants';
import { b58, b64, fromB64, fromUtf8, hex, key32 } from '@shared/cadre/core/bytes';
import { signRaw } from '@shared/cadre/core/crypto';
import { toCx } from '@shared/cadre/core/cx-address';
import { signCadreMessage, signSolanaMessage } from '@shared/cadre/core/sign';
import { isListedCadreSite, largeTransferWarnings } from '@shared/cadre/remote-config/effective';
import { BUILT_IN_MAX_PENDING_PER_ORIGIN } from '@shared/cadre/remote-config/schema';
import { insertSignature, parseTransaction, pk } from '@shared/cadre/solana/tx';
import {
  Summary,
  cadreAuthRefusal,
  cadreOriginsOf,
  sanitizeSummary,
  simulationSection,
  summarizeChainTx,
  summarizeMessage,
  summarizeSolanaTx,
} from '@shared/cadre/summary';
import type { ApprovalKind, ApprovalRequest, ChainSide, Permission } from '@shared/cadre/types';

import * as DM from './dms';
import { isUnlocked, seedFor, selectedAccount } from './keyring';
import { openCadrePopup } from './popup-window';
import { effectiveConfig } from './remote-config';
import { activeNetwork, getLocal, setLocal } from './store';
import {
  bridgeConfig,
  chainParams,
  contractSummaryContext,
  ctx,
  prepareChainTx,
  recordActivity,
  sendChainTx,
  signChainTx,
} from './wallet';

interface Pending {
  req: ApprovalRequest;
  resolve(ok: boolean): void;
  windowId?: number;
}
const approvals = new Map<string, Pending>();
/** Approval windows one origin may have open at once. */
export const MAX_PENDING_PER_ORIGIN = BUILT_IN_MAX_PENDING_PER_ORIGIN;
const rid = () => hex(crypto.getRandomValues(new Uint8Array(8)));

export const pendingCount = () => approvals.size;
export const getApproval = (id: string) => approvals.get(id)?.req ?? null;
export function listApprovals() {
  return [...approvals.values()].map(p => p.req);
}

export function resolveApproval(id: string, ok: boolean) {
  const p = approvals.get(id);
  if (!p) return false;
  approvals.delete(id);
  p.resolve(ok);
  if (p.windowId !== undefined) chrome.windows.remove(p.windowId).catch(() => {});
  return true;
}

chrome.windows?.onRemoved.addListener(wid => {
  for (const [id, p] of approvals)
    if (p.windowId === wid) {
      approvals.delete(id);
      p.resolve(false);
    }
});

async function ask(
  kind: ApprovalKind,
  origin: string,
  account: string,
  summary: Summary | null,
  extra: Partial<ApprovalRequest> = {}
): Promise<void> {
  const [net, cfg] = await Promise.all([activeNetwork(), effectiveConfig()]);
  // one site cannot bury the user in approval windows (or queue a lookalike behind a real one);
  // a signed config can lower the cap, never raise it (the schema bounds it by the built-in one)
  const cap = Math.min(MAX_PENDING_PER_ORIGIN, cfg.limits.maxPendingApprovalsPerOrigin);
  const mine = [...approvals.values()].filter(p => p.req.origin === origin).length;
  if (mine >= cap)
    throw new ProviderError(
      -32002,
      `this site already has ${mine} requests waiting for approval; answer those first`
    );
  const req: ApprovalRequest = {
    id: rid(),
    kind,
    origin,
    account,
    network: net.name,
    summary: summary ? sanitizeSummary(summary) : null,
    createdAt: Date.now(),
    // label only: never consulted for permissions, key requests or anything that signs
    cadreSite: isListedCadreSite(cfg, origin, cadreOriginsOf(net)),
    ...extra,
  };
  const ok = await new Promise<boolean>(resolve => {
    const p: Pending = { req, resolve };
    approvals.set(req.id, p);
    openCadrePopup(`/cadre/approve/${req.id}`)
      .then(id => {
        p.windowId = id;
      })
      .catch(() => {});
  });
  if (!ok) throw new ProviderError(4001, 'user rejected the request');
}

export class ProviderError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- permissions

export async function permissions(): Promise<Permission[]> {
  return Object.values((await getLocal('permissions')) ?? {}).sort(
    (a, b) => b.lastUsed - a.lastUsed
  );
}
/** Stop one site from opening sealed messages (window.cadre.dm.open); it stays connected. */
export async function revokeDmOpen(origin: string) {
  const all = (await getLocal('permissions')) ?? {};
  if (all[origin]) all[origin].dmOpen = false;
  await setLocal({ permissions: all });
}

/** The first open() from an origin asks once; the answer is kept until revoked. */
async function requireDmOpen(origin: string, account: string) {
  const all = (await getLocal('permissions')) ?? {};
  if (all[origin]?.account === account && all[origin]?.dmOpen) return;
  const host = origin.replace(/^https?:\/\//, '');
  await ensureUnlockedOrAsk(origin, account, 'cadre-dm-open', {
    headline: `Let ${host} read your sealed messages`,
    sections: [
      {
        title: 'What the site gets',
        rows: [
          { label: 'Site', value: origin },
          {
            label: 'Account',
            value: `${account.slice(0, 6)}...${account.slice(-6)}`,
            full: account,
          },
          {
            label: 'Opens',
            value: 'sealed DMs and sealed channel messages sent to or by this account',
          },
        ],
      },
    ],
    warnings: [
      'The site sees the text of every sealed message it asks this wallet to open, now and later, until you revoke it in Connected apps. Your keys never leave the wallet.',
    ],
  });
  const now = (await getLocal('permissions')) ?? {};
  if (now[origin]?.account !== account) throw new ProviderError(4100, 'not connected');
  now[origin].dmOpen = true;
  await setLocal({ permissions: now });
}

export async function revoke(origin: string) {
  const all = (await getLocal('permissions')) ?? {};
  delete all[origin];
  await setLocal({ permissions: all });
  await broadcast({ event: 'disconnect' }, origin);
}
async function permissionFor(origin: string, side: ChainSide): Promise<Permission | null> {
  const all = (await getLocal('permissions')) ?? {};
  const p = all[origin];
  const sel = await selectedAccount();
  if (!p || !sel || p.account !== sel.address || !p[side]) return null;
  p.lastUsed = Date.now();
  await setLocal({ permissions: all });
  return p;
}
async function grant(origin: string, account: string, sides: ChainSide[]) {
  const all = (await getLocal('permissions')) ?? {};
  const prev = all[origin];
  const keep = prev && prev.account === account ? prev : null;
  all[origin] = {
    origin,
    account,
    grantedAt: keep?.grantedAt ?? Date.now(),
    lastUsed: Date.now(),
    solana: sides.includes('solana') || !!keep?.solana,
    cadre: sides.includes('cadre') || !!keep?.cadre,
    dmOpen: !!keep?.dmOpen,
  };
  await setLocal({ permissions: all });
}

/** Tell connected tabs that the account changed (or that they lost access). */
export async function broadcast(msg: Record<string, unknown>, onlyOrigin?: string) {
  const tabs = await chrome.tabs.query({});
  const all = (await getLocal('permissions')) ?? {};
  const sel = await selectedAccount();
  for (const t of tabs) {
    if (!t.id || !t.url) continue;
    let origin: string;
    try {
      origin = new URL(t.url).origin;
    } catch {
      continue;
    }
    if (onlyOrigin && origin !== onlyOrigin) continue;
    const p = all[origin];
    let payload = msg;
    if (msg.event === 'accountChanged')
      payload =
        p && sel && p.account === sel.address
          ? {
              event: 'accountChanged',
              address: sel.address,
              cx: toCx(sel.address),
              solana: p.solana,
              cadre: p.cadre,
            }
          : { event: 'disconnect' };
    else if (!onlyOrigin && !p) continue;
    // top frame only: the payload carries the account address, which cross-origin frames
    // in the same tab must not see
    chrome.tabs
      .sendMessage(t.id, { channel: 'cadre-wallet:event', ...payload }, { frameId: 0 })
      .catch(() => {});
  }
}

// ---------------------------------------------------------------- requests

async function requireUnlockedAccount(origin: string, side: ChainSide) {
  const p = await permissionFor(origin, side);
  if (!p)
    throw new ProviderError(
      4100,
      `not connected: call connect() for ${side === 'solana' ? 'Native' : 'the agent chain'} first`
    );
  return p.account;
}

async function ensureUnlockedOrAsk(
  origin: string,
  account: string,
  kind: ApprovalKind,
  summary: Summary | null
) {
  // the approval window shows the unlock form first when locked
  await ask(kind, origin, account, summary);
  if (!(await isUnlocked())) throw new ProviderError(4100, 'wallet is locked');
}

function cadreTxFromParams(params: any, account: string): Promise<UnsignedTx> | UnsignedTx {
  if (typeof params?.tx === 'string') {
    const { tx, signed } = decodeEither(fromB64(params.tx));
    if (signed) throw new ProviderError(-32602, 'pass the unsigned signing bytes, not a signed tx');
    return tx;
  }
  const t = params?.transaction;
  if (!t || typeof t.kind !== 'string')
    throw new ProviderError(
      -32602,
      'expected { tx: base64 signing bytes } or { transaction: { kind, ... } }'
    );
  let body: TxBody;
  switch (t.kind) {
    case 'Transfer':
      body = { kind: 'Transfer', to: key32(t.to), amount: BigInt(t.amount) };
      break;
    case 'RegisterAgent':
      body = { kind: 'RegisterAgent', name: String(t.name), uri: String(t.uri ?? '') };
      break;
    case 'BridgeLock':
      body = {
        kind: 'BridgeLock',
        solanaRecipient: key32(t.solanaRecipient ?? account),
        amount: BigInt(t.amount),
      };
      break;
    case 'SubmitResult':
      body = {
        kind: 'SubmitResult',
        jobId: key32(t.jobId),
        resultHash: key32(t.resultHash),
        uri: String(t.uri ?? ''),
      };
      break;
    case 'ExpireJob':
      body = { kind: 'ExpireJob', jobId: key32(t.jobId) };
      break;
    case 'SetRoute':
      body = {
        kind: 'SetRoute',
        solanaRecipient: key32(t.solanaRecipient),
        routeBps: Number(t.routeBps),
        untilHeight: BigInt(t.untilHeight),
        cap: BigInt(t.cap),
        releaseKey: t.releaseKey ? key32(t.releaseKey) : new Uint8Array(32),
      };
      break;
    default:
      if (isContractKind(t.kind)) {
        try {
          body = contractBodyFromJson(t);
        } catch (e) {
          throw new ProviderError(-32602, `transaction ${t.kind}: ${(e as Error).message}`);
        }
        break;
      }
      if (isDmKind(t.kind)) {
        try {
          body = dmBodyFromJson(t);
        } catch (e) {
          throw new ProviderError(-32602, `transaction ${t.kind}: ${(e as Error).message}`);
        }
        break;
      }
      if (isSocialKind(t.kind)) {
        try {
          body = socialBodyFromJson(t);
        } catch (e) {
          throw new ProviderError(-32602, `transaction ${t.kind}: ${(e as Error).message}`);
        }
        break;
      }
      throw new ProviderError(
        -32602,
        `transaction.kind ${t.kind} is not supported in JSON form; pass { tx } bytes`
      );
  }
  return prepareChainTx(account, body, t.fee !== undefined ? BigInt(t.fee) : undefined);
}

function refuseCadreAuth(msg: Uint8Array, mc: { origin: string; cadreOrigins: string[] }) {
  let text: string;
  try {
    text = fromUtf8(msg);
  } catch {
    return;
  }
  const why = cadreAuthRefusal(text, mc);
  if (why) throw new ProviderError(4001, why);
}

/** Adds the simulated SOL balance change of `me` (or why it could not be simulated). */
async function addSimulation(summary: Summary, tx: Uint8Array, me: string) {
  try {
    const c = await ctx();
    const [before, sim] = await Promise.all([c.sol.balance(me), c.sol.simulate(tx, [me])]);
    const after = sim.lamportsAfter[0];
    const delta = after === null || after === undefined ? null : BigInt(after) - before;
    summary.sections.unshift(simulationSection(sim.err, delta));
    // signed config warning level (adds a line only; never removes one or changes the tx)
    if (delta !== null && delta < 0n)
      summary.warnings.unshift(
        ...largeTransferWarnings(await effectiveConfig(), { solLamports: -delta })
      );
    if (sim.err)
      summary.warnings.unshift(
        `The network simulation of this transaction fails (${JSON.stringify(sim.err).slice(0, 120)}): it will likely fail, or the site built it wrong.`
      );
  } catch (e) {
    summary.notes = [
      ...(summary.notes ?? []),
      `Could not simulate this transaction (${(e as Error).message}); the balance change is not shown.`,
    ];
  }
}

export async function handleDapp(origin: string, method: string, params: any): Promise<unknown> {
  if (!origin || origin === 'null') throw new ProviderError(4100, 'requests need a real origin');
  const net = await activeNetwork();
  switch (method) {
    case 'connect': {
      const sides: ChainSide[] = (params?.chains ?? ['solana', 'cadre']).filter(
        (s: string) => s === 'solana' || s === 'cadre'
      );
      const sel = await selectedAccount();
      if (!sel) throw new ProviderError(4100, 'the wallet has no account yet');
      const all = (await getLocal('permissions')) ?? {};
      const p = all[origin];
      const have = p && p.account === sel.address && sides.every(s => p[s]);
      // `address` stays base58 (clients parse it); `cx` is the Cadre display form (SPEC 2.1)
      if (have)
        return {
          address: sel.address,
          cx: toCx(sel.address),
          network: net.id,
          solanaChain: net.solanaChain,
        };
      if (params?.silent) return { address: null };
      await ask('connect', origin, sel.address, null, { chains: sides });
      await grant(origin, sel.address, sides);
      return {
        address: sel.address,
        cx: toCx(sel.address),
        network: net.id,
        solanaChain: net.solanaChain,
      };
    }
    case 'disconnect': {
      return true;
    }
    case 'accounts': {
      const sel = await selectedAccount();
      const p = ((await getLocal('permissions')) ?? {})[origin];
      return p && sel && p.account === sel.address
        ? {
            address: sel.address,
            cx: toCx(sel.address),
            solana: p.solana,
            cadre: p.cadre,
            solanaChain: net.solanaChain,
          }
        : { address: null };
    }

    // ------------------------------------------------ Solana
    case 'solana:signTransaction':
    case 'solana:signAndSendTransaction': {
      const account = await requireUnlockedAccount(origin, 'solana');
      if (params?.chain && params.chain !== net.solanaChain)
        throw new ProviderError(
          4901,
          `wallet is on ${net.solanaChain}, request is for ${params.chain}`
        );
      const bytes = fromB64(params.tx);
      const { parsed, message } = parseTransaction(bytes);
      let decimals: number | undefined;
      let cadreMint: string | undefined;
      try {
        const bc = await bridgeConfig(await ctx());
        decimals = bc.decimals;
        cadreMint = b58(bc.cfg.mint);
      } catch {
        decimals = undefined;
      }
      const summary = summarizeSolanaTx(parsed, {
        me: account,
        bridge: net.programs.bridge,
        storefront: net.programs.storefront,
        reserve: net.programs.reserve,
        mintDecimals: decimals,
        cadreMint,
      });
      await addSimulation(summary, bytes, account);
      const send = method === 'solana:signAndSendTransaction';
      await ensureUnlockedOrAsk(
        origin,
        account,
        send ? 'solana-sign-send' : 'solana-sign',
        summary
      );
      const seed = await seedFor(account);
      const signed = insertSignature(bytes, pk(account), signRaw(seed, message));
      if (!send) return { signedTx: b64(signed) };
      const c = await ctx();
      const sig = await c.sol.send(signed);
      await recordActivity({
        account,
        network: net.id,
        chain: 'solana',
        kind: 'dapp',
        title: summary.headline,
        ref: sig,
        status: 'pending',
        origin,
      });
      return { signature: sig };
    }
    case 'solana:signMessage': {
      const account = await requireUnlockedAccount(origin, 'solana');
      const msg = fromB64(params.message);
      const mc = { origin, cadreOrigins: cadreOriginsOf(net) };
      refuseCadreAuth(msg, mc);
      await ensureUnlockedOrAsk(origin, account, 'solana-message', summarizeMessage(msg, mc));
      return { signature: b64(signSolanaMessage(await seedFor(account), msg)), address: account };
    }

    // ------------------------------------------------ agent chain
    case 'cadre:getAccount': {
      const account = await requireUnlockedAccount(origin, 'cadre');
      const c = await ctx();
      const [a, info] = await Promise.all([c.chain.account(account), c.chain.chainInfo()]);
      return {
        address: account,
        cx: toCx(account),
        balance: a.balance,
        nonce: a.nonce,
        chainId: info.chain_id,
        height: info.height,
      };
    }
    case 'cadre:signTransaction':
    case 'cadre:signAndSendTransaction': {
      const account = await requireUnlockedAccount(origin, 'cadre');
      const t = await cadreTxFromParams(params, account);
      if (b58(t.from) !== account)
        throw new ProviderError(4100, 'transaction.from is not the connected account');
      const c = await ctx();
      const info = await c.chain.chainInfo();
      const blockMs = await chainParams(c)
        .then(p => p.blockMs ?? undefined)
        .catch(() => undefined);
      const summary = summarizeChainTx(
        t,
        account,
        info.chain_id,
        isContractKind(t.body.kind) ? await contractSummaryContext(account, t) : undefined,
        { targetBlockMs: blockMs }
      );
      if (t.chainId !== info.chain_id) throw new ProviderError(4901, summary.warnings.join(' '));
      const b = t.body;
      summary.warnings.unshift(
        ...largeTransferWarnings(await effectiveConfig(), {
          cadreBase: b.kind === 'Transfer' || b.kind === 'BridgeLock' ? b.amount : null,
        })
      );
      // a site asking to move value into a contract or for an admin action gets a warning up front
      summary.warnings.unshift(
        ...dappContractWarnings(
          t.body,
          v => `${formatUnits(v, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`
        )
      );
      const send = method === 'cadre:signAndSendTransaction';
      await ensureUnlockedOrAsk(origin, account, send ? 'cadre-sign-send' : 'cadre-sign', summary);
      if (!send) {
        const { bytes, hash } = await signChainTx(account, t);
        return { signedTx: b64(bytes), txHash: hex(hash) };
      }
      const txHash = await sendChainTx(account, t, summary.headline, 'dapp', origin);
      return { txHash };
    }
    // ------------------------------------------------ window.cadre.dm (sealed messages)
    // Keys stay in the background; a site must be connected for the agent chain, and the first
    // open from an origin asks the user once (kept per origin and account, revocable).
    case 'cadre:dm.encKey': {
      const account = await requireUnlockedAccount(origin, 'cadre');
      if (!(await isUnlocked())) throw new ProviderError(4100, 'wallet is locked');
      return { enc_key: await DM.encKey(account) };
    }
    case 'cadre:dm.seal':
    case 'cadre:dm.open':
    case 'cadre:dm.channelKeys':
    case 'cadre:dm.channelSeal':
    case 'cadre:dm.channelOpen': {
      const account = await requireUnlockedAccount(origin, 'cadre');
      const opens = method === 'cadre:dm.open' || method === 'cadre:dm.channelOpen';
      const reshare =
        method === 'cadre:dm.channelKeys' &&
        params?.envelope_hex !== undefined &&
        params?.envelope_hex !== null;
      if (opens || reshare) await requireDmOpen(origin, account);
      if (!(await isUnlocked())) throw new ProviderError(4100, 'wallet is locked');
      try {
        switch (method) {
          case 'cadre:dm.seal':
            return await DM.seal(account, params);
          case 'cadre:dm.open':
            return await DM.open(account, params);
          case 'cadre:dm.channelKeys':
            return await DM.channelKeys(account, params, reshare);
          case 'cadre:dm.channelSeal':
            return await DM.channelSeal(account, params);
          default:
            return await DM.channelOpen(account, params);
        }
      } catch (e) {
        throw new ProviderError(-32602, (e as Error).message);
      }
    }
    case 'cadre:signMessage': {
      const account = await requireUnlockedAccount(origin, 'cadre');
      const msg = fromB64(params.message);
      const mc = { origin, cadreOrigins: cadreOriginsOf(net) };
      refuseCadreAuth(msg, mc);
      await ensureUnlockedOrAsk(origin, account, 'cadre-message', summarizeMessage(msg, mc));
      return {
        signature: b64(signCadreMessage(await seedFor(account), msg)),
        address: account,
        namespace: MESSAGE_NAMESPACE,
      };
    }
  }
  throw new ProviderError(-32601, `unknown method ${method}`);
}
