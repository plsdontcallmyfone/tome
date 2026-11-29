import { describe, test, expect } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey as SolPublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { parseSolanaTx } from "../src/index";
import { codeOf, newEvmKey, newSolKey, newVault } from "./helpers";

const blockhash = () => Keypair.generate().publicKey.toBase58();
const MEMO = new SolPublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

async function vaultWithSol() {
  const { vault } = await newVault();
  const sol = newSolKey();
  const pub = await vault.importKey({ kind: "sol_pk", secret: sol.base58, label: "s", network: "solana:devnet" });
  return { vault, sol, pub };
}

function unsignedLegacy(tx: Transaction): string {
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

describe("signSolanaTx, legacy", () => {
  test("single signer: web3.js accepts it as fully signed and the signature matches web3.js's own", async () => {
    const { vault, sol, pub } = await vaultWithSol();
    const tx = new Transaction({ feePayer: sol.keypair.publicKey, recentBlockhash: blockhash() });
    tx.add(SystemProgram.transfer({ fromPubkey: sol.keypair.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 12345 }));
    const unsigned = unsignedLegacy(tx);
    const signedB64 = await vault.signSolanaTx({ keyId: pub.id, txBase64: unsigned });

    const back = Transaction.from(Buffer.from(signedB64, "base64"));
    expect(back.verifySignatures()).toBe(true);
    // serialize() throws unless every required signature is present and valid.
    expect(back.serialize().toString("base64")).toBe(signedB64);
    expect(back.signatures.length).toBe(1);
    expect(back.signatures[0]!.publicKey.toBase58()).toBe(pub.address);
    expect(ed25519.verify(back.signatures[0]!.signature!, back.serializeMessage(), sol.keypair.publicKey.toBytes())).toBe(true);

    // ed25519 is deterministic, so the vault's signature is exactly the one web3.js makes.
    tx.sign(sol.keypair);
    expect(signedB64).toBe(tx.serialize().toString("base64"));
    // Only the signature slot changed.
    const a = Buffer.from(unsigned, "base64");
    const b = Buffer.from(signedB64, "base64");
    expect(b.length).toBe(a.length);
    expect(b.subarray(65).equals(a.subarray(65))).toBe(true);
  });

  test("second of two signers: fills its own slot and leaves the other signature alone", async () => {
    const { vault, sol, pub } = await vaultWithSol();
    const payer = Keypair.generate();
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash() });
    tx.add(SystemProgram.transfer({ fromPubkey: sol.keypair.publicKey, toPubkey: payer.publicKey, lamports: 5 }));
    tx.add(new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from("tome") }));

    // Before anyone signed: only our slot is filled, so web3.js still sees it as incomplete.
    const half = Transaction.from(Buffer.from(await vault.signSolanaTx({ keyId: pub.id, txBase64: unsignedLegacy(tx) }), "base64"));
    expect(half.verifySignatures(false)).toBe(true);
    expect(half.verifySignatures(true)).toBe(false);
    expect(half.signatures.find((s) => s.publicKey.equals(sol.keypair.publicKey))!.signature).not.toBeNull();
    expect(half.signatures.find((s) => s.publicKey.equals(payer.publicKey))!.signature).toBeNull();

    // After the payer signed first.
    tx.partialSign(payer);
    const payerSig = Buffer.from(tx.signatures.find((s) => s.publicKey.equals(payer.publicKey))!.signature!);
    const full = Transaction.from(Buffer.from(await vault.signSolanaTx({ keyId: pub.id, txBase64: unsignedLegacy(tx) }), "base64"));
    expect(full.verifySignatures()).toBe(true);
    expect(() => full.serialize()).not.toThrow();
    expect(Buffer.from(full.signatures.find((s) => s.publicKey.equals(payer.publicKey))!.signature!).equals(payerSig)).toBe(true);
    const parsed = parseSolanaTx(full.serialize());
    expect(parsed.version).toBe("legacy");
    expect(parsed.signers.map((k) => new SolPublicKey(k).toBase58())).toEqual([payer.publicKey.toBase58(), pub.address]);
  });

  test("a transaction with many accounts (length prefix past one byte)", async () => {
    const { vault, sol, pub } = await vaultWithSol();
    const tx = new Transaction({ feePayer: sol.keypair.publicKey, recentBlockhash: blockhash() });
    const keys = Array.from({ length: 20 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false }));
    tx.add(new TransactionInstruction({ programId: MEMO, keys, data: Buffer.alloc(200, 7) }));
    const signed = Transaction.from(Buffer.from(await vault.signSolanaTx({ keyId: pub.id, txBase64: unsignedLegacy(tx) }), "base64"));
    expect(signed.verifySignatures()).toBe(true);
  });
});

