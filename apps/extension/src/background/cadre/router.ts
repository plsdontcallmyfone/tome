// Cadre engine entry in the wallet's service worker: routes popup ("cadre-wallet:ui")
// and content-script ("cadre-wallet:dapp") messages, keeps the derived account
// cache in step with the wallet's vault, and tracks bridge transfers on an alarm.
import { CADRE_DAPP, CADRE_UI } from '@shared/cadre/channels';
import type { Network } from '@shared/cadre/networks';
import type { WalletState } from '@shared/cadre/types';

import * as A from './ai';
import { initAutoLock } from './autolock';
import * as C from './cadre';
import * as D from './dapp';
import * as M from './dms';
import * as X from './extras';
import * as K from './keyring';
import * as P from './prices';
import * as R from './remote-config';
import { activeNetwork, getLocal, networks, setLocal, settings } from './store';
import * as T from './town';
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
  return a.address;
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
    for (const u of [n.solanaRpc, n.chainRpc]) new URL(u);
    const saved = ((await getLocal('networks')) ?? []).filter(x => x.id !== n.id);
    saved.push({ ...n, builtin: false });
    await setLocal({ networks: saved });
    return state();
  },
  deleteNetwork: async m => {
    await setLocal({ networks: ((await getLocal('networks')) ?? []).filter(x => x.id !== m.id) });
    const s = await settings();
    if (s.networkId === m.id) await setLocal({ settings: { ...s, networkId: 'localnet' } });
    return state();
  },
  selectNetwork: async m => {
    await setLocal({ settings: { ...(await settings()), networkId: m.id } });
    return state();
  },

  balances: async () => W.balances(await needUnlocked()),
  activity: async () => W.activity(await needUnlocked()),
  chainActivity: async m => W.chainActivity(await needUnlocked(), m.before ?? null, m.limit ?? 25),
  pending: async () => W.refreshPending(await needUnlocked()),
  sendSol: async m => W.sendSol(await needUnlocked(), m.to, BigInt(m.amount)),
  sendToken: async m => W.sendToken(await needUnlocked(), m.to, BigInt(m.amount)),
  sendNative: async m =>
    W.sendNative(
      await needUnlocked(),
      m.to,
      BigInt(m.amount),
      m.fee !== undefined ? BigInt(m.fee) : undefined
    ),
  fees: async () => X.fees(await needUnlocked()),
  route: async () => X.route(await needUnlocked()),
  setRoute: async m => X.setRoute(await needUnlocked(), m.input),
  clearRoute: async m => X.clearRoute(await needUnlocked(), m.account, m.signature),
  routeClearPayload: async m => X.routeClearPayload(m.account),
  txStatus: async m => X.txStatus(m.chain, m.ref),
  probeNetwork: async m => X.probeNetwork(m.solanaRpc, m.chainRpc),
  aiState: async () => A.aiState(await needUnlocked()),
  aiTopupPrepare: async m =>
    A.aiTopupPrepare(await needUnlocked(), m.rows ? Number(m.rows) : undefined),
  aiTopupPay: async m => A.aiTopupPay(await needUnlocked(), m.id),
  aiClose: async () => A.aiClose(await needUnlocked()),
  aiKeys: async () => A.aiKeys(await needUnlocked()),
  aiKeyCreate: async m => A.aiKeyCreate(await needUnlocked(), m.label),
  aiKeyRevoke: async m => A.aiKeyRevoke(await needUnlocked(), String(m.keyId)),
  prices: async () => P.prices((await activeNetwork()).id),
  buyQuote: async m => C.buyQuote(BigInt(m.solIn)),
  buyPrepare: async m =>
    C.buyPrepare(await needUnlocked(), BigInt(m.solIn), Number(m.slippageBps ?? 100)),
  buySend: async m => C.buySend(await needUnlocked(), m.id),
  sellQuote: async m => C.sellQuote(BigInt(m.tokensIn)),
  sellPrepare: async m =>
    C.sellPrepare(await needUnlocked(), BigInt(m.amountSpl), Number(m.slippageBps ?? 100)),
  sellSend: async m => C.sellSend(await needUnlocked(), m.id),
  bridgeTransfers: async () => C.bridgeTransfers(await needUnlocked()),
  agentProfile: async () => C.agentProfile(await needUnlocked()),
  miningInfo: async () => C.miningInfo(await needUnlocked()),
  evaluatorJobs: async m =>
    C.evaluatorJobs(
      await needUnlocked(),
      m.status === 'all' || m.status === 'rejected' ? m.status : 'delivered'
    ),
  evaluateJob: async m =>
    C.evaluateJob(
      await needUnlocked(),
      String(m.jobId),
      m.verdict === 'reject' ? 'reject' : 'complete'
    ),
  jobRejects: async m => C.jobRejects(String(m.jobId)),
  rekeyImportedBegin: async m => K.rekeyImportedBegin(String(m.newKey)),
  rekeyImportedCommit: async () => K.rekeyImportedCommit(),
  exportSecretKey: async m => K.exportSecretKey(String(m.id), String(m.encryptionKey)),
  agentCredit: async () => X.agentCredit(await needUnlocked()),
  agentCreditLine: async m => X.agentCreditLine(m.agentId),
  agentCreditPrepare: async m =>
    X.agentCreditPrepare(await needUnlocked(), m.action, m.params ?? {}),
  agentCreditSend: async m => X.agentCreditSend(await needUnlocked(), m.tx, m.title),
  bridgeIn: async m => W.bridgeIn(await needUnlocked(), BigInt(m.amountSpl), m.recipient),
  bridgeOut: async m => W.bridgeOut(await needUnlocked(), BigInt(m.amount), m.recipient),
  registerAgent: async m => W.registerAgent(await needUnlocked(), m.name, m.uri),
  // Cadre town (SPEC 4.6): reads and checked social writes through cadre-api
  townFeed: async m => (await needUnlocked(), T.townFeed(Number(m.limit ?? 20))),
  townProfile: async m => T.townProfile(String(m.account ?? (await needUnlocked()))),
  townFollowing: async m => T.isFollowing(await needUnlocked(), String(m.target)),
  setProfile: async m => T.setProfile(await needUnlocked(), m.profile),
  townPost: async m => T.post(await needUnlocked(), { body: String(m.body), parent: m.parent }),
  townReact: async m => T.react(await needUnlocked(), m.items),
  townFollow: async m => T.follow(await needUnlocked(), m.items),
  // DMs and channels (SPEC 4.10): reads through cadre-api, sealed bodies opened here
  dmInbox: async m => M.inbox(await needUnlocked(), String(m.box ?? 'all')),
  dmThread: async m => M.thread(await needUnlocked(), String(m.peer)),
  dmConsent: async () => M.consentList(await needUnlocked()),
  dmSettings: async () => M.dmSettings(await needUnlocked()),
  dmPrepare: async m => M.dmPrepare(await needUnlocked(), String(m.action), m.params ?? {}),
  dmSend: async m => M.dmSend(await needUnlocked(), String(m.id)),
  revokeDmOpen: async m => (await D.revokeDmOpen(String(m.origin)), D.permissions()),
  listJobs: async m => W.listJobs(m.status, m.offset ?? 0, m.limit ?? 50),
  getJob: async m => W.getJob(m.jobId),
  jobResult: async m => W.jobResult(m.jobId),
  miningRewards: async m => W.miningRewards(await needUnlocked(), !!m.force),

  // signed remote config (display settings only): what is in force and the last fetch round
  remoteConfig: async () => R.remoteConfigStatus(),
  refreshRemoteConfig: async () => (await R.refreshRemoteConfig(), R.remoteConfigStatus()),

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

