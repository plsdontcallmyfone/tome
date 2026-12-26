// The vault: a password-locked store of trading keys that lives on the user's device.
//
// What is saved (one JSON string under STORAGE_KEY):
//   - a plaintext header {version, kdf, iterations, salt, idleMinutes} and the PUBLIC key list,
//     so a locked vault can still show which addresses it holds;
//   - `check`, a fixed marker encrypted under the vault key (tells a wrong password apart from
//     changed data);
//   - `iv` + `data`, ONE AES-256-GCM blob holding every secret and the authoritative copy of the
//     key list and the idle setting. The plaintext copies outside the blob are only a cache for
//     the locked screen: on unlock the blob wins and the cache is rewritten if it differs.
//
// What is in memory while unlocked: the AES key (a non-extractable CryptoKey) and each secret as
// a Uint8Array. Locking fills every one of those arrays with zeroes and drops the key.
import { ed25519 } from "@noble/curves/ed25519";
import { keccak_256 } from "@noble/hashes/sha3";
import { VaultError } from "./errors";

/** The only text signChallenge will sign begins with this line (services/api/src/trade-keys.ts issues it). */
export const CHALLENGE_PREFIX = "tome: register this key as a signer\n";
import { Bytes, concat, copy, fromBase64, fromHex, fromUtf8, toBase64, toHex, utf8 } from "./bytes";
import type { VaultStorage } from "./storage";
import {
  CHECK_MARKER,
  KDF_NAME,
  PBKDF2_ITERATIONS,
  Sealed,
  VAULT_VERSION,
  checkPasswordStrength,
  deriveKey,
  headerAad,
  newSalt,
  open,
  seal,
  validKdfParams,
} from "./crypto";
import {
  HL_SIGNABLE_ACTION_TYPES,
  HlAction,
  HlSignature,
  evmAddress,
  hlL1Digest,
  isEvmAddress,
  isHlMainnet,
  signDigestBytes,
} from "./hl-sign";
import { SolSecretFormat, formatSolanaSecret, parseSolanaSecret, signSolanaTxBytes, solanaAddress } from "./solana";
import { checkEvmTx, evmNetworkOfKey, evmTxDigest, serializeSignedEvmTx, type EvmTxFields } from "./evm";
import { signWithdrawPlan, type SignedWithdrawal, type WithdrawPlan } from "./withdraw";

export const STORAGE_KEY = "tome.vault.v1";
export const DEFAULT_IDLE_MINUTES = 15;
export const MIN_IDLE_MINUTES = 1;
export const MAX_IDLE_MINUTES = 240;
const MAX_LABEL_LENGTH = 64;
const MAX_NETWORK_LENGTH = 64;

export type KeyKind = "hl_api" | "evm_pk" | "sol_pk";

/** The public half of a stored key. Safe to show, and the only part ever sent to tome. */
export interface PublicKey {
  id: string;
  kind: KeyKind;
  label: string;
  network: string;
  address: string;
  /** hl_api only: the Hyperliquid account this API wallet trades for. */
  mainAddress?: string;
  addedAt: number;
}

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  keys: PublicKey[];
  idleMinutes: number;
}

export interface ImportKeyInput {
  kind: KeyKind;
  secret: string;
  label: string;
  network: string;
  mainAddress?: string;
}

export interface SignHlActionInput {
  keyId: string;
  action: HlAction;
  nonce: number | bigint;
  /** The sub-account or Hyperliquid vault acted for. Null (the default) for a plain account,
   *  including an API wallet trading for its main account. This is NOT the key's mainAddress. */
  vaultAddress?: string | null;
  /** Defaults to the key's own network. "mainnet" or anything ending ":mainnet" signs for
   *  mainnet; everything else for testnet. */
  network?: string;
  expiresAfter?: number | bigint | null;
}

export interface SignSolanaTxInput {
  keyId: string;
  txBase64: string;
  /** "devnet" or "mainnet": when given, it must be the network the key was imported for (solana:<network>) */
  network?: string;
}

