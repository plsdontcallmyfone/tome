import { describe, test, expect, vi } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { ed25519 } from "@noble/curves/ed25519";
import { base58 } from "@scure/base";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { orderAction, limitOrderWire } from "@tome/hl";
import { createVault, memoryStorage, PBKDF2_ITERATIONS, STORAGE_KEY, VaultError, isVaultError } from "../src/index";
import { MAIN, PASSWORD, codeOf, flip, newEvmKey, newSolKey, newVault, readStored, writeStored } from "./helpers";

const ORDER = orderAction([limitOrderWire({ asset: 1, isBuy: true, px: 100, sz: 1, tif: "Gtc" })]);

function solTx(payer: Keypair): string {
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() });
  tx.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

describe("create, unlock, lock", () => {
  test("no vault yet", async () => {
    const vault = createVault(memoryStorage(), { idleMinutes: 30 });
    expect(await vault.status()).toEqual({ exists: false, unlocked: false, keys: [], idleMinutes: 30 });
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("no_vault");
    expect(await codeOf(vault.changePassword(PASSWORD, "another long password"))).toBe("no_vault");
    expect(await codeOf(vault.exportSecret("x", PASSWORD))).toBe("no_vault");
  });

  test("create makes an empty unlocked vault with the documented header", async () => {
    const { vault, storage } = await newVault();
    expect(await vault.status()).toEqual({ exists: true, unlocked: true, keys: [], idleMinutes: 15 });
    const stored = readStored(storage);
    expect(stored.version).toBe(1);
    expect(stored.kdf).toBe("PBKDF2-SHA256");
    expect(stored.iterations).toBe(PBKDF2_ITERATIONS);
    expect(PBKDF2_ITERATIONS).toBe(600_000);
    expect(Buffer.from(stored.salt, "base64").length).toBe(16);
    expect(Buffer.from(stored.iv, "base64").length).toBe(12);
    expect(stored.keys).toEqual([]);
  });

  test("weak passwords are refused with a plain message", async () => {
    const vault = createVault(memoryStorage());
    for (const weak of ["", "short", "123456789"]) {
      const err = await vault.create(weak).catch((e) => e);
      expect(err).toBeInstanceOf(VaultError);
      expect(isVaultError(err)).toBe(true);
      expect(err.code).toBe("weak_password");
      expect(err.message).toBe("Use a password of at least 10 characters.");
    }
    expect((await vault.status()).exists).toBe(false);
  });

  test("a second create does not overwrite the vault", async () => {
    const { vault, storage } = await newVault();
    const before = storage.dump()[STORAGE_KEY];
    expect(await codeOf(vault.create("a different password"))).toBe("bad_input");
    expect(storage.dump()[STORAGE_KEY]).toBe(before);
  });

  test("lock then unlock; wrong password is refused and leaves it locked", async () => {
    const { vault, storage } = await newVault();
    const evm = newEvmKey();
    const key = await vault.importKey({ kind: "evm_pk", secret: evm.hex0x, label: "main", network: "evm:sepolia" });
    await vault.lock();
    // A locked vault still shows which addresses it holds.
    expect(await vault.status()).toEqual({ exists: true, unlocked: false, keys: [key], idleMinutes: 15 });
    expect(await codeOf(vault.unlock("not the password"))).toBe("wrong_password");
    expect((await vault.status()).unlocked).toBe(false);
    await vault.unlock(PASSWORD);
    expect((await vault.status()).unlocked).toBe(true);
    // A second vault object over the same storage (a reopened panel) starts locked and opens.
    const again = createVault(storage);
    expect((await again.status()).unlocked).toBe(false);
    await again.unlock(PASSWORD);
    expect((await again.status()).keys).toEqual([key]);
  });

  test("every write uses a fresh IV", async () => {
    const { vault, storage } = await newVault();
    const ivs = new Set<string>([readStored(storage).iv]);
    for (let i = 0; i < 3; i++) {
      await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: `k${i}`, network: "evm:sepolia" });
      ivs.add(readStored(storage).iv);
    }
    await vault.setIdleMinutes(20);
    ivs.add(readStored(storage).iv);
    expect(ivs.size).toBe(5);
  });

  test("reset deletes the vault", async () => {
    const { vault, storage } = await newVault();
    await vault.reset();
    expect(storage.dump()).toEqual({});
    expect(await vault.status()).toEqual({ exists: false, unlocked: false, keys: [], idleMinutes: 15 });
    await vault.create(PASSWORD);
    expect((await vault.status()).unlocked).toBe(true);
  });
});

