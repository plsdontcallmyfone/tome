// Network presets. tome runs on testnets until the owner says mainnet (repo CLAUDE.md).
// Every field is editable in Settings, Networks.

export interface Network {
  id: string;
  name: string;
  /** Wallet Standard chain id for the Solana side */
  solanaChain: 'solana:localnet' | 'solana:devnet' | 'solana:testnet' | 'solana:mainnet';
  solanaRpc: string;
  /** Hyperliquid API base (POST /info, /exchange) */
  hlApi: string;
  /** which Hyperliquid chain hlApi serves; signatures name it ("Testnet" / "Mainnet") */
  hlNetwork: 'testnet' | 'mainnet';
  /** tome API base (chat, Hyperliquid connect, sign-in) */
  tomeApi: string;
  builtin?: boolean;
}

export const TESTNET: Network = {
  id: 'testnet',
  name: 'Testnet',
  solanaChain: 'solana:devnet',
  solanaRpc: 'https://api.devnet.solana.com',
  hlApi: 'https://api.hyperliquid-testnet.xyz',
  hlNetwork: 'testnet',
  tomeApi: 'http://127.0.0.1:12201',
  builtin: true,
};

export const PRESETS: Network[] = [TESTNET];

export const DEFAULT_NETWORK_ID = TESTNET.id;

export const SOLANA_CHAINS = [
  'solana:localnet',
  'solana:devnet',
  'solana:testnet',
  'solana:mainnet',
] as const;

/** Hyperliquid mainnet or testnet (a saved network without the field is testnet). */
export const hlIsMainnet = (n: Network) => n.hlNetwork === 'mainnet';
