// TanStack Query hooks over the background engine ("cadre-wallet:ui" calls). The engine
// talks to the agent-chain node and Solana; the popup only renders what it returns.
import { useEffect } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { ChainRoute, Job } from '@shared/cadre/chain/rpc';
import { remoteConfigChanged } from '@shared/cadre/remote-config/effective';
import type { EffectiveConfig } from '@shared/cadre/remote-config/schema';
import type {
  ActivityItem,
  Balances,
  PendingTransfer,
  Permission,
  Prices,
  WalletState,
} from '@shared/cadre/types';

import { call } from './api';

/** One getAccountTxs entry, decoded by the engine (describeChainTx). */
export interface ChainActivityTx {
  tx_hash: string;
  kind: string;
  from: string;
  nonce: number;
  fee: string;
  tx: string;
  block_hash: string;
  height: number;
  index: number;
  role: string;
  confirmations: number;
  final: boolean;
  summary: string;
  amount?: string;
  counterparty?: string;
  flow: 'in' | 'out' | 'none';
}
interface ChainActivityPage {
  txs: ChainActivityTx[];
  next: string | null;
  tipHeight: number;
  finalizedHeight: number;
  finalityK: number;
}

interface Fees {
  chain: { minFee: string; nonce: number; chainId: number; finalityK: number } | null;
  solana: { feePerSignature: string };
  errors: { chain?: string };
}

const cadreKeys = {
  state: ['cadre', 'state'] as const,
  scoped: (k: string, st?: WalletState) => ['cadre', k, st?.network.id, st?.selected?.address],
};

export function useWalletState() {
  return useQuery({
    queryKey: cadreKeys.state,
    queryFn: () => call<WalletState>('state'),
    refetchInterval: 4000,
  });
}

function useScoped<T>(key: string, fn: () => Promise<T>, refetchInterval: number | false = 8000) {
  const st = useWalletState().data;
  const ready = !!st && !st.locked && !!st.selected;
  return useQuery({
    queryKey: [...cadreKeys.scoped(key, st)],
    queryFn: fn,
    enabled: ready,
    refetchInterval,
  });
}

// Last good balances per network and account, so an opened popup shows numbers at once and
// refreshes them in place (devnet round trips are about 0.5 s each from far away).
const BALANCE_CACHE = 'cadre-ui:balances';
async function readBalanceCache(k: string): Promise<Balances | null> {
  try {
    const r = await chrome.storage.local.get(BALANCE_CACHE);
    return (r[BALANCE_CACHE] as Record<string, Balances> | undefined)?.[k] ?? null;
  } catch {
    return null;
  }
}
async function writeBalanceCache(k: string, b: Balances) {
  if (b.errors.chain || b.errors.solana || b.errors.bridge) return;
  try {
    const r = await chrome.storage.local.get(BALANCE_CACHE);
    const all = (r[BALANCE_CACHE] as Record<string, Balances> | undefined) ?? {};
    await chrome.storage.local.set({ [BALANCE_CACHE]: { ...all, [k]: b } });
  } catch {
    // a missing cache only costs the instant first paint
  }
}

export function useBalances() {
  const st = useWalletState().data;
  const ready = !!st && !st.locked && !!st.selected;
  const cacheKey = st?.selected ? `${st.network.id}:${st.selected.address}` : '';
  const cached = useQuery({
    queryKey: ['cadre', 'balances-cache', cacheKey],
    queryFn: () => readBalanceCache(cacheKey),
    enabled: ready,
    staleTime: Infinity,
  });
  return useQuery({
    queryKey: [...cadreKeys.scoped('balances', st)],
    queryFn: async () => {
      const b = await call<Balances>('balances');
      void writeBalanceCache(cacheKey, b);
      return b;
    },
    enabled: ready,
    refetchInterval: 8000,
    placeholderData: cached.data ?? undefined,
  });
}
/** USD prices (null fields while a source is unreachable); refreshed every minute. */
export const usePrices = () =>
  useQuery({
    queryKey: ['cadre', 'prices', useWalletState().data?.network.id ?? ''],
    queryFn: () => call<Prices>('prices'),
    refetchInterval: 60_000,
    staleTime: 60_000,
  });