describe("tamper detection", () => {
  async function lockedVault() {
    const { vault, storage } = await newVault();
    const evm = newEvmKey();
    const key = await vault.importKey({ kind: "evm_pk", secret: evm.hex, label: "k", network: "evm:sepolia" });
    await vault.lock();
    return { vault, storage, key, evm };
  }

  test("a flipped byte in the ciphertext", async () => {
    const { vault, storage } = await lockedVault();
    const stored = readStored(storage);
    await writeStored(storage, { ...stored, data: flip(stored.data) });
    const err = await vault.unlock(PASSWORD).catch((e) => e);
    expect(err.code).toBe("tampered");
    expect(err.message).toMatch(/changed or damaged/);
    expect((await vault.status()).unlocked).toBe(false);
  });

  test("a flipped byte in the IV", async () => {
    const { vault, storage } = await lockedVault();
    const stored = readStored(storage);
    await writeStored(storage, { ...stored, iv: flip(stored.iv) });
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("tampered");
  });

  test("a flipped byte in the salt, or a changed round count, no longer opens", async () => {
    const { vault, storage } = await lockedVault();
    const stored = readStored(storage);
    // A changed salt or count derives a different key, which is the same thing a wrong password
    // does, so that is how it is reported. Either way nothing is decrypted.
    await writeStored(storage, { ...stored, salt: flip(stored.salt) });
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("wrong_password");
    await writeStored(storage, { ...stored, iterations: stored.iterations + 1 });
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("wrong_password");
    await writeStored(storage, stored);
    await vault.unlock(PASSWORD);
  });

  test("the data blob cannot stand in for the password check", async () => {
    // Each blob is bound to its own role, so one cannot be pasted over the other.
    const { vault, storage } = await lockedVault();
    const stored = readStored(storage);
    await writeStored(storage, { ...stored, check: { iv: stored.iv, data: stored.data } });
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("wrong_password");
  });

  test("header fields outside what this code writes are refused before any work", async () => {
    const { vault, storage } = await lockedVault();
    const stored = readStored(storage);
    for (const bad of [
      { ...stored, iterations: 1 },
      { ...stored, iterations: 2_000_000_000 },
      { ...stored, kdf: "none" },
      { ...stored, salt: "AAAA" },
      { ...stored, version: 0 },
      { ...stored, keys: "nope" },
    ]) {
      await writeStored(storage, bad);
      expect(await codeOf(vault.unlock(PASSWORD))).toBe("tampered");
      expect(await codeOf(vault.status())).toBe("tampered");
    }
    await storage.set(STORAGE_KEY, "not json");
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("tampered");
    await writeStored(storage, { ...stored, version: 2 });
    const err = await vault.unlock(PASSWORD).catch((e) => e);
    expect(err.message).toMatch(/newer version/);
  });

  test("an edited public list or idle time is put back from the encrypted copy on unlock", async () => {
    const { vault, storage, key } = await lockedVault();
    const stored = readStored(storage);
    const fake = { ...key, address: "0x000000000000000000000000000000000000dead" };
    await writeStored(storage, { ...stored, keys: [fake], idleMinutes: 240 });
    await vault.unlock(PASSWORD);
    expect(await vault.status()).toEqual({ exists: true, unlocked: true, keys: [key], idleMinutes: 15 });
    const repaired = readStored(storage);
    expect(repaired.keys).toEqual([key]);
    expect(repaired.idleMinutes).toBe(15);
  });
});

