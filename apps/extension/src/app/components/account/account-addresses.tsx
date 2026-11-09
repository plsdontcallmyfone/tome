import { truncateMiddle } from '@cadre/utils';

import { shortCx } from '@shared/cadre/core/cx-address';

/** The wallet's two-address caption: the Cadre chain address in its Cx form, the Solana one in
 *  base58 (one ed25519 key is the account on both chains). */
export function accountAddresses(address: string) {
  return `Cadre ${shortCx(address)} • Native ${truncateMiddle(address, 4)}`;
}