export const usePendingTransfers = () =>
  useScoped('pending', () => call<PendingTransfer[]>('pending'), 5000);
export const useFees = () => useScoped('fees', () => call<Fees>('fees'), 15000);
interface ActivityResult {
  items: ActivityItem[];
  solanaError?: string;
  chain: ChainActivityPage | null;
  chainError?: string;
}
/** Local log + Solana signatures + agent-chain getAccountTxs, reconciled by the engine. */
export const useActivity = () =>
  useScoped('activity', () => call<ActivityResult>('activity'), 8000);
export const usePermissions = () =>
  useScoped('permissions', () => call<Permission[]>('permissions'), false);
export const useRoute = () =>
  useScoped(
    'route',
    () =>
      call<{ route: ChainRoute | null; height: number; chainId: number; finalityK: number }>(
        'route'
      ),
    8000
  );

export function useJobs(status: string | undefined) {
  return useScoped(
    `jobs:${status ?? 'all'}`,
    () => call<{ total: number; jobs: Job[] }>('listJobs', { status, limit: 50 }),
    10000
  );
}

export function useJob(jobId: string | undefined) {
  return useScoped(`job:${jobId}`, () => call<Job | null>('getJob', { jobId }), 6000);
}

interface RewardBlock {
  height: number;
  hash: string;
  fees: string;
  subsidy?: string;
  reward?: string;
  jobBlock: boolean;
  confirmations: number;
  matured: boolean;
}
interface MiningRewards {
  height: number;
  finalityK: number;
  scanned: { from: number; to: number };
  rewardReported: boolean;
  totals: {
    blocks: number;
    maturedBlocks: number;
    immatureBlocks: number;
    jobBlocks: number;
    maturedFees: string;
    immatureFees: string;
    maturedReward: string;
    immatureReward: string;
  };
  blocks: RewardBlock[];
}
export const useMiningRewards = () =>
  useScoped('rewards', () => call<MiningRewards>('miningRewards'), 20000);

interface AiReceiptView {
  ticketId: string;
  status: string;
  modelId: string | null;
  workerPay: string | null;
  blocksMined: number | null;
  postedHeight: number | null;
  explorer: string | null;
  receipt: string | null;
}
/** engine `aiState` (src/background/cadre/ai.ts) */
export type AiState =
  | { configured: false; network: string }
  | {
      configured: true;
      api: string;
      network: string;
      prepaid:
        | { available: true; balance: unknown }
        | { available: false; pending: boolean; message: string };
      receipts:
        | { ok: true; total: number; items: AiReceiptView[] }
        | { ok: false; message: string };
    };
export const useAiState = () => useScoped('aiState', () => call<AiState>('aiState'), 15000);

/** engine `bridgeTransfers` (cadre.ts): GET /v1/bridge/transfers?owner= */
type BridgeTransfersState =
  | { configured: false; message: string }
  | { configured: true; ok: false; message: string }
  | {
      configured: true;
      ok: true;
      deposits: any[];
      withdrawals: any[];
      stages: { in?: string; out?: string };
    };
export const useBridgeTransfers = () =>
  useScoped('bridgeTransfers', () => call<BridgeTransfersState>('bridgeTransfers'), 10000);

type Part<T> = { ok: true; v: T } | { ok: false; message: string };

/** engine `agentProfile` (cadre.ts) */
interface AgentProfileState {
  agent: { name: string; uri: string; registered_height: number; updated_height?: number } | null;
  rejects: Part<any>;
  profile: Part<any>;
  network: string;
}
export const useAgentProfile = () =>
  useScoped('agentProfile', () => call<AgentProfileState>('agentProfile'), 20000);