export interface SignEvmTxInput {
  keyId: string;
  /** "arbitrum", "base" or "ethereum" (older keys: "sepolia", "base-sepolia"); must be the network the key was imported for (evm:<network>) */
  network: string;
  /** unsigned EIP-1559 transactions, in the order they are sent (an approve first, then the swap) */
  txs: EvmTxFields[];
}

export interface VaultOptions {
  /** Auto-lock time for a vault created here, 1 to 240. Default 15. */
  idleMinutes?: number;
  /** Clock, in milliseconds. Injectable for tests. */
  now?: () => number;
  /** How often the idle timer is checked while unlocked. Default 5000 ms. */
  checkEveryMs?: number;
}

/** Anything `addEventListener("pagehide", ...)` can be called on. */
export interface HideTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface Vault {
  status(): Promise<VaultStatus>;
  /** Make an empty vault. It is left unlocked, ready for the first import. */
  create(password: string): Promise<void>;
  unlock(password: string): Promise<void>;
  lock(): Promise<void>;
  changePassword(oldPassword: string, nextPassword: string): Promise<void>;
  setIdleMinutes(minutes: number): Promise<void>;
  /** Report activity: restarts the idle countdown. Does nothing when locked. */
  touch(): void;
  /** Fires on lock, unlock, and any change to the key list or settings. Returns an unsubscribe. */
  onChange(cb: () => void): () => void;
  importKey(input: ImportKeyInput): Promise<PublicKey>;
  forget(id: string): Promise<void>;
  /** Give back a secret in the format it was imported in. Asks for the password again. */
  exportSecret(id: string, password: string): Promise<string>;
  signHlAction(input: SignHlActionInput): Promise<HlSignature>;
  signSolanaTx(input: SignSolanaTxInput): Promise<string>;
  /** Sign EVM testnet transactions: Uniswap swaps through the router and approvals of it only (evm.ts).
   *  Every transaction is checked before any is signed; one refusal signs nothing. Returns the signed raw
   *  transactions, 0x hex, in the same order. */
  signEvmTx(input: SignEvmTxInput): Promise<string[]>;
  /**
   * Sign tome's "register this key as a signer" challenge, to show the server this device holds the key.
   * It signs nothing else: any text that is not that challenge is refused. EVM and Hyperliquid keys give a
   * personal_sign signature (0x + 130 hex); Solana keys give an ed25519 signature over the text, base64.
   */
  signChallenge(input: { keyId: string; challenge: string }): Promise<string>;
  /**
   * Sign a withdrawal the person typed in the Withdraw or Deposit sheet (withdraw.ts). NOT the trade signer: it
   * asks for the vault password every time, even while unlocked, so nothing that holds only an unlocked vault (a
   * trade card, the chat, an agent) can move money. The key must be a full key of the plan's own network
   * (hyperliquid:mainnet, evm:<chain>, solana:mainnet); a Hyperliquid API wallet cannot withdraw.
   */
  signWithdrawal(input: { keyId: string; password: string; plan: WithdrawPlan }): Promise<SignedWithdrawal>;
  /** Lock when the page is going away (pagehide). Pass `document` or `window`. Returns an
   *  unsubscribe. */
  lockOnHide(target: HideTarget | { defaultView: HideTarget | null }): () => void;
  /** Delete the vault and every key in it from this device. Needs no password (anyone who can
   *  call this could clear the storage anyway). This is the only way out of a lost password. */
  reset(): Promise<void>;
}

type SecretFormat = "hex" | "hex0x" | SolSecretFormat;

interface KeyRecord extends PublicKey {
  format: SecretFormat;
}

interface StoredVault {
  version: number;
  kdf: string;
  iterations: number;
  salt: string;
  idleMinutes: number;
  keys: PublicKey[];
  check: Sealed;
  iv: string;
  data: string;
}

interface Session {
  aesKey: CryptoKey;
  iterations: number;
  salt: string;
  check: Sealed;
  idleMinutes: number;
  records: KeyRecord[];
  secrets: Map<string, Bytes>;
  lastActivity: number;
}