describe("change password", () => {
  test("re-encrypts under a new salt; the old password stops working", async () => {
    const { vault, storage } = await newVault();
    const evm = newEvmKey();
    const key = await vault.importKey({ kind: "evm_pk", secret: evm.hex0x, label: "k", network: "evm:sepolia" });
    const before = readStored(storage);
    const next = "a brand new password";
    await vault.changePassword(PASSWORD, next);
    const after = readStored(storage);
    expect(after.salt).not.toBe(before.salt);
    expect(after.data).not.toBe(before.data);
    expect(after.check.data).not.toBe(before.check.data);
    // Still unlocked, and later writes use the new key.
    expect((await vault.status()).unlocked).toBe(true);
    const sol = newSolKey();
    await vault.importKey({ kind: "sol_pk", secret: sol.base58, label: "s", network: "solana:devnet" });
    await vault.lock();
    expect(await codeOf(vault.unlock(PASSWORD))).toBe("wrong_password");
    await vault.unlock(next);
    expect((await vault.status()).keys.map((k) => k.address)).toEqual([key.address, sol.address]);
    expect(await vault.exportSecret(key.id, next)).toBe(evm.hex0x);
    expect(await codeOf(vault.exportSecret(key.id, PASSWORD))).toBe("wrong_password");
  });

  test("needs the right old password and a strong new one; works while locked", async () => {
    const { vault, storage } = await newVault();
    const before = storage.dump()[STORAGE_KEY];
    expect(await codeOf(vault.changePassword("wrong old password", "a brand new password"))).toBe("wrong_password");
    expect(await codeOf(vault.changePassword(PASSWORD, "short"))).toBe("weak_password");
    expect(storage.dump()[STORAGE_KEY]).toBe(before);
    await vault.lock();
    await vault.changePassword(PASSWORD, "a brand new password");
    expect((await vault.status()).unlocked).toBe(false);
    await vault.unlock("a brand new password");
  });
});

