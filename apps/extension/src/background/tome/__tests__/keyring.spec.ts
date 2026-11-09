// The keyring on top of the wallet's vault: the phrase the wallet encrypted
// (vault cipher, src/shared/crypto/mnemonic-vault.ts, with the session encryptionKey) gives the Solana-path ed25519
// accounts per account index; imported base58 keys round trip under the
// session key and lock with it.
import { beforeEach, describe, expect, it } from 'vitest';

import { encryptPhrase } from '@shared/crypto/mnemonic-vault';
import { b58 } from '@shared/tome/core/bytes';
import { pubkeyOf } from '@shared/tome/core/crypto';

import * as K from '../keyring';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SESSION_KEY = 'a1'.repeat(32);

function storageArea() {
  let data: Record<string, unknown> = {};
  return {
    async get(k?: string | string[] | null) {
      if (k == null) return { ...data };
      const keys = Array.isArray(k) ? k : [k];
      return Object.fromEntries(keys.filter(x => x in data).map(x => [x, data[x]]));
    },
    async set(v: Record<string, unknown>) {
      data = { ...data, ...v };
    },
    async remove(k: string | string[]) {
      for (const x of Array.isArray(k) ? k : [k]) delete data[x];
    },
    async clear() {
      data = {};
    },
  };
}

async function phraseWallet(highestAccountIndex: number) {
  const enc = await encryptPhrase(PHRASE, SESSION_KEY);
  await chrome.storage.local.set({
    'persist:root': {
      softwareKeys: {
        ids: ['default'],
        entities: {
          default: {
            type: 'software',
            id: 'default',
            salt: 'x',
            encryptedSecretKey: enc,
          },
        },
      },
      accounts: { default: { highestAccountIndex, currentAccountIndex: 0 } },
    },
  });
  await chrome.storage.session.set({ encryptionKey: SESSION_KEY });
}

beforeEach(() => {
  (globalThis as any).chrome = { storage: { local: storageArea(), session: storageArea() } };
});