function publicOf(r: KeyRecord): PublicKey {
  const p: PublicKey = { id: r.id, kind: r.kind, label: r.label, network: r.network, address: r.address, addedAt: r.addedAt };
  if (r.mainAddress !== undefined) p.mainAddress = r.mainAddress;
  return p;
}

function isSealed(x: unknown): x is Sealed {
  return typeof x === "object" && x !== null && typeof (x as Sealed).iv === "string" && typeof (x as Sealed).data === "string";
}

function isPublicKey(x: unknown): x is PublicKey {
  if (typeof x !== "object" || x === null) return false;
  const k = x as PublicKey;
  return (
    typeof k.id === "string" &&
    (k.kind === "hl_api" || k.kind === "evm_pk" || k.kind === "sol_pk") &&
    typeof k.label === "string" &&
    typeof k.network === "string" &&
    typeof k.address === "string" &&
    typeof k.addedAt === "number" &&
    (k.mainAddress === undefined || typeof k.mainAddress === "string")
  );
}

function validIdle(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= MIN_IDLE_MINUTES && n <= MAX_IDLE_MINUTES;
}

function parseStored(raw: string): StoredVault {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new VaultError("tampered");
  }
  if (typeof v !== "object" || v === null) throw new VaultError("tampered");
  const s = v as StoredVault;
  if (typeof s.version === "number" && s.version > VAULT_VERSION) {
    throw new VaultError("tampered", "This vault was saved by a newer version of tome. Update tome to open it.");
  }
  const ok =
    s.version === VAULT_VERSION &&
    s.kdf === KDF_NAME &&
    validKdfParams(s.iterations, s.salt) &&
    validIdle(s.idleMinutes) &&
    Array.isArray(s.keys) &&
    s.keys.every(isPublicKey) &&
    isSealed(s.check) &&
    typeof s.iv === "string" &&
    typeof s.data === "string";
  if (!ok) throw new VaultError("tampered");
  return s;
}

// The encrypted blob is binary, not JSON, so that a secret never has to exist as a string:
//   u32 big-endian length of the meta JSON | meta JSON (no secrets) | every secret, back to back.
// The meta JSON lists each key's public fields, its import format and its secret's length.
function encodePlain(idleMinutes: number, records: KeyRecord[], secrets: Map<string, Bytes>): Bytes {
  const meta = utf8(
    JSON.stringify({
      idleMinutes,
      keys: records.map((r) => ({ ...publicOf(r), format: r.format, len: secrets.get(r.id)!.length })),
    })
  );
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, meta.length, false);
  return concat([head, meta, ...records.map((r) => secrets.get(r.id)!)]);
}

function decodePlain(plain: Bytes): { idleMinutes: number; records: KeyRecord[]; secrets: Map<string, Bytes> } {
  const secrets = new Map<string, Bytes>();
  try {
    if (plain.length < 4) throw new Error("short");
    const metaLen = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0, false);
    if (4 + metaLen > plain.length) throw new Error("short");
    const meta = JSON.parse(fromUtf8(plain.subarray(4, 4 + metaLen))) as {
      idleMinutes: number;
      keys: Array<KeyRecord & { len: number }>;
    };
    if (!validIdle(meta.idleMinutes) || !Array.isArray(meta.keys)) throw new Error("bad meta");
    const records: KeyRecord[] = [];
    let at = 4 + metaLen;
    for (const k of meta.keys) {
      if (!isPublicKey(k) || !Number.isInteger(k.len) || k.len <= 0 || at + k.len > plain.length) throw new Error("bad key");
      if (k.format !== "hex" && k.format !== "hex0x" && k.format !== "base58" && k.format !== "json") throw new Error("bad format");
      secrets.set(k.id, copy(plain.subarray(at, at + k.len)));
      at += k.len;
      records.push({ ...publicOf(k), format: k.format });
    }
    if (at !== plain.length) throw new Error("trailing bytes");
    return { idleMinutes: meta.idleMinutes, records, secrets };
  } catch {
    for (const s of secrets.values()) s.fill(0);
    // The blob passed authentication but is not in our format: treat it as damage.
    throw new VaultError("tampered");
  }
}