describe("import, forget, export", () => {
  test("EVM key, with and without 0x, address checked against packages/hl", async () => {
    const { vault } = await newVault();
    const a = newEvmKey();
    const b = newEvmKey();
    const ka = await vault.importKey({ kind: "evm_pk", secret: a.hex0x, label: " Main ", network: "evm:sepolia" });
    const kb = await vault.importKey({ kind: "evm_pk", secret: `  ${b.hex.toUpperCase()}\n`, label: "Second", network: "evm:sepolia" });
    expect(ka.address).toBe(a.address);
    expect(kb.address).toBe(b.address);
    expect(ka).toEqual({ id: ka.id, kind: "evm_pk", label: "Main", network: "evm:sepolia", address: a.address, addedAt: ka.addedAt });
    expect(ka.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ka.id).not.toBe(kb.id);
    expect("secret" in ka).toBe(false);
    expect((await vault.status()).keys).toEqual([ka, kb]);
  });

  test("Hyperliquid API key needs the main address", async () => {
    const { vault } = await newVault();
    const k = newEvmKey();
    const base = { kind: "hl_api" as const, secret: k.hex0x, label: "api", network: "hyperliquid:testnet" };
    expect(await codeOf(vault.importKey(base))).toBe("bad_input");
    expect(await codeOf(vault.importKey({ ...base, mainAddress: "0x1234" }))).toBe("bad_input");
    expect(await codeOf(vault.importKey({ ...base, mainAddress: MAIN.slice(2) }))).toBe("bad_input");
    const pub = await vault.importKey({ ...base, mainAddress: MAIN.toUpperCase().replace("0X", "0x") });
    expect(pub.address).toBe(k.address);
    expect(pub.mainAddress).toBe(MAIN);
  });

  test("Solana key as base58 and as a JSON array, address checked against @solana/web3.js", async () => {
    const { vault } = await newVault();
    const a = newSolKey();
    const b = newSolKey();
    const ka = await vault.importKey({ kind: "sol_pk", secret: a.base58, label: "a", network: "solana:devnet" });
    const kb = await vault.importKey({ kind: "sol_pk", secret: b.json, label: "b", network: "solana:devnet" });
    expect(ka.address).toBe(a.address);
    expect(kb.address).toBe(b.address);
  });

  test("bad keys are refused and the message never repeats the input", async () => {
    const { vault } = await newVault();
    const evm = newEvmKey();
    const sol = newSolKey();
    const halves = Uint8Array.from(sol.bytes);
    halves[40] = halves[40]! ^ 1; // public half no longer matches the seed
    const bad: Array<{ kind: "evm_pk" | "sol_pk" | "hl_api"; secret: string }> = [
      { kind: "evm_pk", secret: "" },
      { kind: "evm_pk", secret: evm.hex.slice(2) },
      { kind: "evm_pk", secret: `${evm.hex}00` },
      { kind: "evm_pk", secret: evm.hex.replace(/.$/, "z") },
      { kind: "evm_pk", secret: "0".repeat(64) },
      { kind: "evm_pk", secret: "f".repeat(64) },
      { kind: "evm_pk", secret: sol.base58 },
      { kind: "sol_pk", secret: evm.hex },
      { kind: "sol_pk", secret: base58.encode(sol.bytes.subarray(0, 32)) },
      { kind: "sol_pk", secret: JSON.stringify(Array.from(sol.bytes.subarray(0, 63))) },
      { kind: "sol_pk", secret: JSON.stringify([...Array.from(sol.bytes.subarray(0, 63)), 256]) },
      { kind: "sol_pk", secret: "[1,2," },
      { kind: "sol_pk", secret: base58.encode(halves) },
      { kind: "sol_pk", secret: "not base58 0OIl" },
    ];
    for (const b of bad) {
      const err = await vault.importKey({ ...b, label: "x", network: "n", mainAddress: MAIN }).catch((e) => e);
      expect(err).toBeInstanceOf(VaultError);
      expect(err.code).toBe("bad_key");
      if (b.secret.length > 8) expect(err.message).not.toContain(b.secret.slice(0, 8));
    }
    expect(await codeOf(vault.importKey({ kind: "evm_pk", secret: evm.hex, label: "", network: "n" }))).toBe("bad_input");
    expect(await codeOf(vault.importKey({ kind: "evm_pk", secret: evm.hex, label: "x", network: " " }))).toBe("bad_input");
    expect(await codeOf(vault.importKey({ kind: "nope" as any, secret: evm.hex, label: "x", network: "n" }))).toBe("bad_input");
    expect((await vault.status()).keys).toEqual([]);
  });

  test("duplicates are refused: same kind, network and address", async () => {
    const { vault } = await newVault();
    const evm = newEvmKey();
    const sol = newSolKey();
    await vault.importKey({ kind: "evm_pk", secret: evm.hex, label: "a", network: "evm:sepolia" });
    expect(await codeOf(vault.importKey({ kind: "evm_pk", secret: evm.hex0x, label: "b", network: "evm:sepolia" }))).toBe("duplicate");
    await vault.importKey({ kind: "sol_pk", secret: sol.base58, label: "s", network: "solana:devnet" });
    expect(await codeOf(vault.importKey({ kind: "sol_pk", secret: sol.json, label: "s2", network: "solana:devnet" }))).toBe("duplicate");
    // A different network or kind is a different entry.
    await vault.importKey({ kind: "evm_pk", secret: evm.hex, label: "c", network: "evm:base-sepolia" });
    await vault.importKey({ kind: "hl_api", secret: evm.hex, label: "d", network: "evm:sepolia", mainAddress: MAIN });
    expect((await vault.status()).keys.length).toBe(4);
  });

  test("forget removes the key for good", async () => {
    const { vault, storage } = await newVault();
    const a = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "a", network: "n" });
    const b = await vault.importKey({ kind: "sol_pk", secret: newSolKey().base58, label: "b", network: "n" });
    await vault.forget(a.id);
    expect(await codeOf(vault.forget(a.id))).toBe("not_found");
    expect((await vault.status()).keys).toEqual([b]);
    expect(readStored(storage).keys).toEqual([b]);
    expect(await codeOf(vault.signHlAction({ keyId: a.id, action: ORDER, nonce: 1 }))).toBe("not_found");
    expect(await codeOf(vault.exportSecret(a.id, PASSWORD))).toBe("not_found");
    await vault.lock();
    await vault.unlock(PASSWORD);
    expect((await vault.status()).keys).toEqual([b]);
  });

  test("export needs the password and gives the secret back in its import format", async () => {
    const { vault } = await newVault();
    const e1 = newEvmKey();
    const e2 = newEvmKey();
    const s1 = newSolKey();
    const s2 = newSolKey();
    const k1 = await vault.importKey({ kind: "evm_pk", secret: e1.hex0x, label: "1", network: "n" });
    const k2 = await vault.importKey({ kind: "hl_api", secret: e2.hex, label: "2", network: "n", mainAddress: MAIN });
    const k3 = await vault.importKey({ kind: "sol_pk", secret: s1.base58, label: "3", network: "n" });
    const k4 = await vault.importKey({ kind: "sol_pk", secret: s2.json, label: "4", network: "n" });
    expect(await codeOf(vault.exportSecret(k1.id, "not the password"))).toBe("wrong_password");
    expect(await codeOf(vault.exportSecret(k1.id, undefined as any))).toBe("wrong_password");
    expect(await vault.exportSecret(k1.id, PASSWORD)).toBe(e1.hex0x);
    expect(await vault.exportSecret(k2.id, PASSWORD)).toBe(e2.hex);
    expect(await vault.exportSecret(k3.id, PASSWORD)).toBe(s1.base58);
    expect(JSON.parse(await vault.exportSecret(k4.id, PASSWORD))).toEqual(Array.from(s2.bytes));
    expect(Keypair.fromSecretKey(base58.decode(await vault.exportSecret(k3.id, PASSWORD))).publicKey.toBase58()).toBe(s1.address);
    // Export asks for the password, so it also works on a locked vault, and leaves it locked.
    await vault.lock();
    expect(await vault.exportSecret(k1.id, PASSWORD)).toBe(e1.hex0x);
    expect((await vault.status()).unlocked).toBe(false);
  });
});