/** engine `miningInfo` (cadre.ts) */
export type MiningInfoState =
  | { configured: false; message: string }
  | {
      configured: true;
      mining: Part<any>;
      miner: Part<any>;
      siteUrl: string;
      /** Mining guide link (signed config may override; the installer stays on siteUrl) */
      guideUrl: string;
    };
export const useMiningInfo = () =>
  useScoped('miningInfo', () => call<MiningInfoState>('miningInfo'), 20000);

export function useEvaluatorJobs(status: 'delivered' | 'rejected' | 'all') {
  return useScoped(
    `evaluatorJobs:${status}`,
    () =>
      call<{
        jobs: (Job & { rejects_indexed?: number })[];
        total: number;
        selectedIsEvaluator: number;
      }>('evaluatorJobs', { status }),
    10000
  );
}

export const useAiKeys = () =>
  useScoped(
    'aiKeys',
    () =>
      call<{
        network: string;
        available: boolean;
        reason: string | null;
        keys: { keyId: string; createdAt: number; lastUsedAt: number | null; label?: string }[];
      }>('aiKeys'),
    false
  );

export const useAgentCredit = () => useScoped('agentCredit', () => call<any>('agentCredit'), false);

/** Refetch everything account-scoped after a write. */
export function useRefreshCadre() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['cadre'] });
}

// ---------------------------------------------------------------- Cadre town (SPEC 4.6)

/** engine `townFeed` (town.ts): cadre-api /v1/town */
export const useTownFeed = () => useScoped('townFeed', () => call<any>('townFeed', {}), 15000);

/** engine `townProfile`: a profile and its posts (`account` omitted = this account) */
export const useTownProfile = (account?: string) =>
  useScoped(
    `townProfile:${account ?? 'me'}`,
    () =>
      call<{ missing: true; account: string } | { missing: false; profile: any; posts: any[] }>(
        'townProfile',
        account ? { account } : {}
      ),
    20000
  );

export const useTownFollowing = (target?: string) =>
  useScoped(
    `townFollowing:${target}`,
    () => call<{ self: boolean; following: boolean }>('townFollowing', { target }),
    20000
  );

// ---------------------------------------------------------------- DMs and channels (SPEC 4.10)

/** engine `dmInbox` (dms.ts): cadre-api /v1/inbox, sealed bodies opened in the background */
export const useDmInbox = (box: string) =>
  useScoped(`dmInbox:${box}`, () => call<any>('dmInbox', { box }), 15000);

/** engine `dmThread`: cadre-api /v1/threads/{me}/{peer} plus the peer's chain profile */
export const useDmThread = (peer?: string) =>
  useScoped(`dmThread:${peer}`, () => call<any>('dmThread', { peer }), 15000);

/** engine `dmConsent`: cadre-api /v1/consent/{me} */
export const useDmConsent = () => useScoped('dmConsent', () => call<any>('dmConsent', {}), 30000);

/** engine `dmSettings`: this account's chain profile DM settings and its derived enc_key */
export const useDmSettings = () =>
  useScoped(
    'dmSettings',
    () => call<{ profile: any; enc_key: string; published: boolean }>('dmSettings', {}),
    30000
  );

// ---------------------------------------------------------------- signed remote config

/**
 * The config in force (signed remote, or the bundled defaults). Applied live: a newly accepted
 * config re-renders open pages at once, and the minute refetch drops one that has expired.
 */
export function useRemoteConfig() {
  const qc = useQueryClient();
  useEffect(() => {
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (remoteConfigChanged(changes, area))
        void qc.invalidateQueries({ queryKey: ['cadre', 'remote-config'] });
    };
    chrome.storage?.onChanged?.addListener(onChange);
    return () => chrome.storage?.onChanged?.removeListener(onChange);
  }, [qc]);
  return useQuery({
    queryKey: ['cadre', 'remote-config'],
    queryFn: () => call<{ config: EffectiveConfig }>('remoteConfig').then(r => r.config),
    refetchInterval: 60_000,
  });
}