function formatSecret(secret: Uint8Array, format: SecretFormat): string {
  if (format === "hex") return toHex(secret);
  if (format === "hex0x") return `0x${toHex(secret)}`;
  return formatSolanaSecret(secret, format);
}

function parseSecret(kind: KeyKind, secretText: string): { secret: Bytes; address: string; format: SecretFormat } {
  if (typeof secretText !== "string") throw new VaultError("bad_key");
  if (kind === "sol_pk") {
    const parsed = parseSolanaSecret(secretText);
    if (!parsed) {
      throw new VaultError(
        "bad_key",
        "That is not a Solana secret key. Paste the 64-byte key as base58 text or as a list of 64 numbers."
      );
    }
    return { secret: parsed.secret, address: solanaAddress(parsed.secret.subarray(32)), format: parsed.format };
  }
  const text = secretText.trim();
  const m = /^(0x)?([0-9a-fA-F]{64})$/.exec(text);
  if (!m) {
    throw new VaultError("bad_key", "That is not a private key. It should be 64 hex characters, with or without 0x in front.");
  }
  const secret = fromHex(m[2]!);
  try {
    return { secret, address: evmAddress(secret), format: m[1] ? "hex0x" : "hex" };
  } catch {
    secret.fill(0);
    throw new VaultError("bad_key");
  }
}

function sameAddress(kind: KeyKind, a: string, b: string): boolean {
  return kind === "sol_pk" ? a === b : a.toLowerCase() === b.toLowerCase();
}