describe("what is saved", () => {
  test("storage never holds a secret as bytes, hex, base58, base64 or a number list", async () => {
    const { vault, storage } = await newVault();
    const evm = newEvmKey();
    const api = newEvmKey();
    const sol = newSolKey();
    const sol2 = newSolKey();
    await vault.importKey({ kind: "evm_pk", secret: evm.hex0x, label: "e", network: "evm:sepolia" });
    await vault.importKey({ kind: "hl_api", secret: api.hex, label: "a", network: "hyperliquid:testnet", mainAddress: MAIN });
    await vault.importKey({ kind: "sol_pk", secret: sol.base58, label: "s", network: "solana:devnet" });
    await vault.importKey({ kind: "sol_pk", secret: sol2.json, label: "s2", network: "solana:devnet" });
    await vault.setIdleMinutes(30);
    await vault.changePassword(PASSWORD, "a brand new password");

    const check = () => {
      const saved = JSON.stringify(storage.dump());
      const lower = saved.toLowerCase();
      const raw = Buffer.concat([
        ...Object.values(readStored(storage))
          .flatMap((v: any) => (typeof v === "string" ? [v] : v && typeof v.data === "string" ? [v.iv, v.data] : []))
          .map((s: string) => Buffer.from(s, "base64")),
      ]);
      for (const k of [evm, api]) {
        expect(lower).not.toContain(k.hex.toLowerCase());
        expect(saved).not.toContain(Buffer.from(k.bytes).toString("base64"));
        expect(saved).not.toContain(Buffer.from(k.bytes).toString("base64url"));
        expect(raw.includes(Buffer.from(k.bytes))).toBe(false);
        expect(raw.includes(Buffer.from(k.hex, "utf8"))).toBe(false);
      }
      for (const k of [sol, sol2]) {
        const seed = Buffer.from(k.bytes.subarray(0, 32));
        expect(saved).not.toContain(k.base58);
        expect(saved).not.toContain(base58.encode(seed));
        expect(lower).not.toContain(Buffer.from(k.bytes).toString("hex"));
        expect(lower).not.toContain(seed.toString("hex"));
        expect(saved).not.toContain(Buffer.from(k.bytes).toString("base64"));
        expect(saved).not.toContain(seed.toString("base64"));
        expect(saved).not.toContain(Array.from(k.bytes).join(","));
        expect(saved).not.toContain(Array.from(seed).join(","));
        expect(raw.includes(seed)).toBe(false);
        expect(raw.includes(Buffer.from(k.base58, "utf8"))).toBe(false);
      }
      expect(saved).not.toContain(PASSWORD);
      expect(saved).not.toContain("a brand new password");
      // The public half is there on purpose.
      expect(saved).toContain(evm.address);
      expect(saved).toContain(sol.address);
    };
    check();
    await vault.lock();
    check();
    expect(Object.keys(storage.dump())).toEqual([STORAGE_KEY]);
  });

  test("a lock that lands in the middle of a save does not lose or blank the key", async () => {
    const inner = memoryStorage();
    let lockDuringSet: (() => Promise<void>) | null = null;
    const storage = {
      ...inner,
      async set(k: string, v: string) {
        if (lockDuringSet) await lockDuringSet();
        await inner.set(k, v);
      },
    };
    const vault = createVault(storage);
    await vault.create(PASSWORD);
    const evm = newEvmKey();
    lockDuringSet = () => vault.lock();
    const key = await vault.importKey({ kind: "evm_pk", secret: evm.hex0x, label: "k", network: "n" });
    lockDuringSet = null;
    expect((await vault.status()).unlocked).toBe(false);
    await vault.unlock(PASSWORD);
    expect((await vault.status()).keys).toEqual([key]);
    expect(await vault.exportSecret(key.id, PASSWORD)).toBe(evm.hex0x);
  });

  test("a failed save rolls the change back", async () => {
    const inner = memoryStorage();
    let fail = false;
    const storage = {
      ...inner,
      async set(k: string, v: string) {
        if (fail) throw new Error("disk full");
        await inner.set(k, v);
      },
    };
    const vault = createVault(storage);
    await vault.create(PASSWORD);
    const kept = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "kept", network: "n" });
    fail = true;
    await expect(vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "lost", network: "n" })).rejects.toThrow("disk full");
    await expect(vault.forget(kept.id)).rejects.toThrow("disk full");
    await expect(vault.setIdleMinutes(99)).rejects.toThrow("disk full");
    fail = false;
    expect(await vault.status()).toEqual({ exists: true, unlocked: true, keys: [kept], idleMinutes: 15 });
    expect((await vault.signHlAction({ keyId: kept.id, action: ORDER, nonce: 1, network: "testnet" })).v).toBeGreaterThanOrEqual(27);
  });
});

