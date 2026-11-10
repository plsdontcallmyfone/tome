# @tome/vault

The password-locked vault that keeps a user's trading keys on their own device. tome's server
never receives a private key: it prepares an order, the device signs it with this vault, and the
server only relays the signature (docs/VAULT.md).

It runs in the browser extension's side panel and in the web app. It uses WebCrypto only
(`crypto.subtle`, `crypto.getRandomValues`), no Node APIs, and also runs under vitest on Node 22.

## How it protects a key

- The password goes through PBKDF2-SHA256 (600,000 rounds, 16-byte random salt) to make an
  AES-256 key. Every secret in the vault is in one AES-256-GCM blob, written with a fresh 12-byte
  IV each time.
- Saved next to the blob, unencrypted: the format version, the key derivation settings, the salt,
  the auto-lock time and the public half of each key (address, label, kind, network). That is what
  lets a locked vault show which addresses it holds. The encrypted blob has its own copy of that
  list and of the auto-lock time, and on unlock the encrypted copy wins.
- While unlocked, the AES key is a non-extractable `CryptoKey` and each secret is a `Uint8Array`
  in memory. Locking fills those arrays with zeroes. The vault locks on `lock()`, after the idle
  time, and on page unload if `lockOnHide` is wired.
- There is no recovery. A lost password means `reset()` and importing the keys again.

## Threat model, in plain words

It protects against:

- **A breach of tome's server.** No key, password or encrypted vault is ever sent there.
- **Another website reading the keys.** Storage belongs to the extension's own origin, or to
  tome's origin in the web app; other sites cannot read it.
- **Someone copying the browser profile or the disk.** Without the password they hold only the
  encrypted blob and the public addresses. A weak password can still be guessed offline, so the
  vault refuses anything under 10 characters; longer is better.
- **Someone editing the saved vault.** Changed ciphertext fails to open with a clear error. A
  changed salt or round count derives a different key, so it is reported the same way a wrong
  password is, and nothing is decrypted either way.
- **A request to move money.** `signHlAction` signs only orders, cancels and leverage changes.
  Transfers, withdrawals and sub-account funding are refused.

It does not protect against:

- **Malware on the computer.** Anything that can read the browser's memory or log keystrokes gets
  the password or the unlocked keys.
- **A phishing page that gets the password**, together with a copy of the stored vault.
- **A compromised tome page while unlocked in the web app.** A script running on tome's origin
  (a bad dependency, a cross-site scripting bug) can call the vault while it is unlocked and ask
  it to sign. The extension has a smaller surface: its own origin and no third-party scripts.
- **A Solana transaction that does something other than what the screen says.** The vault signs
  the bytes it is given; the caller must show the user what they mean.
- Memory the JavaScript engine has already copied. Zeroing on lock is best effort; the secret a
  user pastes in, and the one `exportSecret` returns, are strings the vault cannot wipe.

A Hyperliquid API wallet key is the safest thing to import: it cannot withdraw by design.

## API

```ts
import { createVault, chromeStorage, idbStorage, memoryStorage, VaultError } from "@tome/vault";
import { useVault } from "@tome/vault/react";

const vault = createVault(chromeStorage()); // or idbStorage() in the web app
```

Storage adapters, all `{ get(key), set(key, value), remove(key) }` returning promises:
`memoryStorage()`, `chromeStorage()` (`chrome.storage.local`; `hasChromeStorage()` tells if it is
there), `idbStorage(dbName = "tome-vault")`.

`createVault(storage, { idleMinutes?, now?, checkEveryMs? })` returns:

- `status()` -> `{ exists, unlocked, keys: PublicKey[], idleMinutes }`. Not counted as activity.
- `create(password)`: makes an empty vault and leaves it unlocked. Under 10 characters is refused.
- `unlock(password)`, `lock()`.
- `changePassword(old, next)`: new salt, everything re-encrypted. Works locked or unlocked.
- `setIdleMinutes(n)`: 1 to 240, needs the vault unlocked. Default 15.
- `touch()`: report user activity, restarts the idle countdown.
- `onChange(cb)` -> unsubscribe. Fires on lock, unlock, key list and settings changes.
- `importKey({ kind, secret, label, network, mainAddress? })` -> `PublicKey`. `kind` is `hl_api`,
  `evm_pk` or `sol_pk`. EVM and Hyperliquid secrets are 64 hex characters with or without `0x`;
  Solana is the 64-byte secret key as base58 or as a JSON array. `hl_api` needs `mainAddress`.
  The address is derived here. The same kind, network and address twice is refused.
- `forget(id)`.
- `exportSecret(id, password)` -> the secret, in the format it was imported in. Works locked or
  unlocked and does not change the lock state.
- `signHlAction({ keyId, action, nonce, vaultAddress?, network?, expiresAfter? })` ->
  `{ r, s, v }`, identical to `signL1Action` in `packages/hl` for the same inputs. `network`
  defaults to the key's own; `mainnet` or anything ending `:mainnet` signs for mainnet. An `hl_api`
  key refuses a network that differs from the one it was imported for. `vaultAddress` is a
  Hyperliquid sub-account or vault, not the key's `mainAddress`; leave it out for a plain account.
- `signSolanaTx({ keyId, txBase64 })` -> the signed transaction, base64. Legacy and v0. Other
  signers' signatures are left as they are.
- `lockOnHide(document)` -> unsubscribe. Locks on `pagehide`.
- `reset()`: deletes the vault from this device. No password needed.

`PublicKey = { id, kind, label, network, address, mainAddress?, addedAt }`.

`useVault(vault)` (from `@tome/vault/react`) -> the status object, or `null` until the first read.

Errors are `VaultError` with a `code` and a message that can be shown as it is: `locked`,
`wrong_password`, `no_vault`, `weak_password`, `duplicate`, `bad_key`, `tampered`, `not_found`,
`bad_input` (a request the vault will not act on: a refused action type, a transaction it cannot
read, a wrong kind of key for the signer, a bad label or setting).

Also exported: `PBKDF2_ITERATIONS`, `STORAGE_KEY`, `HL_SIGNABLE_ACTION_TYPES`, `hlL1Digest`,
`recoverEvmAddress`, `parseSolanaTx` (to show what a transaction's signers are before signing).

## Notes for whoever changes this

- `src/hl-sign.ts` repeats the L1 signing scheme of `packages/hl` over `Uint8Array`, because that
  package uses Node's `Buffer` and `fs`. `test/hl.test.ts` holds the two byte for byte equal; it
  is the judge of any change.
- `src/solana.ts` signs the message bytes directly and does not depend on `@solana/web3.js`
  (tests use it to check the result).
- `pnpm typecheck` compiles `src` once with no Node types, so a Node-only API fails the build.
- Tests make every key at run time. Never print one.