function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function createVault(storage: VaultStorage, opts: VaultOptions = {}): Vault {
  const now = opts.now ?? (() => Date.now());
  const defaultIdle = validIdle(opts.idleMinutes) ? opts.idleMinutes : DEFAULT_IDLE_MINUTES;
  const checkEveryMs = opts.checkEveryMs && opts.checkEveryMs > 0 ? opts.checkEveryMs : 5000;

  let session: Session | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<() => void>();

  // One operation at a time. Only locking cuts in (it has to be immediate), and every operation
  // is written so that a lock landing between its steps cannot corrupt what is saved.
  let tail: Promise<unknown> = Promise.resolve();
  function run<T>(fn: () => Promise<T>): Promise<T> {
    const p = tail.then(fn, fn);
    tail = p.then(
      () => undefined,
      () => undefined
    );
    return p;
  }

  function emit(): void {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch {
        // A listener's own failure is not the vault's.
      }
    }
  }

  function lockNow(): void {
    const s = session;
    if (!s) return;
    session = null;
    for (const secret of s.secrets.values()) secret.fill(0);
    s.secrets.clear();
    s.records.length = 0;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    emit();
  }

  function checkIdle(): void {
    if (session && now() - session.lastActivity >= session.idleMinutes * 60_000) lockNow();
  }

  function startSession(s: Session): void {
    lockNow();
    session = s;
    timer = setInterval(checkIdle, checkEveryMs);
    // Under Node (tests) the timer must not keep the process alive. Browsers have no unref.
    (timer as { unref?: () => void }).unref?.();
  }

  /** The unlocked session, or a 'locked' error. Applies the idle rule first. */
  function unlocked(): Session {
    checkIdle();
    if (!session) throw new VaultError("locked");
    return session;
  }

  async function readStored(): Promise<StoredVault | null> {
    const raw = await storage.get(STORAGE_KEY);
    return raw === null ? null : parseStored(raw);
  }

  async function openStored(stored: StoredVault, password: string): Promise<{ aesKey: CryptoKey; plain: Bytes }> {
    if (typeof password !== "string") throw new VaultError("wrong_password");
    const aesKey = await deriveKey(password, fromBase64(stored.salt), stored.iterations);
    const marker = await open(aesKey, stored.check, headerAad(stored.iterations, stored.salt, "check"));
    if (!marker || fromUtf8(marker) !== CHECK_MARKER) throw new VaultError("wrong_password");
    const plain = await open(aesKey, { iv: stored.iv, data: stored.data }, headerAad(stored.iterations, stored.salt, "data"));
    if (!plain) throw new VaultError("tampered");
    return { aesKey, plain };
  }

  async function write(
    aesKey: CryptoKey,
    iterations: number,
    salt: string,
    check: Sealed,
    idleMinutes: number,
    keys: PublicKey[],
    plain: Bytes
  ): Promise<void> {
    let sealed: Sealed;
    try {
      sealed = await seal(aesKey, plain, headerAad(iterations, salt, "data"));
    } finally {
      plain.fill(0);
    }
    const stored: StoredVault = {
      version: VAULT_VERSION,
      kdf: KDF_NAME,
      iterations,
      salt,
      idleMinutes,
      keys,
      check,
      iv: sealed.iv,
      data: sealed.data,
    };
    await storage.set(STORAGE_KEY, JSON.stringify(stored));
  }

  /** Save the session as it is right now. Everything it needs from the session is read before
   *  the first await, so a lock that lands while it is encrypting cannot blank what gets saved. */
  function persist(s: Session): Promise<void> {
    const plain = encodePlain(s.idleMinutes, s.records, s.secrets);
    return write(s.aesKey, s.iterations, s.salt, s.check, s.idleMinutes, s.records.map(publicOf), plain);
  }

  function findRecord(s: Session, id: string): { record: KeyRecord; secret: Bytes } {
    const record = s.records.find((r) => r.id === id);
    const secret = record ? s.secrets.get(record.id) : undefined;
    if (!record || !secret) throw new VaultError("not_found");
    return { record, secret };
  }

  const vault: Vault = {
    status: () =>
      run(async () => {
        checkIdle();
        if (session) {
          return { exists: true, unlocked: true, keys: session.records.map(publicOf), idleMinutes: session.idleMinutes };
        }
        const stored = await readStored();
        if (!stored) return { exists: false, unlocked: false, keys: [], idleMinutes: defaultIdle };
        return { exists: true, unlocked: false, keys: stored.keys, idleMinutes: stored.idleMinutes };
      }),

    create: (password) =>
      run(async () => {
        checkPasswordStrength(password);
        if ((await storage.get(STORAGE_KEY)) !== null) {
          throw new VaultError("bad_input", "There is already a vault on this device.");
        }
        const iterations = PBKDF2_ITERATIONS;
        const saltBytes = newSalt();
        const salt = toBase64(saltBytes);
        const aesKey = await deriveKey(password, saltBytes, iterations);
        const check = await seal(aesKey, utf8(CHECK_MARKER), headerAad(iterations, salt, "check"));
        const s: Session = {
          aesKey,
          iterations,
          salt,
          check,
          idleMinutes: defaultIdle,
          records: [],
          secrets: new Map(),
          lastActivity: now(),
        };
        await persist(s);
        startSession(s);
        emit();
      }),

    unlock: (password) =>
      run(async () => {
        const stored = await readStored();
        if (!stored) throw new VaultError("no_vault");
        const { aesKey, plain } = await openStored(stored, password);
        let decoded: ReturnType<typeof decodePlain>;
        try {
          decoded = decodePlain(plain);
        } finally {
          plain.fill(0);
        }
        const s: Session = {
          aesKey,
          iterations: stored.iterations,
          salt: stored.salt,
          check: stored.check,
          idleMinutes: decoded.idleMinutes,
          records: decoded.records,
          secrets: decoded.secrets,
          lastActivity: now(),
        };
        startSession(s);
        // The list and the idle time shown while locked are an unauthenticated cache. If someone
        // edited them, put back what the encrypted copy says.
        const cache = JSON.stringify([stored.idleMinutes, stored.keys]);
        const truth = JSON.stringify([s.idleMinutes, s.records.map(publicOf)]);
        if (cache !== truth) await persist(s);
        emit();
      }),

    lock: async () => {
      lockNow();
    },

    changePassword: (oldPassword, nextPassword) =>
      run(async () => {
        checkIdle();
        checkPasswordStrength(nextPassword);
        const stored = await readStored();
        if (!stored) throw new VaultError("no_vault");
        const { plain } = await openStored(stored, oldPassword);
        let decoded: ReturnType<typeof decodePlain>;
        try {
          // Decoded only to be sure what is re-encrypted is a whole, valid vault.
          decoded = decodePlain(plain);
        } catch (e) {
          plain.fill(0);
          throw e;
        }
        for (const secret of decoded.secrets.values()) secret.fill(0);
        const iterations = Math.max(stored.iterations, PBKDF2_ITERATIONS);
        const saltBytes = newSalt();
        const salt = toBase64(saltBytes);
        let aesKey: CryptoKey;
        let check: Sealed;
        try {
          aesKey = await deriveKey(nextPassword, saltBytes, iterations);
          check = await seal(aesKey, utf8(CHECK_MARKER), headerAad(iterations, salt, "check"));
        } catch (e) {
          plain.fill(0);
          throw e;
        }
        await write(aesKey, iterations, salt, check, decoded.idleMinutes, decoded.records.map(publicOf), plain);
        if (session) {
          session.aesKey = aesKey;
          session.iterations = iterations;
          session.salt = salt;
          session.check = check;
          session.lastActivity = now();
        }
        emit();
      }),

    setIdleMinutes: (minutes) =>
      run(async () => {
        const s = unlocked();
        if (!validIdle(minutes)) {
          throw new VaultError("bad_input", `Auto-lock time must be a whole number of minutes from ${MIN_IDLE_MINUTES} to ${MAX_IDLE_MINUTES}.`);
        }
        const before = s.idleMinutes;
        s.idleMinutes = minutes;
        try {
          await persist(s);
        } catch (e) {
          s.idleMinutes = before;
          throw e;
        }
        s.lastActivity = now();
        emit();
      }),

    touch: () => {
      checkIdle();
      if (session) session.lastActivity = now();
    },

    onChange: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    importKey: (input) =>
      run(async () => {
        const s = unlocked();
        if (!input || (input.kind !== "hl_api" && input.kind !== "evm_pk" && input.kind !== "sol_pk")) {
          throw new VaultError("bad_input", "Choose what kind of key this is.");
        }
        const label = typeof input.label === "string" ? input.label.trim() : "";
        if (!label || label.length > MAX_LABEL_LENGTH) {
          throw new VaultError("bad_input", `Give the key a name of up to ${MAX_LABEL_LENGTH} characters.`);
        }
        const network = typeof input.network === "string" ? input.network.trim() : "";
        if (!network || network.length > MAX_NETWORK_LENGTH) throw new VaultError("bad_input", "Choose a network for this key.");
        let mainAddress: string | undefined;
        if (input.kind === "hl_api") {
          const main = typeof input.mainAddress === "string" ? input.mainAddress.trim() : "";
          if (!isEvmAddress(main)) {
            throw new VaultError(
              "bad_input",
              "A Hyperliquid API key needs the address of the account it trades for: 0x followed by 40 hex characters."
            );
          }
          mainAddress = main.toLowerCase();
        }
        const { secret, address, format } = parseSecret(input.kind, input.secret);
        if (s.records.some((r) => r.kind === input.kind && r.network === network && sameAddress(r.kind, r.address, address))) {
          secret.fill(0);
          throw new VaultError("duplicate");
        }
        const record: KeyRecord = { id: uuid(), kind: input.kind, label, network, address, addedAt: now(), format };
        if (mainAddress !== undefined) record.mainAddress = mainAddress;
        s.records.push(record);
        s.secrets.set(record.id, secret);
        try {
          await persist(s);
        } catch (e) {
          const i = s.records.indexOf(record);
          if (i >= 0) s.records.splice(i, 1);
          s.secrets.delete(record.id);
          secret.fill(0);
          throw e;
        }
        s.lastActivity = now();
        emit();
        return publicOf(record);
      }),

    forget: (id) =>
      run(async () => {
        const s = unlocked();
        const { record, secret } = findRecord(s, id);
        const index = s.records.indexOf(record);
        s.records.splice(index, 1);
        s.secrets.delete(record.id);
        try {
          await persist(s);
        } catch (e) {
          if (session === s) {
            s.records.splice(index, 0, record);
            s.secrets.set(record.id, secret);
          }
          throw e;
        }
        secret.fill(0);
        s.lastActivity = now();
        emit();
      }),

    exportSecret: (id, password) =>
      run(async () => {
        checkIdle();
        const stored = await readStored();
        if (!stored) throw new VaultError("no_vault");
        const { plain } = await openStored(stored, password);
        let decoded: ReturnType<typeof decodePlain>;
        try {
          decoded = decodePlain(plain);
        } finally {
          plain.fill(0);
        }
        try {
          const record = decoded.records.find((r) => r.id === id);
          const secret = record ? decoded.secrets.get(record.id) : undefined;
          if (!record || !secret) throw new VaultError("not_found");
          if (session) session.lastActivity = now();
          return formatSecret(secret, record.format);
        } finally {
          for (const secret of decoded.secrets.values()) secret.fill(0);
        }
      }),

    signHlAction: (input) =>
      run(async () => {
        const s = unlocked();
        const { record, secret } = findRecord(s, input.keyId);
        if (record.kind !== "hl_api" && record.kind !== "evm_pk") {
          throw new VaultError("bad_input", "This key cannot sign for Hyperliquid.");
        }
        const action = input.action;
        const type = action && typeof action === "object" ? action.type : undefined;
        if (typeof type !== "string" || !(HL_SIGNABLE_ACTION_TYPES as readonly string[]).includes(type)) {
          throw new VaultError(
            "bad_input",
            "tome only signs orders, cancels and leverage changes. This request is something else, so it was refused."
          );
        }
        const network = input.network ?? record.network;
        if (typeof network !== "string" || !network) throw new VaultError("bad_input", "No network was given for this signature.");
        const isMainnet = isHlMainnet(network);
        if (record.kind === "hl_api" && isMainnet !== isHlMainnet(record.network)) {
          throw new VaultError("bad_input", "This key was imported for a different network than this order is for.");
        }
        // an EVM key added for a Hyperliquid network signs only that network's orders (a testnet key never signs mainnet)
        if (record.kind === "evm_pk" && record.network.startsWith("hyperliquid:") && isMainnet !== isHlMainnet(record.network)) {
          throw new VaultError("bad_input", "This key was imported for a different network than this order is for.");
        }
        const vaultAddress = input.vaultAddress ?? null;
        if (vaultAddress !== null && !isEvmAddress(vaultAddress)) {
          throw new VaultError("bad_input", "The account address in this request is not valid.");
        }
        const nonce = input.nonce;
        if (!(typeof nonce === "bigint" ? nonce >= 0n : Number.isSafeInteger(nonce) && nonce >= 0)) {
          throw new VaultError("bad_input", "The request number (nonce) in this order is not valid.");
        }
        let digest: Bytes;
        try {
          digest = hlL1Digest(action, vaultAddress, nonce, input.expiresAfter ?? null, isMainnet);
        } catch {
          throw new VaultError("bad_input", "This order could not be read, so it was not signed.");
        }
        const signature = signDigestBytes(digest, secret);
        s.lastActivity = now();
        return signature;
      }),

    signSolanaTx: (input) =>
      run(async () => {
        const s = unlocked();
        const { record, secret } = findRecord(s, input.keyId);
        if (record.kind !== "sol_pk") throw new VaultError("bad_input", "This key cannot sign for Solana.");
        // a key signs only for the network it was imported for: a devnet key never signs a mainnet swap
        if (input.network !== undefined && record.network !== `solana:${input.network}`) {
          throw new VaultError("bad_input", `This key was added for ${record.network}, not solana:${input.network}, so it did not sign.`);
        }
        let signed: Bytes | null;
        try {
          signed = signSolanaTxBytes(fromBase64(input.txBase64), secret);
        } catch {
          throw new VaultError("bad_input", "This transaction could not be read, so it was not signed.");
        }
        if (!signed) throw new VaultError("bad_input", "This transaction does not ask for a signature from this key.");
        s.lastActivity = now();
        return toBase64(signed);
      }),

    signEvmTx: (input) =>
      run(async () => {
        const s = unlocked();
        const { record, secret } = findRecord(s, input.keyId);
        if (record.kind !== "evm_pk") throw new VaultError("bad_input", "This key cannot sign EVM transactions.");
        const keyNet = evmNetworkOfKey(record.network);
        if (!keyNet) throw new VaultError("bad_input", "This key was not imported for an EVM network tome trades on, so it cannot sign this.");
        if (input.network !== keyNet) throw new VaultError("bad_input", "This key was imported for a different network than this transaction is for.");
        if (!Array.isArray(input.txs) || input.txs.length === 0 || input.txs.length > 4) throw new VaultError("bad_input", "This request has no transactions to sign, or too many.");
        // every one is checked before any is signed
        const checked = input.txs.map((tx) => checkEvmTx(tx, keyNet, record.address));
        const nonces = checked.map((t) => t.nonce!);
        if (nonces.some((n, i) => i > 0 && n !== nonces[i - 1]! + 1)) throw new VaultError("bad_input", "These transactions are not in order, so they were not signed.");
        const out = checked.map((tx) => serializeSignedEvmTx(tx, signDigestBytes(evmTxDigest(tx), secret)));
        s.lastActivity = now();
        return out;
      }),

    signChallenge: (input) =>
      run(async () => {
        const s = unlocked();
        const { record, secret } = findRecord(s, input.keyId);
        const text = input.challenge;
        if (typeof text !== "string" || !text.startsWith(CHALLENGE_PREFIX) || text.length > 600) {
          throw new VaultError("bad_input", "This is not a tome signer challenge, so it was not signed.");
        }
        s.lastActivity = now();
        if (record.kind === "sol_pk") return toBase64(ed25519.sign(utf8(text), secret.subarray(0, 32)));
        const body = utf8(text);
        const digest = keccak_256(concat([utf8(`\x19Ethereum Signed Message:\n${body.length}`), body]));
        const sig = signDigestBytes(digest, secret);
        const pad = (h: string) => h.slice(2).padStart(64, "0");
        return `0x${pad(sig.r)}${pad(sig.s)}${sig.v.toString(16)}`;
      }),

    signWithdrawal: (input) =>
      run(async () => {
        checkIdle();
        const stored = await readStored();
        if (!stored) throw new VaultError("no_vault");
        // the password again, every time: a wrong one throws here and nothing is signed
        const { plain } = await openStored(stored, input.password);
        let decoded: ReturnType<typeof decodePlain>;
        try {
          decoded = decodePlain(plain);
        } finally {
          plain.fill(0);
        }
        try {
          const record = decoded.records.find((r) => r.id === input.keyId);
          const secret = record ? decoded.secrets.get(record.id) : undefined;
          if (!record || !secret) throw new VaultError("not_found");
          const plan = input.plan;
          if (record.kind === "hl_api") {
            throw new VaultError("bad_input", "This is a Hyperliquid API wallet. It can trade but cannot withdraw; withdraw from the main wallet that made it.");
          }
          const want =
            plan?.chain === "hyperliquid" ? { kind: "evm_pk", network: "hyperliquid:mainnet" }
            : plan?.chain === "solana" ? { kind: "sol_pk", network: "solana:mainnet" }
            : { kind: "evm_pk", network: `evm:${String(plan?.chain)}` };
          if (record.kind !== want.kind || record.network !== want.network) {
            throw new VaultError("bad_input", `This key was added for ${record.network}, not ${want.network}, so it did not sign.`);
          }
          const signed = signWithdrawPlan(plan, secret, record.address);
          if (session) session.lastActivity = now();
          return signed;
        } finally {
          for (const secret of decoded.secrets.values()) secret.fill(0);
        }
      }),

    lockOnHide: (target) => {
      const view = "defaultView" in target ? target.defaultView : null;
      const on: HideTarget = view ?? (target as HideTarget);
      const handler = () => lockNow();
      on.addEventListener("pagehide", handler);
      return () => on.removeEventListener("pagehide", handler);
    },

    reset: () =>
      run(async () => {
        lockNow();
        await storage.remove(STORAGE_KEY);
        emit();
      }),
  };

  return vault;
}
