// Wallet engine entry in the service worker: routes extension-page calls ("tome:ui") and
// content-script calls ("tome:dapp"), and keeps the derived account cache in step with the vault.
import { TOME_DAPP, TOME_UI } from '@shared/tome/channels';
import type { Network } from '@shared/tome/networks';
import type { WalletState } from '@shared/tome/types';

import { initAutoLock } from './autolock';
import * as D from './dapp';
import * as H from './hl';
import * as K from './keyring';
import * as P from './prices';
import { activeNetwork, getLocal, networks, setLocal, settings } from './store';
import * as W from './wallet';

async function state(): Promise<WalletState> {
  await K.syncDerived().catch(() => {});
  const [initialized, unlocked, accounts, selected, network, nets, s] = await Promise.all([
    K.isInitialized(),
    K.isUnlocked(),
    K.publicAccounts(),
    K.selectedAccount(),
    activeNetwork(),
    networks(),
    settings(),
  ]);
  return {
    initialized,
    locked: !unlocked,
    accounts,
    selected,
    network,
    networks: nets,
    settings: s,
    pendingApprovals: D.pendingCount(),
  };
}

async function needUnlocked() {
  if (!(await K.isUnlocked())) throw new Error('wallet is locked');
  const a = await K.selectedAccount();
  if (!a) throw new Error('no account');
  return a;
}

async function accountChanged() {
  await D.broadcast({ event: 'accountChanged' });
}

type Handler = (m: any) => Promise<unknown>;
const ui: Record<string, Handler> = {
  state: () => state(),
  syncAccounts: async () => (await K.syncDerived(), state()),
  selectAccount: async m => (await K.selectAccount(m.id), await accountChanged(), state()),
  renameAccount: async m => (await K.renameAccount(m.id, m.name), state()),
  importKey: async m => {
    await K.importKey(m.secret, m.name);
    await accountChanged();
    return state();
  },
  stageImport: async m => K.stageImport(m.secret, m.name),
  removeImported: async m => (await K.removeImported(m.id), await accountChanged(), state()),

  saveSettings: async m => {
    await setLocal({ settings: { ...(await settings()), ...m.settings } });
    return state();
  },
  saveNetwork: async m => {
    const n = m.network as Network;
    for (const u of [n.solanaRpc, n.hlApi, n.tomeApi]) new URL(u);
    const saved = ((await getLocal('networks')) ?? []).filter(x => x.id !== n.id);
    saved.push({ ...n, builtin: false });
    await setLocal({ networks: saved });
    return state();
  },
  deleteNetwork: async m => {
    await setLocal({ networks: ((await getLocal('networks')) ?? []).filter(x => x.id !== m.id) });
    const s = await settings();
    if (s.networkId === m.id) await setLocal({ settings: { ...s, networkId: 'testnet' } });
    return state();
  },
  selectNetwork: async m => {
    await setLocal({ settings: { ...(await settings()), networkId: m.id } });
    return state();
  },

  balances: async () => W.balances((await needUnlocked()).address),
  activity: async () => W.activity((await needUnlocked()).address),
  sendSol: async m => W.sendSol((await needUnlocked()).address, m.to, BigInt(m.amount)),
  txStatus: async m => {
    const c = await W.ctx();
    const [s] = await c.sol.statuses([String(m.ref)]);
    return {
      status: s ? (s.err ? 'failed' : (s.confirmationStatus ?? 'processed')) : 'unknown',
      error: s?.err ? JSON.stringify(s.err) : undefined,
    };
  },
  probeNetwork: async m => {
    const ping = (url: string, init?: RequestInit) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(3000) }).then(
        r => ({ ok: r.ok }),
        () => ({ ok: false })
      );
    const [solana, hl, tome] = await Promise.all([
      ping(m.solanaRpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
      }),
      ping(`${m.hlApi}/info`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'meta' }),
      }),
      ping(`${m.tomeApi}/api/health`),
    ]);
    return { solana, hl, tome };
  },
  prices: async () => P.prices((await activeNetwork()).id),
  rekeyImportedBegin: async m => K.rekeyImportedBegin(String(m.newKey)),
  rekeyImportedCommit: async () => K.rekeyImportedCommit(),
  exportSecretKey: async m => K.exportSecretKey(String(m.id), String(m.encryptionKey)),

  // ---- for the side panel and the wallet's own pages
  /** the selected account (Solana + EVM addresses), or null when locked / empty */
  selectedAccount: async () => ((await K.isUnlocked()) ? K.selectedAccount() : null),
  evmAccounts: async () =>
    (await K.publicAccounts())
      .filter(a => a.evmAddress)
      .map(a => ({ id: a.id, name: a.name, evmAddress: a.evmAddress })),
  /** EIP-712 signature with the selected account after the approval window */
  signTypedData: async m => D.signTypedDataInternal(await needUnlocked(), m.data, m.title),
  /** tome sign-in: ed25519 over `text` with the selected Solana account after approval */
  signLoginMessage: async m => D.signLoginMessage(await needUnlocked(), String(m.text)),
  hlState: async () => H.hlState(await needUnlocked()),
  hlConnect: async () => {
    const acct = await needUnlocked();
    return H.hlConnect(acct, {
      signTyped: (data, title) => D.signTypedDataInternal(acct, data, title),
    });
  },

  permissions: async () => D.permissions(),
  revoke: async m => (await D.revoke(m.origin), D.permissions()),
  getApproval: async m => D.getApproval(m.id),
  listApprovals: async () => D.listApprovals(),
  resolveApproval: async m => {
    if (m.approve && !(await K.isUnlocked())) throw new Error('unlock first');
    return D.resolveApproval(m.id, !!m.approve);
  },
};

