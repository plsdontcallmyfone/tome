import { useMemo } from 'react';

import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { logger } from '@shared/logger';
import { clearChromeStorage } from '@shared/storage/redux-pesist';

import { queryClient } from '@app/common/persistence';
import { partiallyClearLocalStorage } from '@app/common/store-utils';
import { useAppDispatch } from '@app/store';
import { accountsSlice } from '@app/store/accounts/accounts.slice';
import { inMemoryKeyActions } from '@app/store/in-memory-key/in-memory-key.actions';
import { clearWalletSession } from '@app/store/session-restore';
import { keyActions } from '@app/store/software-keys/software-key.actions';
import { useCurrentKeyDetails } from '@app/store/software-keys/software-key.selectors';

export function useKeyActions() {
  const dispatch = useAppDispatch();
  const defaultKeyDetails = useCurrentKeyDetails();

  return useMemo(
    () => ({
      async setPassword(password: string) {
        return dispatch(keyActions.setWalletEncryptionPassword(password));
      },

      generateWalletKey() {
        if (defaultKeyDetails) {
          logger.warn('Cannot generate new wallet when wallet already exists');
          return;
        }
        return dispatch(inMemoryKeyActions.generateWalletKey(generateMnemonic(wordlist, 256)));
      },

      async changePassword(current: string, next: string) {
        return dispatch(keyActions.changeWalletPassword(current, next));
      },

      async unlockWallet(password: string) {
        return dispatch(keyActions.unlockWalletAction(password));
      },

      /** The wallet's account index + 1; the background derives m/44'/501'/i'/0' for it. */
      async createNewAccount() {
        return dispatch(accountsSlice.actions.createNewAccount());
      },

      async signOut() {
        await clearWalletSession();
        dispatch(keyActions.signOut());
        await clearChromeStorage();
        partiallyClearLocalStorage();
        queryClient.clear();
      },

      async lockWallet() {
        await clearWalletSession();
        return dispatch(inMemoryKeyActions.lockWallet());
      },
    }),
    [defaultKeyDetails, dispatch]
  );
}
