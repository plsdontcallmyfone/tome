import { truncateMiddle } from '@kit/utils';

/** The account caption: the Solana address and, for derived accounts, the EVM address. */
export function accountAddresses(address: string, evmAddress?: string) {
  return evmAddress
    ? `Solana ${truncateMiddle(address, 4)} • EVM ${truncateMiddle(evmAddress, 4)}`
    : `Solana ${truncateMiddle(address, 4)}`;
}