const isExtensionPage = (s: chrome.runtime.MessageSender) =>
  s.id === chrome.runtime.id && !!s.url?.startsWith(chrome.runtime.getURL(''));

function isWalletMessage(msg: unknown): boolean {
  const c = (msg as { channel?: unknown } | null)?.channel;
  return c === TOME_UI || c === TOME_DAPP;
}

/** Returns true when the message was ours (the response is sent asynchronously). */
export function handleWalletMessage(
  msg: any,
  sender: chrome.runtime.MessageSender,
  reply: (r: unknown) => void
): boolean {
  if (!isWalletMessage(msg)) return false;
  (async () => {
    if (msg.channel === TOME_DAPP) {
      // from our content script: the origin comes from the sender, not the page
      if (sender.id !== chrome.runtime.id || !sender.tab) throw new Error('bad sender');
      // the providers live in the top frame only; an embedded frame (ads, widgets)
      // cannot ask for approvals in its own name
      if (sender.frameId !== undefined && sender.frameId !== 0)
        throw new Error('requests are accepted from the top frame only');
      const origin = sender.origin ?? (sender.url ? new URL(sender.url).origin : '');
      return D.handleDapp(origin, String(msg.method), msg.params);
    }
    if (!isExtensionPage(sender)) throw new Error('ui messages only from extension pages');
    const h = ui[msg.type];
    if (!h) throw new Error(`unknown ui call ${msg.type}`);
    return h(msg);
  })().then(
    result => reply({ ok: true, result }),
    e =>
      reply({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        code: (e as { code?: number }).code,
      })
  );
  return true;
}

export function initWalletBackground() {
  initAutoLock();

  // Clicking the toolbar icon opens the side panel (chat + wallet).
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  chrome.storage.session.onChanged.addListener(changes => {
    // locked (auto-lock, Lock in the menu, sign out): drop the phrase and keys held here
    if (changes.encryptionKey && !changes.encryptionKey.newValue) K.lockCaches();
    if (changes.encryptionKey?.newValue) {
      void (async () => {
        await K.syncDerived().catch(() => {});
        await K.rekeyImportedCommit().catch(() => {});
        const imported = await K.finishStagedImport().catch(() => null);
        if (imported) await accountChanged();
      })();
    }
  });

  // The wallet added an account or switched index: keep the address cache in step.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['persist:root']) return;
    const before = changes['persist:root'].oldValue?.accounts?.default;
    const after = changes['persist:root'].newValue?.accounts?.default;
    if (before?.highestAccountIndex !== after?.highestAccountIndex)
      void K.syncDerived().catch(() => {});
    void K.finishStagedImport()
      .then(a => a && accountChanged())
      .catch(() => {});
  });
}
