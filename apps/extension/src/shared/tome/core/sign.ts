// Message signing for sites (Wallet Standard solana:signMessage): raw ed25519 over the
// message, as every Solana wallet does, but refused when the bytes parse as a Solana
// transaction message (a site must use signTransaction for those, so the user sees them decoded).
import { parseMessage } from '../solana/tx';
import { signRaw } from './crypto';

export function looksLikeSolanaTx(msg: Uint8Array): boolean {
  try {
    const p = parseMessage(msg);
    return p.header.numRequiredSignatures > 0 && p.staticKeys.length > 0;
  } catch {
    return false;
  }
}

export function signSolanaMessage(seed: Uint8Array, msg: Uint8Array): Uint8Array {
  if (looksLikeSolanaTx(msg))
    throw new Error('refused: this message is a transaction; use signTransaction');
  return signRaw(seed, msg);
}
