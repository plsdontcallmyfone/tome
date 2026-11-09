import { decryptPhrase } from '@shared/crypto/mnemonic-vault';
import { logger } from '@shared/logger';

import { store } from '@app/store';
import { inMemoryKeyActions } from '@app/store/in-memory-key/in-memory-key.actions';
import { selectDefaultSoftwareKey } from '@app/store/software-keys/software-key.selectors';

export async function initalizeWalletSession(encryptionKey: string) {
  return chrome.storage.session.set({ encryptionKey });
}

export async function clearWalletSession() {
  return chrome.storage.session.remove('encryptionKey');
}

export async function restoreWalletSession() {
  const key = await chrome.storage.session.get(['encryptionKey']);
  if (!key.encryptionKey) return;
  try {
    const currentKey = selectDefaultSoftwareKey(store.getState());
    if (currentKey?.type === 'software') {
      const secretKey = await decryptPhrase(currentKey.encryptedSecretKey, key.encryptionKey);
      store.dispatch(inMemoryKeyActions.setDefaultKey(secretKey));
    }
  } catch (e) {
    logger.error('Failed to decrypt secret key');
  }
}

/**
 * The background auto-lock (or a lock from another wallet page) removes the session key: drop the
 * phrase this page holds in memory too, so an open page does not keep the secret after a lock.
 */
export function watchSessionLock() {
  chrome.storage.session.onChanged.addListener(changes => {
    if (changes.encryptionKey && !changes.encryptionKey.newValue)
      store.dispatch(inMemoryKeyActions.lockWallet());
  });
}
