import "fake-indexeddb/auto";
import { describe, test, expect, afterEach } from "vitest";
import { chromeStorage, createVault, hasChromeStorage, idbStorage, memoryStorage, STORAGE_KEY, type VaultStorage } from "../src/index";
import { PASSWORD, codeOf, newEvmKey, newSolKey } from "./helpers";

async function contract(s: VaultStorage) {
  expect(await s.get("a")).toBeNull();
  await s.set("a", "1");
  await s.set("b", "two");
  expect(await s.get("a")).toBe("1");
  await s.set("a", "again");
  expect(await s.get("a")).toBe("again");
  expect(await s.get("b")).toBe("two");
  await s.remove("a");
  expect(await s.get("a")).toBeNull();
  await s.remove("a");
  expect(await s.get("b")).toBe("two");
  const big = "x".repeat(200_000);
  await s.set("big", big);
  expect(await s.get("big")).toBe(big);
}

async function fullCycle(make: () => VaultStorage) {
  const vault = createVault(make());
  await vault.create(PASSWORD);
  const evm = newEvmKey();
  const sol = newSolKey();
  const a = await vault.importKey({ kind: "evm_pk", secret: evm.hex0x, label: "e", network: "evm:sepolia" });
  const b = await vault.importKey({ kind: "sol_pk", secret: sol.json, label: "s", network: "solana:devnet" });
  // A fresh adapter over the same place: what a reopened tab or panel sees.
  const reopened = createVault(make());
  expect(await reopened.status()).toEqual({ exists: true, unlocked: false, keys: [a, b], idleMinutes: 15 });
  expect(await codeOf(reopened.unlock("not the password"))).toBe("wrong_password");
  await reopened.unlock(PASSWORD);
  expect(await reopened.exportSecret(a.id, PASSWORD)).toBe(evm.hex0x);
  await reopened.forget(a.id);
  await reopened.reset();
  expect((await createVault(make()).status()).exists).toBe(false);
}

describe("memory storage", () => {
  test("get, set, remove", () => contract(memoryStorage()));
  test("starts from given contents and dumps them", async () => {
    const s = memoryStorage({ k: "v" });
    expect(await s.get("k")).toBe("v");
    expect(s.dump()).toEqual({ k: "v" });
  });
});

describe("IndexedDB storage (fake-indexeddb)", () => {
  test("get, set, remove", () => contract(idbStorage("tome-vault-test-contract")));
  test("two adapters on one database see each other's writes; databases are separate", async () => {
    const a = idbStorage("tome-vault-test-shared");
    const b = idbStorage("tome-vault-test-shared");
    const other = idbStorage("tome-vault-test-other");
    await a.set("k", "v");
    expect(await b.get("k")).toBe("v");
    expect(await other.get("k")).toBeNull();
  });
  test("a whole vault lives in it across reopen", async () => {
    await fullCycle(() => idbStorage("tome-vault-test-cycle"));
  });
  test("the default database name", async () => {
    const s = idbStorage();
    await s.set(STORAGE_KEY, "x");
    const names = (await indexedDB.databases()).map((d) => d.name);
    expect(names).toContain("tome-vault");
    await s.remove(STORAGE_KEY);
  });
});

describe("chrome.storage.local storage", () => {
  afterEach(() => {
    delete (globalThis as any).chrome;
  });

  function fakeChrome() {
    const data: Record<string, unknown> = {};
    (globalThis as any).chrome = {
      storage: {
        local: {
          async get(key: string) {
            return key in data ? { [key]: data[key] } : {};
          },
          async set(items: Record<string, unknown>) {
            Object.assign(data, items);
          },
          async remove(key: string) {
            delete data[key];
          },
        },
      },
    };
    return data;
  }

  test("is feature-detected", async () => {
    expect(hasChromeStorage()).toBe(false);
    const s = chromeStorage(); // making the adapter never throws; using it without chrome does
    await expect(s.get("a")).rejects.toThrow(/not available/);
    fakeChrome();
    expect(hasChromeStorage()).toBe(true);
    expect(await s.get("a")).toBeNull();
  });

  test("get, set, remove", async () => {
    const data = fakeChrome();
    await contract(chromeStorage());
    data.odd = 42;
    expect(await chromeStorage().get("odd")).toBeNull();
  });

  test("a whole vault lives in it across reopen", async () => {
    fakeChrome();
    await fullCycle(() => chromeStorage());
  });
});
