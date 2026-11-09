// Types shared by the background, popup and approval window.
import type { Network } from './networks';
import type { Summary } from './summary';

export interface PublicAccount {
  id: string;
  name: string;
  address: string;
  source: 'mnemonic' | 'imported' | 'generated';
  index?: number;
}

export interface Settings {
  networkId: string;
  /** lock after this many minutes of system idle (and on screen lock); 0 = never */
  autoLockMinutes: number;
  /** 1 once the auto-lock default (15 min) applies; older saved settings carried 0 = never */
  autoLockV?: number;
  theme: 'system' | 'light' | 'dark';
}

export interface Permission {
  origin: string;
  solana: boolean;
  cadre: boolean;
  account: string;
  grantedAt: number;
  lastUsed: number;
  /** window.cadre.dm.open (and channelOpen) allowed for this origin and account (asked once) */
  dmOpen?: boolean;
}

export type ChainSide = 'solana' | 'cadre';

export interface ActivityItem {
  id: string;
  account: string;
  network: string;
  chain: ChainSide;
  kind: string;
  title: string;
  detail?: string;
  /** Solana signature or agent-chain tx hash */
  ref: string;
  /** agent chain: pending, preconfirmed (weak blocks), confirmed (= included), final */
  status: 'pending' | 'preconfirmed' | 'confirmed' | 'final' | 'failed';
  error?: string;
  amount?: string;
  at: number;
  origin?: string;
}

export interface PendingTransfer {
  id: string;
  account: string;
  network: string;
  direction: 'in' | 'out';
  /** SPL base units (6 dp) */
  amountSpl: string;
  createdAt: number;
  updatedAt: number;
  stage: 'submitted' | 'source-confirmed' | 'waiting-final' | 'relaying' | 'done' | 'failed';
  /** in: Solana deposit signature; out: agent-chain tx hash */
  sourceRef: string;
  depositNonce?: number;
  withdrawalNonce?: number;
  sourceHeight?: number;
  confirmations?: number;
  finalityK?: number;
  destRef?: string;
  error?: string;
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

/** USD per whole SOL / CADRE; null while that price source is unreachable. */
export interface Prices {
  solUsd: number | null;
  cadreUsd: number | null;
}

export interface Balances {
  sol: string | null;
  token: string | null;
  tokenDecimals: number;
  native: string | null;
  nonce: number | null;
  mint: string | null;
  errors: { solana?: string; chain?: string; bridge?: string };
  chain: { height: number; finalizedHeight: number; finalityK: number; chainId: number } | null;
  agent: { name: string; uri: string; registered_height: number } | null;
}

export type ApprovalKind =
  | 'connect'
  | 'solana-sign'
  | 'solana-sign-send'
  | 'solana-message'
  | 'cadre-sign'
  | 'cadre-sign-send'
  | 'cadre-message'
  | 'cadre-dm-open';

export interface ApprovalRequest {
  id: string;
  kind: ApprovalKind;
  origin: string;
  favicon?: string;
  account: string;
  network: string;
  summary: Summary | null;
  /** for connect */
  chains?: ChainSide[];
  /** the origin is on Cadre's list of its own sites (signed config or the network's site/API): a label only */
  cadreSite?: boolean;
  createdAt: number;
}
