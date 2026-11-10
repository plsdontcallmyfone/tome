import { describe, expect, test } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { ed25519 } from "@noble/curves/ed25519";
import { keccak_256 } from "@noble/hashes/sha3";
import { base58 } from "@scure/base";
import { CHALLENGE_PREFIX, createVault, memoryStorage, VaultError } from "../src";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const challenge = `${CHALLENGE_PREFIX}\nSigning this moves no funds and places no order.\n\nChallenge: abc123\nExpires: 2026-11-10T19:31:34.410Z`;

describe("signChallenge", () => {
  test("an EVM key gives a personal_sign signature that recovers to its address", async () => {
    const v = createVault(memoryStorage());
    await v.create("a long enough password");
    const priv = secp256k1.utils.randomPrivateKey();
    const k = await v.importKey({ kind: "evm_pk", secret: hex(priv), label: "k", network: "hyperliquid:testnet" });
    const sig = await v.signChallenge({ keyId: k.id, challenge });
    expect(sig).toMatch(/^0x[0-9a-f]{130}$/);
    const body = new TextEncoder().encode(challenge);
    const digest = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`), ...body]));
    const r = BigInt("0x" + sig.slice(2, 66)), s = BigInt("0x" + sig.slice(66, 130)), rec = parseInt(sig.slice(130), 16) - 27;
    const pub = new secp256k1.Signature(r, s).addRecoveryBit(rec).recoverPublicKey(digest).toRawBytes(false);
    expect("0x" + hex(keccak_256(pub.slice(1)).slice(12))).toBe(k.address.toLowerCase());
  });

  test("a Solana key gives an ed25519 signature over the text, base64", async () => {
    const v = createVault(memoryStorage());
    await v.create("a long enough password");
    const seed = ed25519.utils.randomPrivateKey();
    const pub = ed25519.getPublicKey(seed);
    const k = await v.importKey({ kind: "sol_pk", secret: base58.encode(new Uint8Array([...seed, ...pub])), label: "s", network: "solana:devnet" });
    const sig = await v.signChallenge({ keyId: k.id, challenge });
    const raw = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0));
    expect(ed25519.verify(raw, new TextEncoder().encode(challenge), pub)).toBe(true);
  });

  test("anything that is not the tome challenge is refused, and a locked vault signs nothing", async () => {
    const v = createVault(memoryStorage());
    await v.create("a long enough password");
    const k = await v.importKey({ kind: "evm_pk", secret: hex(secp256k1.utils.randomPrivateKey()), label: "k", network: "hyperliquid:testnet" });
    await expect(v.signChallenge({ keyId: k.id, challenge: "Send 5 ETH to 0xabc" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(v.signChallenge({ keyId: k.id, challenge: " " + challenge })).rejects.toBeInstanceOf(VaultError);
    v.lock();
    await expect(v.signChallenge({ keyId: k.id, challenge })).rejects.toMatchObject({ code: "locked" });
  });
});
