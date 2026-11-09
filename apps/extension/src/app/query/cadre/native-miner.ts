// The miner on this computer, through Chrome native messaging: host `ag.cadre.miner`
// (~/pearl-sol services/miner/src/bin/cadre-miner-host.rs, installed by install-miner.sh
// --extension-id). The wallet only sends the payout ADDRESS; no key reaches the miner.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export const MINER_HOST = 'ag.cadre.miner';
const PERMISSION = { permissions: ['nativeMessaging'] } as chrome.permissions.Permissions;

/** One pearl-miner JSON log line (`event` plus its fields). */
export type MinerEvent = Record<string, any> & { event: string };

export interface MinerStatus {
  ok: true;
  host_version: string;
  miner_installed: boolean;
  miner_path: string;
  cores: number;
  running: boolean;
  pid: number | null;
  config: {
    payout: string;
    threads: number;
    rpc: string[];
    pool: string | null;
    started_at: number;
  } | null;
  log: {
    start: MinerEvent | null;
    stats: MinerEvent | null;
    job: MinerEvent | null;
    stop: MinerEvent | null;
    blocks: MinerEvent[];
    errors: MinerEvent[];
    raw_tail: string[];
  } | null;
}

export type NativeMinerState =
  | { kind: 'no-permission' }
  | { kind: 'no-host'; message: string }
  | { kind: 'host'; status: MinerStatus };

export async function hasMinerPermission() {
  try {
    return await chrome.permissions.contains(PERMISSION);
  } catch {
    return false;
  }
}

/** Must run from a click: Chrome shows its own permission prompt. */
export async function requestMinerPermission() {
  return chrome.permissions.request(PERMISSION);
}

function send(msg: object): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!chrome.runtime.sendNativeMessage) {
      reject(new Error('Native messaging is not allowed yet'));
      return;
    }
    chrome.runtime.sendNativeMessage(MINER_HOST, msg, reply => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else if (!reply?.ok) reject(new Error(reply?.error ?? 'The miner host gave no answer'));
      else resolve(reply);
    });
  });
}

/** Chrome's wording when the host manifest is missing or does not list this extension. */
const isMissingHost = (m: string) =>
  /not found|forbidden|not allowed|exited|failed to start/i.test(m);

async function readState(): Promise<NativeMinerState> {
  if (!(await hasMinerPermission())) return { kind: 'no-permission' };
  try {
    return { kind: 'host', status: (await send({ cmd: 'status' })) as MinerStatus };
  } catch (e) {
    const message = (e as Error).message;
    if (isMissingHost(message)) return { kind: 'no-host', message };
    throw e;
  }
}

const key = ['cadre', 'native-miner'] as const;

export function useNativeMiner() {
  return useQuery({
    queryKey: key,
    queryFn: readState,
    refetchInterval: q =>
      q.state.data?.kind === 'host' && q.state.data.status.running ? 3000 : 15000,
  });
}

export interface StartMinerArgs {
  payout: string;
  threads: number;
  rpc: string[];
  pool?: string;
}

export function useMinerActions() {
  const qc = useQueryClient();
  const done = (s: MinerStatus) => qc.setQueryData(key, { kind: 'host', status: s });
  const start = useMutation({
    mutationFn: (a: StartMinerArgs) => send({ cmd: 'start', ...a }) as Promise<MinerStatus>,
    onSuccess: done,
  });
  const stop = useMutation({
    mutationFn: () => send({ cmd: 'stop' }) as Promise<MinerStatus>,
    onSuccess: done,
  });
  const connect = useMutation({
    mutationFn: async () => {
      if (!(await requestMinerPermission())) throw new Error('Permission was not given');
      return readState();
    },
    onSuccess: s => qc.setQueryData(key, s),
  });
  return { start, stop, connect };
}

/** The installer command that registers this wallet (its own extension id) with the host. */
export function walletInstallCommand(siteUrl: string) {
  return siteUrl
    ? `curl -fsSL ${siteUrl}/install-miner.sh | bash -s -- --wallet-only --extension-id ${chrome.runtime.id}`
    : '';
}
