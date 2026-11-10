// Where the encrypted vault is kept. Three adapters behind one tiny interface: memory (tests),
// chrome.storage.local (the extension) and IndexedDB (the web app).

export interface VaultStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export function memoryStorage(initial?: Record<string, string>): VaultStorage & { dump(): Record<string, string> } {
  const m = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    async get(key) {
      return m.has(key) ? m.get(key)! : null;
    },
    async set(key, value) {
      m.set(key, value);
    },
    async remove(key) {
      m.delete(key);
    },
    dump() {
      return Object.fromEntries(m);
    },
  };
}

// The part of chrome.storage.local this package uses (MV3, promise form). Declared here so the
// package does not depend on @types/chrome.
interface ChromeStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function chromeLocal(): ChromeStorageArea | null {
  const c = (globalThis as { chrome?: { storage?: { local?: ChromeStorageArea } } }).chrome;
  const area = c?.storage?.local;
  return area && typeof area.get === "function" ? area : null;
}

export function hasChromeStorage(): boolean {
  return chromeLocal() !== null;
}

export function chromeStorage(): VaultStorage {
  const area = (): ChromeStorageArea => {
    const a = chromeLocal();
    if (!a) throw new Error("chrome.storage.local is not available here");
    return a;
  };
  return {
    async get(key) {
      const got = await area().get(key);
      const v = got[key];
      return typeof v === "string" ? v : null;
    },
    async set(key, value) {
      await area().set({ [key]: value });
    },
    async remove(key) {
      await area().remove(key);
    },
  };
}

const IDB_STORE = "kv";

export function idbStorage(dbName = "tome-vault"): VaultStorage {
  let dbp: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (dbp) return dbp;
    dbp = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is not available here"));
        return;
      }
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        // Another tab upgrading or deleting the database must not be blocked by this handle.
        db.onversionchange = () => {
          db.close();
          dbp = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error("could not open IndexedDB"));
      req.onblocked = () => reject(new Error("IndexedDB is blocked by another tab"));
    });
    dbp.catch(() => {
      dbp = null;
    });
    return dbp;
  };
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(IDB_STORE, mode);
      const req = fn(t.objectStore(IDB_STORE));
      let result: T;
      req.onsuccess = () => {
        result = req.result;
      };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error ?? req.error ?? new Error("IndexedDB write failed"));
      t.onabort = () => reject(t.error ?? new Error("IndexedDB write was aborted"));
    });
  };
  return {
    async get(key) {
      const v = await tx<unknown>("readonly", (s) => s.get(key));
      return typeof v === "string" ? v : null;
    },
    async set(key, value) {
      await tx("readwrite", (s) => s.put(value, key));
    },
    async remove(key) {
      await tx("readwrite", (s) => s.delete(key));
    },
  };
}