describe('keyring on the wallet vault', () => {
  it("derives m/44'/501'/i'/0' from the phrase the wallet stores (Phantom/Solflare addresses)", async () => {
    await phraseWallet(1);
    expect(await K.isInitialized()).toBe(true);
    expect(await K.isUnlocked()).toBe(true);
    await K.syncDerived();
    const accts = await K.publicAccounts();
    expect(accts.map(a => a.id)).toEqual(['d:0', 'd:1']);
    // the widely published Solana address of the BIP-39 test phrase at m/44'/501'/0'/0'
    expect(accts[0].address).toBe('HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk');
    const seed = await K.seedFor(accts[1].address);
    expect(b58(pubkeyOf(seed))).toBe(accts[1].address);
  });

  it('imports a base58 key, encrypts it under the session key, and locks with the wallet', async () => {
    await phraseWallet(0);
    const raw = new Uint8Array(32).fill(7);
    const addr = b58(pubkeyOf(raw));
    const a = await K.importKey(b58(raw), 'agent key');
    expect(a.address).toBe(addr);
    expect((await K.selectedAccount())?.id).toBe(a.id);
    const stored = JSON.stringify(await chrome.storage.local.get('tome:imported'));
    expect(stored).not.toContain(Buffer.from(raw).toString('hex'));
    expect(stored).not.toContain(b58(raw));
    expect(b58(pubkeyOf(await K.seedFor(addr)))).toBe(addr);
    // a duplicate import selects the existing account
    expect((await K.importKey(b58(raw))).id).toBe(a.id);
    // lock: no session key, no seeds
    await chrome.storage.session.remove('encryptionKey');
    expect(await K.isUnlocked()).toBe(false);
    await expect(K.seedFor(addr)).rejects.toThrow(/locked/);
  });

  it('a wrong session key cannot open imported keys', async () => {
    const enc = await K.encryptImported(new Uint8Array(32).fill(1), SESSION_KEY);
    await expect(K.decryptImported(enc, 'b2'.repeat(32))).rejects.toThrow(/cannot be decrypted/);
    expect(await K.decryptImported(enc, SESSION_KEY)).toEqual(new Uint8Array(32).fill(1));
  });

  it('stages a base58 key during onboarding and finishes it once the password exists', async () => {
    const raw = new Uint8Array(32).fill(9);
    const { address } = await K.stageImport(b58(raw));
    expect(await K.finishStagedImport()).toBeNull(); // no vault yet
    await phraseWallet(0);
    const a = await K.finishStagedImport();
    expect(a?.address).toBe(address);
    expect((await K.selectedAccount())?.address).toBe(address);
    expect(await K.finishStagedImport()).toBeNull(); // consumed
  });

  it('a password change re-encrypts imported keys; they open with either key until it settles', async () => {
    await phraseWallet(0);
    const raw = new Uint8Array(32).fill(9);
    const addr = b58(pubkeyOf(raw));
    await K.importKey(b58(raw));
    const NEW_KEY = 'b2'.repeat(32);
    await K.rekeyImportedBegin(NEW_KEY);
    // still the old session key: the previous ciphertext opens
    expect(b58(pubkeyOf(await K.seedFor(addr)))).toBe(addr);
    // the popup re-encrypts the vault and writes the new session key
    await chrome.storage.local.set({
      'persist:root': {
        ...((await chrome.storage.local.get('persist:root'))['persist:root'] as object),
        softwareKeys: {
          ids: ['default'],
          entities: {
            default: {
              type: 'software',
              id: 'default',
              salt: 'y',
              encryptedSecretKey: await encryptPhrase(PHRASE, NEW_KEY),
            },
          },
        },
      },
    });
    await chrome.storage.session.set({ encryptionKey: NEW_KEY });
    expect(await K.rekeyImportedCommit()).toEqual({ settled: 1 });
    const stored = (await chrome.storage.local.get('tome:imported'))['tome:imported'] as any[];
    expect(stored[0].prev).toBeUndefined();
    expect(b58(pubkeyOf(await K.seedFor(addr)))).toBe(addr);
    // the old key no longer opens it
    await chrome.storage.session.set({ encryptionKey: SESSION_KEY });
    await expect(K.seedFor(addr)).rejects.toThrow();
  });

  it('an interrupted change (new ciphertext written, session key unchanged) settles back', async () => {
    await phraseWallet(0);
    const raw = new Uint8Array(32).fill(4);
    const addr = b58(pubkeyOf(raw));
    await K.importKey(b58(raw));
    await K.rekeyImportedBegin('c3'.repeat(32));
    expect(await K.rekeyImportedCommit()).toEqual({ settled: 1 });
    expect(b58(pubkeyOf(await K.seedFor(addr)))).toBe(addr);
  });

  it('exports the 64-byte base58 key only for the live session key', async () => {
    await phraseWallet(0);
    await K.syncDerived();
    const [a] = await K.publicAccounts();
    await expect(K.exportSecretKey(a.id, 'ff'.repeat(32))).rejects.toThrow(/invalid/);
    const e = await K.exportSecretKey(a.id, SESSION_KEY);
    expect(e.address).toBe(a.address);
    const bytes = (await import('@shared/tome/core/bytes')).fromB58(e.secretKey);
    expect(bytes.length).toBe(64);
    expect(b58(pubkeyOf(bytes.slice(0, 32)))).toBe(a.address);
    expect(b58(bytes.slice(32))).toBe(a.address);
  });
});

describe('EVM accounts on the same phrase', () => {
  it("derives m/44'/60'/0'/0/i next to the Solana address and signs only for those", async () => {
    await phraseWallet(1);
    await K.syncDerived();
    const accts = await K.publicAccounts();
    // the BIP-39 "abandon ... about" test phrase, account 0 and 1 (MetaMask / Rabby addresses)
    expect(accts.map(a => a.evmAddress)).toEqual([
      '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0',
    ]);
    expect((await K.evmKeyFor(accts[1].evmAddress!.toLowerCase())).length).toBe(32);
    await expect(K.evmKeyFor('0x' + '11'.repeat(20))).rejects.toThrow(/not in this wallet/);
  });
});