describe("signSolanaTx, v0", () => {
  function v0(payer: Keypair, extraSigner?: Keypair, lookup?: AddressLookupTableAccount) {
    const instructions = [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 777 })];
    if (extraSigner) {
      instructions.push(new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: extraSigner.publicKey, isSigner: true, isWritable: false }], data: Buffer.from("hi") }));
    }
    if (lookup) {
      instructions.push(
        new TransactionInstruction({ programId: MEMO, keys: lookup.state.addresses.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.from("lut") })
      );
    }
    const message = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash(), instructions }).compileToV0Message(lookup ? [lookup] : []);
    return new VersionedTransaction(message);
  }

  test("single signer: equals web3.js's own signature and verifies", async () => {
    const { vault, sol, pub } = await vaultWithSol();
    const tx = v0(sol.keypair);
    const signedB64 = await vault.signSolanaTx({ keyId: pub.id, txBase64: Buffer.from(tx.serialize()).toString("base64") });
    const back = VersionedTransaction.deserialize(Buffer.from(signedB64, "base64"));
    expect(back.version).toBe(0);
    expect(back.signatures.length).toBe(1);
    expect(ed25519.verify(back.signatures[0]!, back.message.serialize(), sol.keypair.publicKey.toBytes())).toBe(true);
    tx.sign([sol.keypair]);
    expect(signedB64).toBe(Buffer.from(tx.serialize()).toString("base64"));
    expect(parseSolanaTx(back.serialize()).version).toBe(0);
  });

  test("with an address lookup table and a second signer", async () => {
    const { vault, sol, pub } = await vaultWithSol();
    const payer = Keypair.generate();
    const lookup = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: {
        deactivationSlot: 2n ** 64n - 1n,
        lastExtendedSlot: 1,
        lastExtendedSlotStartIndex: 0,
        authority: undefined,
        addresses: Array.from({ length: 6 }, () => Keypair.generate().publicKey),
      },
    });
    const tx = v0(payer, sol.keypair, lookup);
    expect(tx.message.addressTableLookups.length).toBe(1);
    tx.sign([payer]);
    const signedB64 = await vault.signSolanaTx({ keyId: pub.id, txBase64: Buffer.from(tx.serialize()).toString("base64") });
    const back = VersionedTransaction.deserialize(Buffer.from(signedB64, "base64"));
    const msg = back.message.serialize();
    const signerKeys = back.message.staticAccountKeys.slice(0, back.message.header.numRequiredSignatures);
    expect(signerKeys.length).toBe(2);
    signerKeys.forEach((k, i) => expect(ed25519.verify(back.signatures[i]!, msg, k.toBytes())).toBe(true));
    tx.sign([sol.keypair]);
    expect(signedB64).toBe(Buffer.from(tx.serialize()).toString("base64"));
  });
});

describe("signSolanaTx refuses", () => {
  test("a transaction that does not need this key, garbage, and the wrong kind of key", async () => {
    const { vault, pub } = await vaultWithSol();
    const other = Keypair.generate();
    const tx = new Transaction({ feePayer: other.publicKey, recentBlockhash: blockhash() });
    tx.add(SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
    const b64 = unsignedLegacy(tx);
    const err = await vault.signSolanaTx({ keyId: pub.id, txBase64: b64 }).catch((e) => e);
    expect(err.code).toBe("bad_input");
    expect(err.message).toMatch(/does not ask for a signature from this key/);

    const raw = Buffer.from(b64, "base64");
    const bad = [
      "",
      "!!!not base64!!!",
      Buffer.alloc(10).toString("base64"),
      raw.subarray(0, 80).toString("base64"),
      Buffer.concat([Buffer.from([2]), raw.subarray(1)]).toString("base64"), // claims two signatures
      Buffer.concat([raw.subarray(0, 65), Buffer.from([0x81]), raw.subarray(65)]).toString("base64"), // version 1
    ];
    for (const b of bad) expect(await codeOf(vault.signSolanaTx({ keyId: pub.id, txBase64: b }))).toBe("bad_input");

    const evm = await vault.importKey({ kind: "evm_pk", secret: newEvmKey().hex, label: "e", network: "evm:sepolia" });
    expect(await codeOf(vault.signSolanaTx({ keyId: evm.id, txBase64: b64 }))).toBe("bad_input");
    expect(await codeOf(vault.signSolanaTx({ keyId: "nope", txBase64: b64 }))).toBe("not_found");
  });
});

test("a Solana key signs only for the network it was imported for", async () => {
  const { Keypair, SystemProgram, Transaction, PublicKey } = await import("@solana/web3.js");
  const { vault } = await newVault();
  const sol = newSolKey();
  const key = await vault.importKey({ kind: "sol_pk", secret: sol.base58, label: "devnet key", network: "solana:devnet" });
  const kp: InstanceType<typeof Keypair> = sol.keypair;
  const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: new PublicKey(new Uint8Array(32).fill(7)).toBase58() })
    .add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: kp.publicKey, lamports: 1 }));
  const b64 = Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
  await expect(vault.signSolanaTx({ keyId: key.id, txBase64: b64, network: "mainnet" })).rejects.toThrow(/solana:devnet, not solana:mainnet/);
  expect(await vault.signSolanaTx({ keyId: key.id, txBase64: b64, network: "devnet" })).toMatch(/^[A-Za-z0-9+/=]+$/);
});
