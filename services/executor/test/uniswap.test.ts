// The uniswap plugin's submit check, with no network and no database: a signed copy must carry exactly the
// prepared fields and recover to the registered key, on an allowlisted chain.
import { describe, expect, test } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { privateKeyToAccount } from "viem/accounts";
import { uniswap } from "../src/venues/uniswap.ts";
import { SubmitError, type EvmSign, type EvmTx } from "../src/index.ts";

const key = () => privateKeyToAccount(`0x${Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex")}`);
const ROUTER = "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E";
const tx = (o: Partial<EvmTx> = {}): EvmTx => ({ type: "eip1559", chainId: 11155111, nonce: 3, to: ROUTER, data: "0x5ae401dc00", value: "0x2386f26fc10000", gas: "0x30d40", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x5f5e100", kind: "swap", ...o });
const signTx = (acct: ReturnType<typeof key>, t: EvmTx) => acct.signTransaction({ type: "eip1559", chainId: t.chainId, nonce: t.nonce, to: t.to, data: t.data, value: BigInt(t.value), gas: BigInt(t.gas), maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas) });
const prepared = (keyAddress: string, txs: EvmTx[]) => ({ sign: { venue: "evm", network: "sepolia", keyAddress: keyAddress.toLowerCase(), chainId: txs[0]!.chainId, txs, expiresAt: new Date().toISOString() } as EvmSign as any, summary: [], ctx: {} });

describe("uniswap verify", () => {
  test("accepts the exact transactions signed by the registered key, approve first", async () => {
    const k = key();
    const txs = [tx({ kind: "approve", to: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", value: "0x0", data: "0x095ea7b3" }), tx({ nonce: 4 })];
    const signed = [await signTx(k, txs[0]!), await signTx(k, txs[1]!)];
    expect(() => uniswap.verify(prepared(k.address, txs), { signedTxs: signed })).not.toThrow();
  });
  test("refuses another signer", async () => {
    const k = key(), other = key();
    const t = tx();
    const signed = await signTx(other, t);
    expect(() => uniswap.verify(prepared(k.address, [t]), { signedTxs: [signed] })).toThrow(/was not signed by/);
  });
  for (const [what, change] of [
    ["gas", { gas: "0x30d41" }], ["value", { value: "0x1" }], ["data", { data: "0x5ae401dc01" }], ["nonce", { nonce: 4 }], ["target", { to: "0x1111111111111111111111111111111111111111" }], ["fee", { maxFeePerGas: "0x3b9aca01" }],
  ] as const) {
    test(`refuses a copy with another ${what}`, async () => {
      const k = key();
      const t = tx();
      const signed = await signTx(k, { ...t, ...change } as EvmTx);
      expect(() => uniswap.verify(prepared(k.address, [t]), { signedTxs: [signed] })).toThrow(/not the one tome prepared/);
    });
  }
  test("refuses a payload for a chain outside the allowlist, even signed", async () => {
    const k = key();
    const t = tx({ chainId: 10 }); // OP Mainnet: not on the list
    const signed = await signTx(k, t);
    expect(() => uniswap.verify(prepared(k.address, [t]), { signedTxs: [signed] })).toThrow(SubmitError);
  });
  test("refuses the wrong count, garbage and a missing body", async () => {
    const k = key();
    const t = tx();
    const s = await signTx(k, t);
    expect(() => uniswap.verify(prepared(k.address, [t]), { signedTxs: [s, s] })).toThrow(SubmitError);
    expect(() => uniswap.verify(prepared(k.address, [t]), { signedTxs: ["0x02zz"] })).toThrow(SubmitError);
    expect(() => uniswap.verify(prepared(k.address, [t]), {})).toThrow(SubmitError);
  });
});
