// The key vault of this browser: trading keys encrypted with the user's password in the extension's own
// storage. tome's server never sees a key; it prepares an order and this vault signs it (docs/VAULT.md).
import { chromeStorage, createVault } from '@tome/vault';

export const vault = createVault(chromeStorage());
// closing the panel locks it: nothing stays unlocked in a page nobody is looking at
vault.lockOnHide(document);

export const KIND_WORDS = {
  hl_api: 'Hyperliquid API key',
  evm_pk: 'EVM private key',
  sol_pk: 'Solana private key',
} as const;
export type KeyKind = keyof typeof KIND_WORDS;

/** Networks a key of each kind can be imported for (test networks only for now). */
export const NETWORKS: Record<KeyKind, { id: string; label: string }[]> = {
  hl_api: [{ id: 'hyperliquid:testnet', label: 'Hyperliquid testnet' }],
  evm_pk: [
    { id: 'hyperliquid:testnet', label: 'Hyperliquid testnet' },
    { id: 'evm:sepolia', label: 'Sepolia' },
    { id: 'evm:base-sepolia', label: 'Base Sepolia' },
  ],
  sol_pk: [{ id: 'solana:devnet', label: 'Solana devnet' }],
};

export const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
