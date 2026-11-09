import { useCallback } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import type { WalletState } from '@shared/cadre/types';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';

/** Resolves on the next write of the persisted state (or of the derived cache), or after `ms`. */
function nextPersistWrite(ms: number) {
  return new Promise<void>(resolve => {
    const done = () => {
      chrome.storage.onChanged.removeListener(onChange);
      clearTimeout(t);
      resolve();
    };
    const onChange = (changes: Record<string, unknown>) => {
      if ('persist:root' in changes || 'cadre:derived' in changes) done();
    };
    const t = setTimeout(done, ms);
    chrome.storage.onChanged.addListener(onChange);
  });
}

const derived = (s: WalletState) => s.accounts.filter(a => a.source === 'mnemonic');

/**
 * The wallet's "Create new account": account index + 1, which the background derives at
 * m/44'/501'/i'/0'; the new account is then selected.
 */
export function useCreateAccount() {
  const { createNewAccount } = useKeyActions();
  const toast = useToast();
  const qc = useQueryClient();

  return useCallback(() => {
    const run = async () => {
      const before = derived(await call<WalletState>('state')).length;
      await createNewAccount();
      // redux-persist writes chrome.storage.local right after the dispatch; wait on that write
      // (timers are throttled in hidden pages)
      for (let i = 0; i < 20; i++) {
        const st = await call<WalletState>('syncAccounts');
        const d = derived(st);
        if (d.length > before) {
          await call('selectAccount', { id: d[d.length - 1].id });
          break;
        }
        await nextPersistWrite(1500);
      }
      await qc.invalidateQueries({ queryKey: ['cadre'] });
    };
    void toast.promise(run(), { success: 'Account created!', error: 'Error creating account.' });
  }, [createNewAccount, toast, qc]);
}
