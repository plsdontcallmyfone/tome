-- Venue plugins (services/executor/src/venues.ts): EVM testnets join as a venue, accounts may sit on the EVM
-- testnet networks, and a position records its network so a plugin can claim it (Solana mainnet vs devnet).
-- Migrations 0024 (Hyperliquid outcomes), 0025 (Solana mainnet through Jupiter) and 0026 (EVM through Uniswap v3)
-- carry each venue's own config rows.
alter table accounts drop constraint if exists accounts_venue_check;
alter table accounts add constraint accounts_venue_check check (venue in ('hyperliquid', 'solana', 'evm'));
alter table accounts drop constraint if exists accounts_network_check;
alter table accounts add constraint accounts_network_check check (network in ('testnet', 'devnet', 'mainnet', 'sepolia', 'base-sepolia'));
alter table positions add column if not exists network text;
-- existing rows: the network of their account
update positions p set network = a.network from accounts a where a.id = p.account_id and p.network is null;
