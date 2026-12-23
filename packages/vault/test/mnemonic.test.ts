import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { recoverMessageAddress } from "viem";
import { deriveKeys, isMnemonic, makeMnemonic, signTextWithPhrase } from "../src/mnemonic";
import { createVault, memoryStorage } from "../src";

// The standard BIP-39 test phrase; its first accounts are published by every wallet that supports it.
const TEST = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("recovery phrase", () => {
  it("makes twelve valid words, different every time", () => {
    const a = makeMnemonic(), b = makeMnemonic();
    expect(a.split(" ")).toHaveLength(12);
    expect(isMnemonic(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it("rejects words that are not a phrase", () => {
    expect(isMnemonic("hello world")).toBe(false);
    expect(isMnemonic(TEST.replace("about", "abandon"))).toBe(false); // bad checksum
  });

  it("derives the same EVM account as MetaMask (m/44'/60'/0'/0/0)", () => {
    expect(deriveKeys(TEST).evm.address).toBe("0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
  });

  it("derives the same Solana account as Phantom (m/44'/501'/0'/0')", () => {
    const { sol } = deriveKeys(TEST);
    expect(sol.address).toBe("HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk");
    // the 64-byte secret is a real keypair for that address
    expect(Keypair.fromSecretKey(base58.decode(sol.secret)).publicKey.toBase58()).toBe(sol.address);
  });

  it("ignores spacing and capitals in what the person types", () => {
    expect(deriveKeys(`  ${TEST.toUpperCase().replace(/ /g, "   ")} `).evm.address).toBe(deriveKeys(TEST).evm.address);
  });

  it("signs in with the phrase's EVM key", async () => {
    const { address, signature } = await signTextWithPhrase(TEST, "tome sign-in");
    expect(await recoverMessageAddress({ message: "tome sign-in", signature: signature as `0x${string}` })).toBe(address);
  });

  it("goes into the vault as an EVM and a Solana key with the same addresses", async () => {
    const v = createVault(memoryStorage());
    await v.create("a long enough password");
    const k = deriveKeys(TEST);
    const e = await v.importKey({ kind: "evm_pk", label: "EVM", network: "evm:sepolia", secret: k.evm.secret });
    const s = await v.importKey({ kind: "sol_pk", label: "Solana", network: "solana:devnet", secret: k.sol.secret });
    expect(e.address.toLowerCase()).toBe(k.evm.address.toLowerCase());
    expect(s.address).toBe(k.sol.address);
  });
});