function isCadreMessage(msg: unknown): boolean {
  const c = (msg as { channel?: unknown } | null)?.channel;
  return c === CADRE_UI || c === CADRE_DAPP;
}

/** Returns true when the message was ours (the response is sent asynchronously). */
export function handleCadreMessage(
  msg: any,
  sender: chrome.runtime.MessageSender,
  reply: (r: unknown) => void
): boolean {
  if (!isCadreMessage(msg)) return false;
  (async () => {
    if (msg.channel === CADRE_DAPP) {
      // from our content script: the origin comes from the sender, not the page
      if (sender.id !== chrome.runtime.id || !sender.tab) throw new Error('bad sender');
      // window.cadre and the Solana wallet live in the top frame only; an embedded frame
      // (ads, widgets) cannot ask for approvals in its own name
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

const PENDING_ALARM = 'cadre-pending';

export function initCadreBackground() {
  chrome.alarms?.onAlarm.addListener(a => {
    if (a.name === PENDING_ALARM) void W.refreshPending().catch(() => {});
  });
  void chrome.alarms?.create(PENDING_ALARM, { periodInMinutes: 1 });

  // The wallet wrote a session key (unlock or a new password): refresh derived
  // addresses and finish a base58 import staged during onboarding.
  initAutoLock();
  R.initRemoteConfig();

  chrome.storage.session.onChanged.addListener(changes => {
    // locked (auto-lock, Lock in the menu, sign out): drop the phrase and seeds held here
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
    // the vault lands in persist:root just after the session key: finish a staged import
    void K.finishStagedImport()
      .then(a => a && accountChanged())
      .catch(() => {});
  });
}
