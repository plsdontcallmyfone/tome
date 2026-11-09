// Types shared by the background, popup, side panel and approval window.
import type { Network } from './networks';
import type { Summary } from './summary';

export interface PublicAccount {
  id: string;
  name: string;
  /** Solana address (base58) */
  address: string;
  /** EVM address (checksummed); derived accounts only, imported Solana keys have none */
  evmAddress?: string;
  source: 'mnemonic' | 'imported' | 'generated';
  index?: number;
}

export interface Settings {
  networkId: string;
  /** lock after this many minutes of system idle (and on screen lock); 0 = never */
  autoLockMinutes: number;
  /** 1 once the auto-lock default (15 min) applies */
  autoLockV?: number;
  theme: 'system' | 'light' | 'dark';
}

/** A site connected to the wallet (window.ethereum / Solana Wallet Standard). */
export interface Permission {
  origin: string;
  solana: boolean;
  evm: boolean;
  /** Solana address of the account the site is connected to */
  account: string;
  grantedAt: number;
  lastUsed: number;
}

export type ChainSide = 'solana' | 'evm';

export interface ActivityItem {
  id: string;
  account: string;
  network: string;
  chain: ChainSide;
  kind: string;
  title: string;
  detail?: string;
  /** Solana signature */
  ref: string;
  status: 'pending' | 'confirmed' | 'failed';
  error?: string;
  amount?: string;
  at: number;
  origin?: string;
}

export interface WalletState {
  initialized: boolean;
  locked: boolean;
  accounts: PublicAccount[];
  selected: PublicAccount | null;
  network: Network;
  networks: Network[];
  settings: Settings;
  pendingApprovals: number;
}

/** USD per whole SOL; null while the price source is unreachable. */
export interface Prices {
  solUsd: number | null;
}

export interface Balances {
  sol: string | null;
  errors: { solana?: string };
}

export type ApprovalKind =
  | 'connect'
  | 'solana-sign'
  | 'solana-sign-send'
  | 'solana-message'
  | 'evm-message'
  | 'evm-typed-data'
  | 'login-message';

export interface ApprovalRequest {
  id: string;
  kind: ApprovalKind;
  /** the requesting site, or the extension itself (chrome-extension://...) for its own pages */
  origin: string;
  favicon?: string;
  /** Solana address, or the EVM address for evm-* kinds */
  account: string;
  network: string;
  summary: Summary | null;
  /** for connect */
  chains?: ChainSide[];
  /** the request comes from tome's own side panel or wallet pages, not a website */
  internal?: boolean;
  createdAt: number;
}

/** Hyperliquid clearinghouse state for the HL tab (subset of POST /info clearinghouseState). */
export interface HlState {
  address: string;
  accountValue: string;
  withdrawable: string;
  positions: {
    coin: string;
    szi: string;
    entryPx: string | null;
    unrealizedPnl: string;
    positionValue: string;
  }[];
  /** tome's view of the connection (GET /api/hl/status), null when the tome API is unreachable */
  tome: {
    connected: boolean;
    ready: boolean;
    agentValidUntil?: number | null;
    error?: string;
  } | null;
  error?: string;
}
