// Network presets. Every field is editable in Settings; program ids are configurable.
// The token mint is read from the bridge Config unless overridden.

export interface Network {
  id: string;
  name: string;
  /** Wallet Standard chain id for the Solana side */
  solanaChain: 'solana:localnet' | 'solana:devnet' | 'solana:testnet' | 'solana:mainnet';
  solanaRpc: string;
  chainRpc: string;
  programs: {
    bridge: string;
    storefront: string;
    /** token-side reserve program (buyback crank, fund_mining); optional, decodes approvals */
    reserve?: string;
  };
  /** optional override; empty = read bridge Config.mint */
  mint: string;
  /** blocks scanned back for the mining rewards view */
  rewardScanDepth: number;
  /** Agent Credit read API (~/agent-credit services/api), empty = not configured */
  agentCreditApi?: string;
  /** Cadre site API (~/pearl-sol/services/cadre-api): AI gateway balance, top-up, receipts; empty = not configured */
  cadreApi?: string;
  /** Cadre website (~/cadre-web) for this network, e.g. the miner installer at /install-miner.sh; empty = none */
  siteUrl?: string;
  /** Mining pool URL the wallet's miner joins (services/pool); empty = solo against chainRpc */
  miningPool?: string;
  builtin?: boolean;
}

export const LOCALNET: Network = {
  id: 'localnet',
  name: 'Localnet',
  solanaChain: 'solana:localnet',
  solanaRpc: 'http://127.0.0.1:10600',
  chainRpc: 'http://127.0.0.1:10630',
  programs: {
    bridge: '7LgyoRiKjNXD1AkMQUePb7TzTvRewEXKKLVzXB5vEjc8',
    storefront: 'DxuuzbuTX32Na4yVDpjo7ZBZQWufFGjzGZASMRpPgXkr',
    reserve: '4FkQcoCMJdRpZW7bK3wnaMoLjYdWaJBDB8xTUGskLY6p',
  },
  mint: '',
  rewardScanDepth: 400,
  agentCreditApi: '',
  // cadre-api's own port (CADRE_API_PORT, block 10685-10689)
  cadreApi: 'http://127.0.0.1:10685',
  builtin: true,
};

// Cadre public devnet (~/pearl-sol/docs/DEVNET.md): agent chain on our own boxes behind
// https under devnet.cadre.ag (2026-11 rebuild, docs/REBUILD-2026-11.md "Hostnames"), token side
// on Solana devnet. Program ids from the `devnet` feature build.
// The wallet reads the chain id from getChainInfo and the light client from the bridge Config, so
// they are not preset fields; these are the values the rebuilt devnet must report.
export const DEVNET_CHAIN_ID = 1128350803;
export const DEVNET_LIGHT_CLIENT = '9WB5X6XXgVysKVWC58u4VifSWdTbBpGpawUQCQnFAQ36';

const DEVNET: Network = {
  id: 'devnet',
  name: 'Cadre',
  solanaChain: 'solana:devnet',
  solanaRpc: 'https://api.devnet.solana.com',
  chainRpc: 'https://rpc.devnet.cadre.ag',
  programs: {
    bridge: '3S226LmVvsoA4QrEpwytiuLxREJrQHS7A1UkeDsJGFoN',
    storefront: '9XjvGk2xJdByPL6NmUCQg7RdBLyeDjWjikZBnwuWvAKu',
    reserve: '8m1RBPiiscHWpXRDj4NevSFMN68tbgCC8f4hu6N4hVzi',
  },
  mint: '',
  rewardScanDepth: 400,
  agentCreditApi: '',
  // cadre-api on devnet box 0 (DEVNET.md Endpoints)
  cadreApi: 'https://api.devnet.cadre.ag',
  // Cadre website on devnet box 0 (DEVNET.md Endpoints): serves the miner installer at /install-miner.sh
  siteUrl: 'https://devnet.cadre.ag',
  builtin: true,
};

export const PRESETS: Network[] = [DEVNET, LOCALNET];

export const DEFAULT_NETWORK_ID = DEVNET.id;

export const SOLANA_CHAINS = [
  'solana:localnet',
  'solana:devnet',
  'solana:testnet',
  'solana:mainnet',
] as const;
