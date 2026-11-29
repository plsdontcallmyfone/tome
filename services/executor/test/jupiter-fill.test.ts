// The fill of a confirmed Jupiter swap, read from the transaction's balance changes (fillFromTx). No network.
import { test, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { fillFromTx } from "../src/venues/jupiter.ts";

const SOL = "So11111111111111111111111111111111111111112";
const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const owner = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey.toBase58();
const tb = (mint: string, who: string, amount: string, accountIndex = 3) => ({ accountIndex, mint, owner: who, uiTokenAmount: { amount, decimals: 8 } });
const tx = (meta: any) => ({ meta, transaction: { message: { staticAccountKeys: [owner] } } });

test("a SOL buy: the token arrives in the owner's account; SOL spent is the exact amount in, not the lamport change (that also pays rent)", () => {
  const f = fillFromTx(tx({
    fee: 5000, preBalances: [1_000_000_000, 0], postBalances: [1_000_000_000 - 20_000_000 - 5000 - 2_039_280, 2_039_280],
    preTokenBalances: [tb(TSLAX, other, "999")], postTokenBalances: [tb(TSLAX, owner.toBase58(), "351657", 4), tb(TSLAX, other, "999")],
  }), owner.toBase58(), SOL, TSLAX, 20_000_000n);
  expect(f).toEqual({ spentRaw: 20_000_000n, gotRaw: 351_657n, feeLamports: 5000 });
});

test("a sell to SOL: tokens out of the owner's account, SOL in from the payer's lamports plus the fee", () => {
  const f = fillFromTx(tx({
    fee: 7000, preBalances: [500_000_000], postBalances: [500_000_000 + 19_877_210 - 7000],
    preTokenBalances: [tb(TSLAX, owner.toBase58(), "350000")], postTokenBalances: [tb(TSLAX, owner.toBase58(), "0")],
  }), owner.toBase58(), TSLAX, SOL, 350_000n);
  expect(f).toEqual({ spentRaw: 350_000n, gotRaw: 19_877_210n, feeLamports: 7000 });
});

test("a transaction paid by another wallet is refused", () => {
  expect(() => fillFromTx(tx({ fee: 0, preBalances: [0], postBalances: [0], preTokenBalances: [], postTokenBalances: [] }), other, SOL, TSLAX, 1n)).toThrow(/fee payer/);
});
