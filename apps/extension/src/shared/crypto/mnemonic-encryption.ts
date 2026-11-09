import { deriveEncryptionKey } from './generate-encryption-key';
import { generateRandomHexString } from './generate-random-hex';
import { decryptPhrase, encryptPhrase } from './mnemonic-vault';

interface EncryptMnemonicArgs {
  secretKey: string;
  password: string;
}
export async function encryptMnemonic({ secretKey, password }: EncryptMnemonicArgs) {
  const salt = generateRandomHexString();
  const encryptionKey = await deriveEncryptionKey({ password, salt });
  const encryptedSecretKey = await encryptPhrase(secretKey, encryptionKey);
  return { salt, encryptedSecretKey, encryptionKey };
}

/**
 * Decrypts the vault. A vault without a salt predates the wallet's argon2 key stretching: it is
 * decrypted with the password itself and re-encrypted with an argon2 key.
 */
interface DecryptionMnemonic {
  encryptedSecretKey: string;
  password: string;
  salt?: string;
}
export async function decryptMnemonic({ encryptedSecretKey, password, salt }: DecryptionMnemonic) {
  if (salt) {
    const encryptionKey = await deriveEncryptionKey({ password, salt });
    const secretKey = await decryptPhrase(encryptedSecretKey, encryptionKey);
    return { secretKey, encryptedSecretKey, salt, encryptionKey };
  }
  const secretKey = await decryptPhrase(encryptedSecretKey, password);
  const next = await encryptMnemonic({ secretKey, password });
  return { secretKey, ...next };
}
