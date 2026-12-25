import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { recoverMessageAddress } from "viem";
import { deriveKeys, isMnemonic, makeMnemonic, signTextWithPhrase } from "../src/mnemonic";
import { PHRASE_VENUES, createVault, importPhrase, memoryStorage } from "../src";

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

  it("importPhrase adds one key per mainnet venue and leaves an older testnet key alone", async () => {
    expect(PHRASE_VENUES.map((v) => v.network)).toEqual(["hyperliquid:mainnet", "evm:arbitrum", "evm:base", "evm:ethereum", "solana:mainnet"]);
    const v = createVault(memoryStorage());
    await v.create("a long enough password");
    const k = deriveKeys(TEST);
    const old = await v.importKey({ kind: "evm_pk", label: "Sepolia", network: "evm:sepolia", secret: k.evm.secret });
    const first = await importPhrase(v, TEST);
    expect(first.ids).toHaveLength(5);
    expect(first.ids).not.toContain(old.id);
    const st = await v.status();
    expect(st.keys.map((x) => x.network).sort()).toEqual(["evm:arbitrum", "evm:base", "evm:ethereum", "evm:sepolia", "hyperliquid:mainnet", "solana:mainnet"]);
    // twice is the same (deduped by address and network)
    const again = await importPhrase(v, TEST);
    expect(again.ids.sort()).toEqual(first.ids.sort());
    expect((await v.status()).keys).toHaveLength(6);
    // the Hyperliquid mainnet key never signs a testnet order, and the mainnet Solana key never signs devnet
    const hl = st.keys.find((x) => x.network === "hyperliquid:mainnet")!;
    const order = { type: "order", orders: [{ a: 0, b: true, p: "1", s: "1", r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" };
    await expect(v.signHlAction({ keyId: hl.id, action: order as any, nonce: 1, network: "testnet" })).rejects.toThrow();
    expect((await v.signHlAction({ keyId: hl.id, action: order as any, nonce: 1, network: "mainnet" })).v).toBeGreaterThanOrEqual(27);
    const sol = st.keys.find((x) => x.network === "solana:mainnet")!;
    await expect(v.signSolanaTx({ keyId: sol.id, txBase64: "AA==", network: "devnet" })).rejects.toThrow(/solana:mainnet/);
  });
});
