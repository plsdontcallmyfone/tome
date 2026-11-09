// TanStack Query hooks over the background engine ("tome:ui" calls). The engine talks to
// Solana, Hyperliquid and the tome API; the wallet pages only render what it returns.
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  ActivityItem,
  Balances,
  HlState,
  Permission,
  Prices,
  WalletState,
} from '@shared/tome/types';

import { call } from './api';

/** Solana's base fee per signature (lamports); priority fees are not set by this wallet. */
const SOLANA_FEE_PER_SIGNATURE = '5000';

const walletKeys = {
  state: ['wallet', 'state'] as const,
  scoped: (k: string, st?: WalletState) => ['wallet', k, st?.network.id, st?.selected?.address],
};

export function useWalletState() {
  return useQuery({
    queryKey: walletKeys.state,
    queryFn: () => call<WalletState>('state'),
    refetchInterval: 4000,
  });
}

function useScoped<T>(key: string, fn: () => Promise<T>, refetchInterval: number | false = 8000) {
  const st = useWalletState().data;
  const ready = !!st && !st.locked && !!st.selected;
  return useQuery({
    queryKey: [...walletKeys.scoped(key, st)],
    queryFn: fn,
    enabled: ready,
    refetchInterval,
  });
}

// Last good balances per network and account, so an opened page shows numbers at once and
// refreshes them in place.
const BALANCE_CACHE = 'tome-ui:balances';
async function readBalanceCache(k: string): Promise<Balances | null> {
  try {
    const r = await chrome.storage.local.get(BALANCE_CACHE);
    return (r[BALANCE_CACHE] as Record<string, Balances> | undefined)?.[k] ?? null;
  } catch {
    return null;
  }
}
async function writeBalanceCache(k: string, b: Balances) {
  if (b.errors.solana) return;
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
    queryKey: ['wallet', 'balances-cache', cacheKey],
    queryFn: () => readBalanceCache(cacheKey),
    enabled: ready,
    staleTime: Infinity,
  });
  return useQuery({
    queryKey: [...walletKeys.scoped('balances', st)],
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

/** USD price of SOL (null while every source is unreachable); refreshed every minute. */
export const usePrices = () =>
  useQuery({
    queryKey: ['wallet', 'prices', useWalletState().data?.network.id ?? ''],
    queryFn: () => call<Prices>('prices'),
    refetchInterval: 60_000,
    staleTime: 60_000,
  });

/** Fee data for the send form: Solana's per-signature base fee. */
export const useFees = () =>
  useQuery({
    queryKey: ['wallet', 'fees'],
    queryFn: async () => ({ solana: { feePerSignature: SOLANA_FEE_PER_SIGNATURE } }),
    staleTime: Infinity,
  });

interface ActivityResult {
  items: ActivityItem[];
  solanaError?: string;
}
/** Local log + Solana signatures, reconciled by the engine. */
export const useActivity = () =>
  useScoped('activity', () => call<ActivityResult>('activity'), 8000);
export const usePermissions = () =>
  useScoped('permissions', () => call<Permission[]>('permissions'), false);

/** Hyperliquid account of the selected account's EVM address, plus tome's connection state. */
export const useHlState = () => useScoped('hl', () => call<HlState>('hlState'), 15000);

/** Refetch everything account-scoped after a write. */
export function useRefreshWallet() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['wallet'] });
}
