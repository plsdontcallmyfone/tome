-- Move USDC to Hyperliquid by Circle CCTP V2 (owner decision 2026-12-27), replacing the legacy Bridge2 as the default.
-- The device builds, signs and sends both transactions (USDC approve of exactly the amount, then
-- TokenMessengerV2.depositForBurnWithHook) from Arbitrum, Base or Ethereum; tome's server only hands out these
-- public settings through GET /api/wallet-config. Every row is admin-editable. The contract addresses and domains are
-- ALSO pinned in the device code (CCTP_PINNED in packages/vault/src/withdraw.ts), which refuses settings that differ:
-- change both together.
--
-- Sources, read 2026-12-27:
--   https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/bridge2
--     "CCTP is the preferred method for minting USDC natively on the Hyperliquid L1." "CCTP supports more chains and
--     functionality. The legacy bridge is deprecated." It points to https://github.com/circlefin/hyperevm-circle-contracts
--   https://developers.circle.com/cctp/concepts/cctp-on-hypercore
--     standard CCTP to HyperEVM, then the burn's hook makes the CctpForwarder deposit into the CoreDepositWallet,
--     which credits HyperCore. "HyperCore deposits and withdrawals are supported to/from any CCTP-supported
--     blockchain." "There is no minimum deposit amount." New accounts: "a one-time 1 USDC activation fee, managed
--     entirely by the Hyperliquid protocol", charged on the first outbound action, not on the deposit.
--   https://developers.circle.com/cctp/howtos/transfer-usdc-from-ethereum-to-hypercore
--     approve TokenMessengerV2, then depositForBurnWithHook with destinationDomain 19, mintRecipient and
--     destinationCaller = CctpForwarder, maxFee = protocol fee + forwarding fee, minFinalityThreshold 1000, hookData
--     ("cctp-forward", version 0, length 24, recipient, destination dex). "the same steps apply to any EVM chain that
--     supports CCTP via TokenMessengerV2". Fee query: /v2/burn/USDC/fees/<src>/19?forward=true&hyperCoreDeposit=true
--   https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore
--     "deposits credit the perps balance on HyperCore. To deposit to the spot balance, set hyperCoreDestinationDex to
--     4294967295".
--   https://developers.circle.com/cctp/references/hypercore-contract-addresses
--     CctpForwarder (HyperEVM, domain 19) 0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757,
--     CoreDepositWallet 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24
--   https://developers.circle.com/cctp/evm-smart-contracts
--     TokenMessengerV2 0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d on Ethereum (domain 0), Arbitrum (3), Base (6),
--     HyperEVM (19)
--   https://developers.circle.com/cctp/concepts/fees
--     maxFee: "Add a small buffer (for example, 10-20%)"; "Do not hardcode fee values": the device reads the fee
--     from the Iris API at every quote (https://iris-api.circle.com, answers with access-control-allow-origin *).
--   https://developers.circle.com/cctp/concepts/finality-and-block-confirmations
--     Fast Transfer average attestation: Ethereum ~20 seconds, Arbitrum ~8 seconds, Base ~8 seconds.
--
-- Checked read-only on chain 2026-12-27 (public RPCs): TokenMessengerV2 has code on Arbitrum, Base and Ethereum; the
-- localDomain of its MessageTransmitterV2 is 3, 6 and 0; remoteTokenMessengers(19) is TokenMessengerV2; the
-- TokenMinterV2 burn limit per message is 10,000,000 USDC on each. On HyperEVM (chain id 999): CctpForwarder has
-- code, tokenMessenger() is TokenMessengerV2, tokenToForwardingAddress(USDC 0xb88339CB7199b77E23DB6E890353E22632Ba630f)
-- is the CoreDepositWallet, MessageTransmitterV2.localDomain() is 19, and the forwarder logged 23 events in the last
-- 900 blocks (in use). Live fee quotes the same day: Arbitrum fast 0 bps + 200000 forwarding (0.20 USDC flat),
-- Base fast 1.3 bps + 228949/241579/254208 (low/med/high), Ethereum fast 1 bp + the same forwarding levels.
--
-- hl.deposit_route: 'cctp' (default) or 'bridge2' (the legacy Bridge2 transfer on Arbitrum, rows in 0040).
insert into config (key, value) values
  ('hl.deposit_route', '"cctp"'),
  ('hl.activation_fee_usdc', '1'),
  ('cctp.fee_api', '"https://iris-api.circle.com/v2/burn/USDC/fees"'),
  ('cctp.finality_threshold', '1000'),
  ('cctp.fee_buffer_pct', '20'),
  ('cctp.forward_fee_level', '"high"'),
  ('cctp.hypercore.domain', '19'),
  ('cctp.hypercore.forwarder', '"0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757"'),
  ('cctp.hypercore.core_deposit_wallet', '"0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24"'),
  ('cctp.hypercore.destination_dex', '0'),
  ('cctp.arbitrum.domain', '3'),
  ('cctp.arbitrum.token_messenger', '"0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d"'),
  ('cctp.arbitrum.eta_secs', '8'),
  ('cctp.base.domain', '6'),
  ('cctp.base.token_messenger', '"0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d"'),
  ('cctp.base.eta_secs', '8'),
  ('cctp.ethereum.domain', '0'),
  ('cctp.ethereum.token_messenger', '"0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d"'),
  ('cctp.ethereum.eta_secs', '20')
on conflict (key) do nothing;
