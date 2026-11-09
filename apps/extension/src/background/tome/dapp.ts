// Site provider backend: per-origin permissions, approval windows, and the Solana (Wallet
// Standard) and EVM (window.ethereum, EIP-1193) request handlers. The origin always comes from
// chrome's MessageSender, never from the page. tome's own pages (side panel, wallet) ask for
// signatures through the same approval window (`internal` requests).
import { TOME_EVENT } from '@shared/tome/channels';
import { b64, fromB64, fromHex, hex, utf8 } from '@shared/tome/core/bytes';
import { signRaw } from '@shared/tome/core/crypto';
import { signSolanaMessage } from '@shared/tome/core/sign';
import {
  EVM_CHAIN_ID_HEX,
  parseTypedData,
  personalSign,
  personalText,
  signTypedData,
  summarizeTypedData,
} from '@shared/tome/evm';
import { insertSignature, parseTransaction, pk } from '@shared/tome/solana/tx';
import {
  Summary,
  sanitizeSummary,
  simulationSection,
  summarizeMessage,
  summarizeSolanaTx,
} from '@shared/tome/summary';
import type {
  ApprovalKind,
  ApprovalRequest,
  ChainSide,
  Permission,
  PublicAccount,
} from '@shared/tome/types';

import { evmKeyFor, isUnlocked, seedFor, selectedAccount } from './keyring';
import { openPopupWindow } from './popup-window';
import { activeNetwork, getLocal, setLocal } from './store';
import { ctx, recordActivity } from './wallet';

interface Pending {
  req: ApprovalRequest;
  resolve(ok: boolean): void;
  windowId?: number;
}
const approvals = new Map<string, Pending>();
/** Approval windows one origin may have open at once. */
export const MAX_PENDING_PER_ORIGIN = 3;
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

export class ProviderError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message);
  }
}

async function ask(
  kind: ApprovalKind,
  origin: string,
  account: string,
  summary: Summary | null,
  extra: Partial<ApprovalRequest> = {}
): Promise<void> {
  const net = await activeNetwork();
  // one site cannot bury the user in approval windows (or queue a lookalike behind a real one)
  const mine = [...approvals.values()].filter(p => p.req.origin === origin).length;
  if (mine >= MAX_PENDING_PER_ORIGIN)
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
    ...extra,
  };
  const ok = await new Promise<boolean>(resolve => {
    const p: Pending = { req, resolve };
    approvals.set(req.id, p);
    openPopupWindow(`/approve/${req.id}`)
      .then(id => {
        p.windowId = id;
      })
      .catch(() => {});
  });
  if (!ok) throw new ProviderError(4001, 'user rejected the request');
  // the approval window shows the unlock form first when locked
  if (!(await isUnlocked())) throw new ProviderError(4100, 'wallet is locked');
}

// ---------------------------------------------------------------- permissions

export async function permissions(): Promise<Permission[]> {
  return Object.values((await getLocal('permissions')) ?? {}).sort(
    (a, b) => b.lastUsed - a.lastUsed
  );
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
    evm: sides.includes('evm') || !!keep?.evm,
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
              address: p.solana ? sel.address : null,
              evmAddress: p.evm ? (sel.evmAddress ?? null) : null,
            }
          : { event: 'disconnect' };
    else if (!onlyOrigin && !p) continue;
    // top frame only: the payload carries the account address, which cross-origin frames
    // in the same tab must not see
    chrome.tabs
      .sendMessage(t.id, { channel: TOME_EVENT, ...payload }, { frameId: 0 })
      .catch(() => {});
  }
}

// ---------------------------------------------------------------- requests

async function requireAccount(origin: string, side: ChainSide) {
  const p = await permissionFor(origin, side);
  if (!p)
    throw new ProviderError(
      4100,
      side === 'evm'
        ? 'not connected: call eth_requestAccounts first'
        : 'not connected: call connect() first'
    );
  return p.account;
}

/** EVM address of the connected (selected) account; throws for imported keys. */
async function evmOf(origin: string): Promise<string> {
  await requireAccount(origin, 'evm');
  const sel = await selectedAccount();
  if (!sel?.evmAddress)
    throw new ProviderError(4100, 'this account is an imported Solana key and has no EVM address');
  return sel.evmAddress;
}

