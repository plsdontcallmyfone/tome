import { PersistConfig, createMigrate } from 'redux-persist';
import autoMergeLevel2 from 'redux-persist/lib/stateReconciler/autoMergeLevel2';

import type { RootState } from '@app/store';

export async function clearChromeStorage(): Promise<void> {
  return new Promise(resolve => chrome.storage.local.clear(resolve));
}

const driverMap = new WeakMap();
const runtimeMap = new WeakMap();

class ExtensionStorage {
  constructor(driver: any, runtime: any) {
    driverMap.set(this, driver);
    runtimeMap.set(this, runtime);
  }

  getDriver(): chrome.storage.StorageArea {
    return driverMap.get(this);
  }

  hasError() {
    return !!this.getError();
  }

  getError(): string | undefined {
    return runtimeMap.get(this).lastError;
  }

  setItem(key: string, item: any) {
    return new Promise((resolve, reject) => {
      this.getDriver().set({ [key]: item }, () => {
        if (this.hasError()) {
          return reject(this.getError());
        }
        return resolve(true);
      });
    });
  }

  getItem(key: string) {
    return new Promise((resolve, reject) => {
      this.getDriver().get(key, (response: any) => {
        if (this.hasError()) {
          return reject(this.getError());
        }
        return resolve(response[key]);
      });
    });
  }

  removeItem(key: string): Promise<any> {
    return new Promise((resolve, reject) => {
      this.getDriver().remove(key, () => {
        if (this.hasError()) {
          return reject(this.getError());
        }
        return resolve(true);
      });
    });
  }
}
const storage = new ExtensionStorage(chrome.storage.local, chrome.runtime);

// Version 3 (this fork): the wallet's account index moved from `chains.stx` to `accounts`;
// the old chain slices (ledger, networks, permissions, tokens) are dropped.
async function migrateToAccountsSlice(state: any) {
  const s = await Promise.resolve(state);
  if (!s) return s;
  const stx = s.chains?.stx?.default;
  const next: any = {
    _persist: s._persist,
    softwareKeys: s.softwareKeys ?? s.keys,
    settings: s.settings,
  };
  if (stx)
    next.accounts = {
      default: {
        highestAccountIndex: Number(stx.highestAccountIndex ?? 0),
        currentAccountIndex: Number(stx.currentAccountIndex ?? 0),
      },
    };
  return next;
}

interface UntypedDeserializeOption {
  deserialize?: boolean;
}
export const persistConfig: PersistConfig<RootState> & UntypedDeserializeOption = {
  key: 'root',
  stateReconciler: autoMergeLevel2,
  version: 3,
  storage,
  serialize: false,
  migrate: createMigrate({ 3: (state: any) => migrateToAccountsSlice(state) } as any),
  deserialize: false,
  whitelist: ['accounts', 'softwareKeys', 'settings'],
};
