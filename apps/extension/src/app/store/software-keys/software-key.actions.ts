import { decryptMnemonic, encryptMnemonic } from '@shared/crypto/mnemonic-encryption';
import { defaultWalletKeyId } from '@shared/utils';

import { call } from '@app/query/cadre/api';
import { AppThunk } from '@app/store';
import { initalizeWalletSession } from '@app/store/session-restore';

import { accountsSlice } from '../accounts/accounts.slice';
import { selectDefaultWalletKey } from '../in-memory-key/in-memory-key.selectors';
import { inMemoryKeySlice } from '../in-memory-key/in-memory-key.slice';
import { selectDefaultSoftwareKey } from './software-key.selectors';
import { keySlice } from './software-key.slice';

function setWalletEncryptionPassword(password: string): AppThunk {
  return async (dispatch, getState) => {
    const secretKey = selectDefaultWalletKey(getState());
    if (!secretKey) throw new Error('Cannot generate wallet without first having generated a key');
    const { encryptedSecretKey, salt, encryptionKey } = await encryptMnemonic({
      secretKey,
      password,
    });
    await initalizeWalletSession(encryptionKey);
    dispatch(
      keySlice.actions.createSoftwareWalletComplete({
        type: 'software',
        id: defaultWalletKeyId,
        salt,
        encryptedSecretKey,
      })
    );
    dispatch(accountsSlice.actions.initializeAccount());
  };
}

function unlockWalletAction(password: string): AppThunk {
  return async (dispatch, getState) => {
    const currentKey = selectDefaultSoftwareKey(getState());
    if (!currentKey || currentKey.type !== 'software') return;
    const { secretKey, encryptionKey } = await decryptMnemonic({ password, ...currentKey });
    await initalizeWalletSession(encryptionKey);
    dispatch(inMemoryKeySlice.actions.setDefaultKey(secretKey));
  };
}

/** Resolves once the wallet's persisted vault holds `encryptedSecretKey` (redux-persist writes later). */
async function vaultPersisted(encryptedSecretKey: string, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await chrome.storage.local.get('persist:root');
    const root = r['persist:root'] as any;
    if (root?.softwareKeys?.entities?.default?.encryptedSecretKey === encryptedSecretKey) return;
    await new Promise(res => setTimeout(res, 100));
  }
  throw new Error('the new vault was not saved in time; your old password still works');
}

/**
 * Settings, Change password: proves the current password, re-encrypts the phrase vault under
 * the new one, and has the background re-encrypt imported keys (they open with either key
 * until the change finishes, keyring.rekeyImportedBegin / Commit).
 */
function changeWalletPassword(current: string, next: string): AppThunk {
  return async (dispatch, getState) => {
    const currentKey = selectDefaultSoftwareKey(getState());
    if (!currentKey || currentKey.type !== 'software') throw new Error('no wallet');
    let secretKey: string;
    try {
      secretKey = (await decryptMnemonic({ password: current, ...currentKey })).secretKey;
    } catch {
      throw new Error('The current password is invalid');
    }
    const { encryptedSecretKey, salt, encryptionKey } = await encryptMnemonic({
      secretKey,
      password: next,
    });
    await call('rekeyImportedBegin', { newKey: encryptionKey });
    dispatch(
      keySlice.actions.createSoftwareWalletComplete({
        type: 'software',
        id: defaultWalletKeyId,
        salt,
        encryptedSecretKey,
      })
    );
    await vaultPersisted(encryptedSecretKey);
    await initalizeWalletSession(encryptionKey);
    await call('rekeyImportedCommit');
  };
}

/** The session encryption key derived from `password`, or an error when it is wrong. */
async function encryptionKeyFor(
  password: string,
  key: { encryptedSecretKey: string; salt: string }
) {
  try {
    return (await decryptMnemonic({ password, ...key })).encryptionKey;
  } catch {
    throw new Error('The password you entered is invalid');
  }
}

export const keyActions = {
  ...keySlice.actions,
  setWalletEncryptionPassword,
  unlockWalletAction,
  changeWalletPassword,
  encryptionKeyFor,
};