describe("locking", () => {
  test("idle auto-lock follows the injected clock", async () => {
    let t = 1_000_000;
    const { vault } = await newVault({ now: () => t, idleMinutes: 5 });
    const key = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "k", network: "n" });
    t += 4 * 60_000;
    expect((await vault.status()).unlocked).toBe(true); // reading the status is not activity
    vault.touch();
    t += 4 * 60_000;
    expect((await vault.status()).unlocked).toBe(true);
    t += 60_000 - 1;
    expect((await vault.status()).unlocked).toBe(true);
    t += 1;
    expect((await vault.status()).unlocked).toBe(false);
    expect(await codeOf(vault.signHlAction({ keyId: key.id, action: ORDER, nonce: 1 }))).toBe("locked");
    // Signing counts as activity.
    await vault.unlock(PASSWORD);
    t += 4 * 60_000;
    await vault.signHlAction({ keyId: key.id, action: ORDER, nonce: 1, network: "testnet" });
    t += 4 * 60_000;
    expect((await vault.status()).unlocked).toBe(true);
    // An expired vault refuses the call that finds it expired, with no status read in between.
    t += 5 * 60_000;
    expect(await codeOf(vault.signHlAction({ keyId: key.id, action: ORDER, nonce: 1, network: "testnet" }))).toBe("locked");
    vault.touch(); // touching a locked vault does not wake it
    expect((await vault.status()).unlocked).toBe(false);
  });

  test("setIdleMinutes takes 1 to 240, is saved, and changes the timer", async () => {
    let t = 0;
    const { vault, storage } = await newVault({ now: () => t });
    for (const bad of [0, 241, 1.5, NaN, "10" as any]) expect(await codeOf(vault.setIdleMinutes(bad))).toBe("bad_input");
    await vault.setIdleMinutes(1);
    expect(readStored(storage).idleMinutes).toBe(1);
    t += 60_000;
    expect(await vault.status()).toEqual({ exists: true, unlocked: false, keys: [], idleMinutes: 1 });
    expect(await codeOf(vault.setIdleMinutes(10))).toBe("locked");
    await vault.unlock(PASSWORD);
    await vault.setIdleMinutes(240);
    t += 239 * 60_000;
    expect((await vault.status()).unlocked).toBe(true);
    // A reopened vault reads the saved setting.
    const again = createVault(storage, { now: () => t });
    expect((await again.status()).idleMinutes).toBe(240);
  });

  test("the timer locks on its own, with no call made", async () => {
    let t = 0;
    const { vault } = await newVault({ now: () => t, idleMinutes: 1, checkEveryMs: 10 });
    let changes = 0;
    vault.onChange(() => changes++);
    await new Promise((r) => setTimeout(r, 40));
    expect(changes).toBe(0);
    t += 60_000;
    await new Promise((r) => setTimeout(r, 60));
    expect(changes).toBe(1);
    expect((await vault.status()).unlocked).toBe(false);
  });

  test("after lock every call that needs a key fails with 'locked' and the secret buffers are zeroed", async () => {
    const { vault } = await newVault();
    const evm = newEvmKey();
    const sol = newSolKey();
    const ek = await vault.importKey({ kind: "evm_pk", secret: evm.hex, label: "e", network: "hyperliquid:testnet" });
    const sk = await vault.importKey({ kind: "sol_pk", secret: sol.base58, label: "s", network: "solana:devnet" });

    // Catch the very buffers the vault hands to the signers: these are its in-memory secrets.
    const secpSpy = vi.spyOn(secp256k1, "sign");
    const edSpy = vi.spyOn(ed25519, "sign");
    await vault.signHlAction({ keyId: ek.id, action: ORDER, nonce: 1 });
    await vault.signSolanaTx({ keyId: sk.id, txBase64: solTx(sol.keypair) });
    const evmHeld = secpSpy.mock.calls[0]![1] as Uint8Array;
    const solSeedHeld = edSpy.mock.calls[0]![1] as Uint8Array;
    const solHeld = new Uint8Array(solSeedHeld.buffer, solSeedHeld.byteOffset, 64);
    secpSpy.mockRestore();
    edSpy.mockRestore();
    expect(evmHeld).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(evmHeld).toString("hex")).toBe(evm.hex);
    expect(Buffer.from(solHeld).equals(Buffer.from(sol.bytes))).toBe(true);

    await vault.lock();
    expect(evmHeld.every((b) => b === 0)).toBe(true);
    expect(solHeld.every((b) => b === 0)).toBe(true);
    expect(evmHeld.length).toBe(32);
    expect(solHeld.length).toBe(64);

    expect(await codeOf(vault.signHlAction({ keyId: ek.id, action: ORDER, nonce: 1 }))).toBe("locked");
    expect(await codeOf(vault.signSolanaTx({ keyId: sk.id, txBase64: solTx(sol.keypair) }))).toBe("locked");
    expect(await codeOf(vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "x", network: "n" }))).toBe("locked");
    expect(await codeOf(vault.forget(ek.id))).toBe("locked");
    expect(await codeOf(vault.setIdleMinutes(10))).toBe("locked");
    const err = await vault.signHlAction({ keyId: ek.id, action: ORDER, nonce: 1 }).catch((e) => e);
    expect(err.message).toBe("The vault is locked. Enter your password to unlock it.");

    // Unlocking again gives working keys back from storage.
    await vault.unlock(PASSWORD);
    await vault.signHlAction({ keyId: ek.id, action: ORDER, nonce: 1 });
  });

  test("the idle lock zeroes memory too, and so does forget", async () => {
    let t = 0;
    const { vault } = await newVault({ now: () => t, idleMinutes: 1 });
    const a = newEvmKey();
    const b = newEvmKey();
    const ka = await vault.importKey({ kind: "evm_pk", secret: a.hex, label: "a", network: "n" });
    const kb = await vault.importKey({ kind: "evm_pk", secret: b.hex, label: "b", network: "n" });
    const spy = vi.spyOn(secp256k1, "sign");
    await vault.signHlAction({ keyId: ka.id, action: ORDER, nonce: 1, network: "testnet" });
    await vault.signHlAction({ keyId: kb.id, action: ORDER, nonce: 1, network: "testnet" });
    const heldA = spy.mock.calls[0]![1] as Uint8Array;
    const heldB = spy.mock.calls[1]![1] as Uint8Array;
    spy.mockRestore();
    await vault.forget(ka.id);
    expect(heldA.every((x) => x === 0)).toBe(true);
    expect(heldB.some((x) => x !== 0)).toBe(true);
    t += 60_000;
    vault.touch();
    expect(heldB.every((x) => x === 0)).toBe(true);
  });

  test("onChange fires on unlock, lock and key list changes; unsubscribe stops it", async () => {
    const vault = createVault(memoryStorage());
    const seen: string[] = [];
    let label = "";
    const off = vault.onChange(() => seen.push(label));
    vault.onChange(() => {
      throw new Error("a broken listener must not break the vault");
    });
    label = "create";
    await vault.create(PASSWORD);
    label = "import";
    const k = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "k", network: "n" });
    label = "idle";
    await vault.setIdleMinutes(9);
    label = "lock";
    await vault.lock();
    await vault.lock(); // already locked: no second event
    label = "unlock";
    await vault.unlock(PASSWORD);
    label = "forget";
    await vault.forget(k.id);
    label = "password";
    await vault.changePassword(PASSWORD, "a brand new password");
    expect(seen).toEqual(["create", "import", "idle", "lock", "unlock", "forget", "password"]);
    off();
    await vault.lock();
    expect(seen.length).toBe(7);
  });

  test("lockOnHide locks on pagehide, given a document or a window", async () => {
    const { vault } = await newVault();
    const win = new EventTarget();
    const off = vault.lockOnHide({ defaultView: win } as any);
    win.dispatchEvent(new Event("visibilitychange"));
    expect((await vault.status()).unlocked).toBe(true);
    win.dispatchEvent(new Event("pagehide"));
    expect((await vault.status()).unlocked).toBe(false);
    off();
    await vault.unlock(PASSWORD);
    win.dispatchEvent(new Event("pagehide"));
    expect((await vault.status()).unlocked).toBe(true);
    const plain = new EventTarget();
    vault.lockOnHide(plain as any);
    plain.dispatchEvent(new Event("pagehide"));
    expect((await vault.status()).unlocked).toBe(false);
  });
});