/** Adds the simulated SOL balance change of `me` (or why it could not be simulated). */
async function addSimulation(summary: Summary, tx: Uint8Array, me: string) {
  try {
    const c = await ctx();
    const [before, sim] = await Promise.all([c.sol.balance(me), c.sol.simulate(tx, [me])]);
    const after = sim.lamportsAfter[0];
    const delta = after === null || after === undefined ? null : BigInt(after) - before;
    summary.sections.unshift(simulationSection(sim.err, delta));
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

async function connect(origin: string, sides: ChainSide[], silent: boolean) {
  const sel = await selectedAccount();
  if (!sel) throw new ProviderError(4100, 'the wallet has no account yet');
  const all = (await getLocal('permissions')) ?? {};
  const p = all[origin];
  const have = p && p.account === sel.address && sides.every(s => p[s]);
  if (!have) {
    if (silent) return null;
    await ask('connect', origin, sel.address, null, { chains: sides });
    await grant(origin, sel.address, sides);
  }
  return sel;
}

const sameAddr = (a: unknown, b: string) =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

export async function handleDapp(origin: string, method: string, params: any): Promise<unknown> {
  if (!origin || origin === 'null') throw new ProviderError(4100, 'requests need a real origin');
  const net = await activeNetwork();
  switch (method) {
    case 'connect': {
      const sel = await connect(origin, ['solana'], !!params?.silent);
      if (!sel) return { address: null };
      return { address: sel.address, network: net.id, solanaChain: net.solanaChain };
    }
    case 'disconnect':
      return true;
    case 'accounts': {
      const sel = await selectedAccount();
      const p = ((await getLocal('permissions')) ?? {})[origin];
      return p && sel && p.account === sel.address && p.solana
        ? { address: sel.address, solanaChain: net.solanaChain }
        : { address: null };
    }

    // ------------------------------------------------ Solana
    case 'solana:signTransaction':
    case 'solana:signAndSendTransaction': {
      const account = await requireAccount(origin, 'solana');
      if (params?.chain && params.chain !== net.solanaChain)
        throw new ProviderError(
          4901,
          `wallet is on ${net.solanaChain}, request is for ${params.chain}`
        );
      const bytes = fromB64(params.tx);
      const { parsed, message } = parseTransaction(bytes);
      const summary = summarizeSolanaTx(parsed, { me: account });
      await addSimulation(summary, bytes, account);
      const send = method === 'solana:signAndSendTransaction';
      await ask(send ? 'solana-sign-send' : 'solana-sign', origin, account, summary);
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
      const account = await requireAccount(origin, 'solana');
      const msg = fromB64(params.message);
      await ask('solana-message', origin, account, summarizeMessage(msg, { origin }));
      return { signature: b64(signSolanaMessage(await seedFor(account), msg)), address: account };
    }

    // ------------------------------------------------ EVM (EIP-1193)
    case 'eth_requestAccounts': {
      const sel = await connect(origin, ['evm'], false);
      if (!sel?.evmAddress)
        throw new ProviderError(
          4100,
          'this account is an imported Solana key and has no EVM address'
        );
      return [sel.evmAddress];
    }
    case 'eth_accounts': {
      const sel = await selectedAccount();
      const p = ((await getLocal('permissions')) ?? {})[origin];
      return p && sel && p.account === sel.address && p.evm && sel.evmAddress
        ? [sel.evmAddress]
        : [];
    }
    case 'eth_chainId':
      return EVM_CHAIN_ID_HEX;
    case 'net_version':
      return String(parseInt(EVM_CHAIN_ID_HEX, 16));
    case 'personal_sign': {
      const evm = await evmOf(origin);
      const [message, address] = Array.isArray(params) ? params : [];
      if (!sameAddr(address, evm))
        throw new ProviderError(4100, 'address is not the connected account');
      const text = personalText(String(message));
      const summary = summarizeMessage(text !== null ? utf8(text) : fromHex(String(message)), {
        origin,
      });
      await ask('evm-message', origin, evm, summary);
      return personalSign(String(message), await evmKeyFor(evm));
    }
    case 'eth_signTypedData_v4': {
      const evm = await evmOf(origin);
      const [address, raw] = Array.isArray(params) ? params : [];
      if (!sameAddr(address, evm))
        throw new ProviderError(4100, 'address is not the connected account');
      let data;
      try {
        data = parseTypedData(raw);
      } catch (e) {
        throw new ProviderError(-32602, (e as Error).message);
      }
      await ask('evm-typed-data', origin, evm, summarizeTypedData(data, evm));
      return signTypedData(data, await evmKeyFor(evm));
    }
    case 'eth_sendTransaction':
    case 'eth_signTransaction':
    case 'eth_sign':
      throw new ProviderError(4200, `${method} is not supported: this wallet only signs messages`);
    case 'wallet_switchEthereumChain':
      throw new ProviderError(4902, 'this wallet signs on one chain id only');
  }
  throw new ProviderError(-32601, `unknown method ${method}`);
}

// ---------------------------------------------------------------- tome's own pages

const SELF = () => chrome.runtime.getURL('').replace(/\/$/, '');

/** EIP-712 signature for tome's own pages (Hyperliquid connect), after the approval window. */
export async function signTypedDataInternal(acct: PublicAccount, raw: unknown, title?: string) {
  if (!acct.evmAddress) throw new Error('imported keys have no EVM address');
  const data = parseTypedData(raw);
  const summary = summarizeTypedData(data, acct.evmAddress);
  if (title) summary.notes = [title, ...(summary.notes ?? [])];
  await ask('evm-typed-data', SELF(), acct.evmAddress, summary, { internal: true });
  return signTypedData(data, await evmKeyFor(acct.evmAddress));
}

/** ed25519 signature of a sign-in text with the selected Solana account (tome sign-in). */
export async function signLoginMessage(acct: PublicAccount, text: string) {
  if (typeof text !== 'string' || !text || text.length > 2000) throw new Error('bad sign-in text');
  const msg = utf8(text);
  const summary: Summary = {
    headline: 'Sign in to tome',
    sections: [{ title: 'Message', rows: [{ label: 'Text', value: text }] }],
    warnings: [],
    notes: ['This proves you own this account. It moves no funds and costs nothing.'],
  };
  await ask('login-message', SELF(), acct.address, summary, { internal: true });
  return {
    address: acct.address,
    signature: b64(signSolanaMessage(await seedFor(acct.address), msg)),
  };
}
