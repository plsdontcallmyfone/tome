// Client for tome's mandate vault program on Solana devnet (programs/mandate). It builds instructions and
// unsigned transactions and reads state; it never holds a user's key. The user signs open, deposit,
// withdraw, limits and revoke in their own wallet. Only the trading-only agent key (sealed server side)
// signs swaps, and the program checks every swap against the user's on-chain limits.
// Call shapes follow programs/tests/devnet.cjs, which runs a real round trip on devnet.
import anchorPkg from "@coral-xyz/anchor";
import type { Idl, Program as ProgramT } from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createSyncNativeInstruction,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction, type AccountMeta, type Signer,
} from "@solana/web3.js";
import mandateIdl from "./idl/mandate.json" with { type: "json" };
import testammIdl from "./idl/testamm.json" with { type: "json" };
import devnet from "./devnet.json" with { type: "json" };

const { Program } = anchorPkg;

export const VAULT_RENT = 890_880;
export const MAX_MINTS = 4;
export const SIDE_BUY = 0;
export const SIDE_SELL = 1;
export const LAMPORTS = 1_000_000_000;
/** Venue slots in the on-chain config. Slot 0 on devnet is the test pool program (testamm). */
export const VENUE_TESTAMM = 0;

export const MANDATE_PROGRAM = new PublicKey(mandateIdl.address);
export const TESTAMM_PROGRAM = new PublicKey(testammIdl.address);
export const DEVNET = devnet as {
  network: string; mandate: string; testamm: string; config: string; royaltyPool: string; attestor: string;
  treasury: string; testMint: string; pool: string; poolBase: string; poolQuote: string;
};
export const DEFAULT_RPC = "https://api.devnet.solana.com";

const le64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const pda = (seeds: (string | Buffer | PublicKey)[], program: PublicKey) =>
  PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : Buffer.isBuffer(s) ? s : s.toBuffer())), program)[0];

export const configPda = () => pda(["mconfig"], MANDATE_PROGRAM);
export const royaltyPoolPda = () => pda(["royalty"], MANDATE_PROGRAM);
export const mandatePda = (user: PublicKey, mandateId: bigint) => pda(["mandate", user, le64(mandateId)], MANDATE_PROGRAM);
export const vaultPda = (mandate: PublicKey) => pda(["vault", mandate], MANDATE_PROGRAM);
export const epochPda = (epochId: bigint) => pda(["epoch", le64(epochId)], MANDATE_PROGRAM);
export const claimPda = (epochId: bigint, index: number) => { const i = Buffer.alloc(4); i.writeUInt32LE(index); return pda(["claim", le64(epochId), i], MANDATE_PROGRAM); };
export const testammPoolPda = (mint: PublicKey) => pda(["pool", mint], TESTAMM_PROGRAM);
export const ataOf = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);

/** The user's limits, in plain numbers. Lamport amounts are bigint. */
export interface Limits {
  venues: number;              // bitmask over the config's venue slots
  anyMint: boolean;
  mints: string[];             // at most 4; ignored when anyMint
  maxInPerTrade: bigint;       // lamports of SOL value per trade
  windowCap: bigint;           // lamports of SOL value per window
  windowSecs: number;
  maxTradesPerWindow: number;
  expiryTs: number;            // unix seconds, 0 = none
  paused: boolean;
}
export interface Terms { perfFeeBps: number; royaltyBps: number; settleIntervalSecs: number }

export interface MandateState {
  address: string; vault: string; user: string; agent: string; feeTo: string; mandateId: bigint; revoked: boolean;
  limits: Limits; terms: Terms; windowStart: number; windowUsed: bigint; windowTrades: number;
  deposited: bigint; withdrawn: bigint; feesAgent: bigint; feesProtocol: bigint; feesRoyalty: bigint;
  hwm: bigint; lastSettle: number; trades: bigint; volume: bigint;
  /** vault lamports above rent: the SOL the user can withdraw right now (tokens held are not counted) */
  equity: bigint;
}

export function checkLimits(l: Limits): void {
  if (l.mints.length > MAX_MINTS) throw new Error(`at most ${MAX_MINTS} tokens can be allowed`);
  if (!l.anyMint && l.mints.length === 0) throw new Error("allow at least one token, or any token");
  if (!(l.windowSecs > 0)) throw new Error("the limit window must be longer than 0 seconds");
  if (l.mints.includes(NATIVE_MINT.toBase58())) throw new Error("wrapped SOL cannot be an allowed token");
  if (l.maxInPerTrade <= 0n || l.windowCap <= 0n) throw new Error("per-trade and window limits must be above 0");
  if (l.venues < 0 || l.venues > 15) throw new Error("bad venue mask");
}

/** Limits in the shape the program's Anchor types take. */
export function encodeLimits(l: Limits) {
  checkLimits(l);
  const mints = [...l.mints.map((m) => new PublicKey(m))];
  while (mints.length < MAX_MINTS) mints.push(PublicKey.default);
  return {
    venues: l.venues, anyMint: l.anyMint, nMints: l.mints.length, mints,
    maxInPerTrade: new BN(l.maxInPerTrade.toString()), windowCap: new BN(l.windowCap.toString()), windowSecs: l.windowSecs,
    maxTradesPerWindow: l.maxTradesPerWindow, expiryTs: new BN(l.expiryTs), paused: l.paused,
  };
}

function decodeLimits(x: any): Limits {
  return {
    venues: x.venues, anyMint: x.anyMint, mints: (x.mints as PublicKey[]).slice(0, x.nMints).map((m) => m.toBase58()),
    maxInPerTrade: BigInt(x.maxInPerTrade.toString()), windowCap: BigInt(x.windowCap.toString()), windowSecs: x.windowSecs,
    maxTradesPerWindow: x.maxTradesPerWindow, expiryTs: Number(x.expiryTs.toString()), paused: x.paused,
  };
}

export const limitsAllow = (l: Limits, mint: string) => mint !== NATIVE_MINT.toBase58() && (l.anyMint || l.mints.includes(mint));

/** Constant-product output with no fee, exactly as the test pool computes it (integer floor). */
export function cpOut(reserveIn: bigint, reserveOut: bigint, amountIn: bigint): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  return (reserveOut * amountIn) / (reserveIn + amountIn);
}
/** The least output to accept: the quote less `slippageBps`, never below 1. */
export function minOut(quote: bigint, slippageBps: number): bigint {
  const m = (quote * BigInt(10_000 - Math.round(slippageBps))) / 10_000n;
  return m > 0n ? m : 1n;
}

export interface PoolQuote {
  mint: string; decimals: number; reserveBase: bigint; reserveQuote: bigint;
  /** SOL per whole token at the pool's current ratio, before any trade */
  spotSolPerToken: number;
}

export class MandateClient {
  readonly conn: Connection;
  readonly program: ProgramT<Idl>;
  readonly amm: ProgramT<Idl>;

  constructor(rpc: string = process.env.TOME_SOL_RPC ?? DEFAULT_RPC) {
    this.conn = new Connection(rpc, "confirmed");
    const provider = { connection: this.conn } as any;
    this.program = new Program(mandateIdl as Idl, provider);
    this.amm = new Program(testammIdl as Idl, provider);
  }

  /** The program's instruction builders. The vendored IDL is plain JSON, so they are untyped here. */
  private get m(): any { return this.program.methods; }

  // ---------------------------------------------------------------- reads

  async mandate(address: PublicKey): Promise<MandateState | null> {
    const info = await this.conn.getAccountInfo(address);
    if (!info || !info.owner.equals(MANDATE_PROGRAM)) return null;
    const m: any = this.program.coder.accounts.decode("mandate", info.data);
    const vault = vaultPda(address);
    const lamports = await this.conn.getBalance(vault);
    const big = (v: any) => BigInt(v.toString());
    return {
      address: address.toBase58(), vault: vault.toBase58(), user: m.user.toBase58(), agent: m.agent.toBase58(), feeTo: m.feeTo.toBase58(),
      mandateId: big(m.mandateId), revoked: m.revoked, limits: decodeLimits(m.limits),
      terms: { perfFeeBps: m.terms.perfFeeBps, royaltyBps: m.terms.royaltyBps, settleIntervalSecs: m.terms.settleIntervalSecs },
      windowStart: Number(m.windowStart.toString()), windowUsed: big(m.windowUsed), windowTrades: m.windowTrades,
      deposited: big(m.deposited), withdrawn: big(m.withdrawn), feesAgent: big(m.feesAgent), feesProtocol: big(m.feesProtocol), feesRoyalty: big(m.feesRoyalty),
      hwm: big(m.hwm), lastSettle: Number(m.lastSettle.toString()), trades: big(m.trades), volume: big(m.volume),
      equity: BigInt(Math.max(0, lamports - VAULT_RENT)),
    };
  }

  async config(): Promise<{ admin: string; protocolBps: number; buybackVault: string; attestor: string; venues: string[]; maxRoyaltyBps: number; challengeSecs: number; swapsPaused: boolean }> {
    const info = await this.conn.getAccountInfo(configPda());
    if (!info) throw new Error("the mandate program is not set up on this network");
    const c: any = this.program.coder.accounts.decode("mConfig", info.data);
    return {
      admin: c.admin.toBase58(), protocolBps: c.protocolBps, buybackVault: c.buybackVault.toBase58(), attestor: c.attestor.toBase58(),
      venues: (c.venues as PublicKey[]).map((v) => v.toBase58()), maxRoyaltyBps: c.maxRoyaltyBps, challengeSecs: Number(c.challengeSecs.toString()), swapsPaused: c.swapsPaused,
    };
  }

  /** Token amount (raw units) a vault holds of a mint; 0 when the token account does not exist. */
  async vaultTokens(mandate: PublicKey, mint: PublicKey): Promise<bigint> {
    const r = await this.conn.getTokenAccountBalance(ataOf(vaultPda(mandate), mint)).catch(() => null);
    return r ? BigInt(r.value.amount) : 0n;
  }

  /** The test pool for a mint on devnet, or null when there is none. */
  async pool(mint: PublicKey): Promise<PoolQuote | null> {
    const p = testammPoolPda(mint);
    const [base, quote] = await Promise.all([
      this.conn.getTokenAccountBalance(ataOf(p, mint)).catch(() => null),
      this.conn.getTokenAccountBalance(ataOf(p, NATIVE_MINT)).catch(() => null),
    ]);
    if (!base || !quote) return null;
    const reserveBase = BigInt(base.value.amount), reserveQuote = BigInt(quote.value.amount);
    if (reserveBase === 0n || reserveQuote === 0n) return null;
    const decimals = base.value.decimals;
    return { mint: mint.toBase58(), decimals, reserveBase, reserveQuote, spotSolPerToken: (Number(reserveQuote) / LAMPORTS) / (Number(reserveBase) / 10 ** decimals) };
  }

  // ---------------------------------------------------------------- user-signed instructions

  async openIx(p: { user: PublicKey; mandateId: bigint; agent: PublicKey; feeTo: PublicKey; limits: Limits; terms: Terms; deposit: bigint }): Promise<TransactionInstruction> {
    const mandate = mandatePda(p.user, p.mandateId);
    return this.m
      .open(new BN(p.mandateId.toString()), p.agent, p.feeTo, encodeLimits(p.limits), p.terms, new BN(p.deposit.toString()))
      .accountsStrict({ user: p.user, config: configPda(), mandate, vault: vaultPda(mandate), systemProgram: SystemProgram.programId })
      .instruction();
  }

  private userOp(user: PublicKey, mandate: PublicKey) {
    return { user, mandate, vault: vaultPda(mandate), systemProgram: SystemProgram.programId };
  }

  depositIx(user: PublicKey, mandate: PublicKey, lamports: bigint): Promise<TransactionInstruction> {
    return this.m.deposit(new BN(lamports.toString())).accountsStrict(this.userOp(user, mandate)).instruction();
  }
  withdrawSolIx(user: PublicKey, mandate: PublicKey, lamports: bigint): Promise<TransactionInstruction> {
    return this.m.withdrawSol(new BN(lamports.toString())).accountsStrict(this.userOp(user, mandate)).instruction();
  }
  withdrawTokenIx(user: PublicKey, mandate: PublicKey, mint: PublicKey, amount: bigint): Promise<TransactionInstruction> {
    const vault = vaultPda(mandate);
    return this.m.withdrawToken(new BN(amount.toString())).accountsStrict({
      user, mandate, vault, mint, vaultAta: ataOf(vault, mint), userAta: ataOf(user, mint),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
  }
  setLimitsIx(user: PublicKey, mandate: PublicKey, limits: Limits): Promise<TransactionInstruction> {
    return this.m.setLimits(encodeLimits(limits)).accountsStrict({ user, mandate }).instruction();
  }
  setAgentIx(user: PublicKey, mandate: PublicKey, agent: PublicKey): Promise<TransactionInstruction> {
    return this.m.setAgent(agent).accountsStrict({ user, mandate }).instruction();
  }
  revokeIx(user: PublicKey, mandate: PublicKey): Promise<TransactionInstruction> {
    return this.m.revoke().accountsStrict({ user, mandate }).instruction();
  }
  /** Creates the vault's token account for an allowed mint. Anyone may pay; the agent does before a first buy. */
  addMintIx(payer: PublicKey, mandate: PublicKey, mint: PublicKey): Promise<TransactionInstruction> {
    const vault = vaultPda(mandate);
    return this.m.addMint().accountsStrict({
      payer, mandate, vault, mint, vaultAta: ataOf(vault, mint),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
  }

  // ---------------------------------------------------------------- agent-signed swap

  /** A swap through the devnet test pool. `amountIn` is lamports on a buy, raw token units on a sell. */
  async swapTestammIx(p: { agent: PublicKey; mandate: PublicKey; mint: PublicKey; side: 0 | 1; amountIn: bigint; minOut: bigint }): Promise<TransactionInstruction> {
    const vault = vaultPda(p.mandate);
    const base = ataOf(vault, p.mint), wsol = ataOf(vault, NATIVE_MINT);
    const pool = testammPoolPda(p.mint);
    const data = this.amm.coder.instruction.encode("swap", { dir: p.side, mode: 0, amountIn: new BN(p.amountIn.toString()), minOut: new BN(p.minOut.toString()) });
    // the venue's own accounts, in its order; the trailing program id is Anchor's "none" for its optional account
    const keys: [PublicKey, boolean][] = [
      [vault, true], [p.mint, false], [base, true], [wsol, true], [pool, false], [ataOf(pool, p.mint), true], [ataOf(pool, NATIVE_MINT), true],
      [TOKEN_PROGRAM_ID, false], [SystemProgram.programId, false], [TESTAMM_PROGRAM, false],
    ];
    const remaining: AccountMeta[] = [
      { pubkey: TESTAMM_PROGRAM, isWritable: false, isSigner: false },
      ...keys.map(([pubkey, isWritable]) => ({ pubkey, isWritable, isSigner: false })),
    ];
    return this.m.swap(VENUE_TESTAMM, p.side, new BN(p.amountIn.toString()), new BN(p.minOut.toString()), data).accountsStrict({
      agent: p.agent, config: configPda(), mandate: p.mandate, vault, mint: p.mint, baseAta: base, wsolAta: wsol, wsolMint: NATIVE_MINT,
      baseTokenProgram: TOKEN_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).remainingAccounts(remaining).instruction();
  }

  // ---------------------------------------------------------------- swap from the user's own imported key

  /**
   * A swap through the devnet test pool signed by the wallet itself (an imported Solana key, no vault).
   * `amountIn` is lamports on a buy, raw token units on a sell. The pool trades wrapped SOL, so a buy
   * wraps exactly `amountIn` into the wallet's own wSOL account first, and both sides unwrap that account
   * back to the same wallet afterwards. Every account written here belongs to `user` or to the pool:
   * nothing in this list can send value to a third address.
   */
  async directSwapTestammIxs(p: { user: PublicKey; mint: PublicKey; side: 0 | 1; amountIn: bigint; minOut: bigint }): Promise<TransactionInstruction[]> {
    const base = ataOf(p.user, p.mint), wsol = ataOf(p.user, NATIVE_MINT);
    const pool = testammPoolPda(p.mint);
    const ixs: TransactionInstruction[] = [createAssociatedTokenAccountIdempotentInstruction(p.user, wsol, p.user, NATIVE_MINT)];
    if (p.side === SIDE_BUY) {
      ixs.push(
        SystemProgram.transfer({ fromPubkey: p.user, toPubkey: wsol, lamports: p.amountIn }),
        createSyncNativeInstruction(wsol),
        createAssociatedTokenAccountIdempotentInstruction(p.user, base, p.user, p.mint),
      );
    }
    ixs.push(await (this.amm.methods as any).swap(p.side, 0, new BN(p.amountIn.toString()), new BN(p.minOut.toString())).accountsStrict({
      user: p.user, mint: p.mint, userBase: base, userQuote: wsol, pool, poolBase: ataOf(pool, p.mint), poolQuote: ataOf(pool, NATIVE_MINT),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId, extra: null,
    }).instruction());
    ixs.push(createCloseAccountInstruction(wsol, p.user, p.user));
    return ixs;
  }

  /** Token amount (raw units) a wallet holds of a mint in its own token account; 0 when there is none. */
  async walletTokens(owner: PublicKey, mint: PublicKey): Promise<bigint> {
    const r = await this.conn.getTokenAccountBalance(ataOf(owner, mint)).catch(() => null);
    return r ? BigInt(r.value.amount) : 0n;
  }

  /**
   * What a confirmed swap moved through the test pool, read from the transaction itself: lamports the pool
   * gained (a buy) or paid out (a sell, negative). Null when the node cannot return the transaction yet.
   */
  async poolQuoteDelta(signature: string, mint: PublicKey): Promise<bigint | null> {
    const account = ataOf(testammPoolPda(mint), NATIVE_MINT).toBase58();
    for (let i = 0; i < 8; i++) {
      const tx = await this.conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
      if (tx?.meta) {
        const keys = tx.transaction.message.getAccountKeys().staticAccountKeys.map((k) => k.toBase58());
        const idx = keys.indexOf(account);
        const amt = (list: typeof tx.meta.preTokenBalances) => list?.find((b) => b.accountIndex === idx)?.uiTokenAmount.amount;
        const pre = amt(tx.meta.preTokenBalances), post = amt(tx.meta.postTokenBalances);
        return idx < 0 || pre === undefined || post === undefined ? null : BigInt(post) - BigInt(pre);
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return null;
  }

  // ---------------------------------------------------------------- settle and royalties

  /** The royalty pool's counters (lamports) and the id the next epoch must use. */
  async royaltyPool(): Promise<{ totalIn: bigint; totalAllocated: bigint; totalClaimed: bigint; nextEpoch: bigint }> {
    const info = await this.conn.getAccountInfo(royaltyPoolPda());
    if (!info) throw new Error("the royalty pool is not set up on this network");
    const p: any = this.program.coder.accounts.decode("royaltyPool", info.data);
    const big = (v: any) => BigInt(v.toString());
    return { totalIn: big(p.totalIn), totalAllocated: big(p.totalAllocated), totalClaimed: big(p.totalClaimed), nextEpoch: big(p.nextEpoch) };
  }
  async epoch(epochId: bigint): Promise<{ id: bigint; root: Uint8Array; total: bigint; claimed: bigint; postedTs: number; claimAfterTs: number } | null> {
    const info = await this.conn.getAccountInfo(epochPda(epochId));
    if (!info) return null;
    const e: any = this.program.coder.accounts.decode("epoch", info.data);
    const big = (v: any) => BigInt(v.toString());
    return { id: big(e.id), root: Uint8Array.from(e.root), total: big(e.total), claimed: big(e.claimed), postedTs: Number(e.postedTs.toString()), claimAfterTs: Number(e.claimAfterTs.toString()) };
  }
  /** True once a leaf has been claimed (its receipt account exists). */
  async claimed(epochId: bigint, index: number): Promise<boolean> {
    return (await this.conn.getAccountInfo(claimPda(epochId, index))) !== null;
  }

  /**
   * The attestor must sign when the mandate has a royalty rate (even at 0 attributed) or when
   * attributedBps is above 0. Only a mandate with no royalty rate can be settled by anyone at 0.
   */
  async settleIx(p: { mandate: PublicKey; feeTo: PublicKey; buybackVault: PublicKey; attributedBps: number; attestor?: PublicKey }): Promise<TransactionInstruction> {
    return this.m.settle(p.attributedBps).accountsStrict({
      config: configPda(), mandate: p.mandate, vault: vaultPda(p.mandate), pool: royaltyPoolPda(), buybackVault: p.buybackVault, feeTo: p.feeTo,
      attestor: p.attestor ?? null, systemProgram: SystemProgram.programId,
    }).instruction();
  }
  postEpochIx(p: { attestor: PublicKey; epochId: bigint; root: Uint8Array; total: bigint }): Promise<TransactionInstruction> {
    if (p.root.length !== 32) throw new Error("the root must be 32 bytes");
    return this.m.postEpoch(new BN(p.epochId.toString()), [...p.root], new BN(p.total.toString())).accountsStrict({
      attestor: p.attestor, config: configPda(), pool: royaltyPoolPda(), epoch: epochPda(p.epochId), systemProgram: SystemProgram.programId,
    }).instruction();
  }
  claimIx(p: { payer: PublicKey; payee: PublicKey; epochId: bigint; index: number; amount: bigint; proof: Uint8Array[] }): Promise<TransactionInstruction> {
    return this.m.claim(new BN(p.epochId.toString()), p.index, new BN(p.amount.toString()), p.proof.map((x) => [...x])).accountsStrict({
      payer: p.payer, pool: royaltyPoolPda(), epoch: epochPda(p.epochId), receipt: claimPda(p.epochId, p.index), payee: p.payee, systemProgram: SystemProgram.programId,
    }).instruction();
  }

  // ---------------------------------------------------------------- transactions

  private budget(): TransactionInstruction[] {
    return [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 })];
  }

  /** An unsigned transaction for the user's wallet: recent blockhash, the user pays the fee. Base64. */
  async unsignedTx(feePayer: PublicKey, ixs: TransactionInstruction[]): Promise<{ tx: string; blockhash: string; lastValidBlockHeight: number }> {
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer, blockhash, lastValidBlockHeight }).add(...this.budget(), ...ixs);
    return { tx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), blockhash, lastValidBlockHeight };
  }

  /** Sign with keys the server holds (the agent, or test keys) and wait for confirmation. */
  async send(ixs: TransactionInstruction[], signers: Signer[]): Promise<string> {
    const tx = new Transaction().add(...this.budget(), ...ixs);
    try {
      return await sendAndConfirmTransaction(this.conn, tx, signers, { commitment: "confirmed" });
    } catch (e) {
      throw new Error(programError(e));
    }
  }

  /**
   * Send a transaction a device signed, only if it is exactly the one tome prepared and `signer` signed it
   * (checkSignedTx). Waits for confirmation and returns the signature.
   */
  async submitExact(signedBase64: string, preparedBase64: string, signer: string): Promise<string> {
    const tx = checkSignedTx(signedBase64, preparedBase64, signer);
    try {
      const sig = await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
      const latest = await this.conn.getLatestBlockhash("confirmed");
      const res = await this.conn.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash ?? latest.blockhash, lastValidBlockHeight: tx.lastValidBlockHeight ?? latest.lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error(`the transaction failed: ${JSON.stringify(res.value.err)}`);
      return sig;
    } catch (e) {
      throw new Error(programError(e));
    }
  }

  /** Relay a transaction the user signed, after checking it only calls programs tome's own builders use. */
  async submitSigned(base64: string): Promise<string> {
    const tx = Transaction.from(Buffer.from(base64, "base64"));
    for (const ix of tx.instructions) {
      if (!RELAY_PROGRAMS.has(ix.programId.toBase58())) throw new Error(`this transaction calls ${ix.programId.toBase58()}, which tome does not relay`);
    }
    if (!tx.verifySignatures(true)) throw new Error("the transaction is not fully signed");
    try {
      const sig = await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
      const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed");
      const res = await this.conn.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash ?? blockhash, lastValidBlockHeight: tx.lastValidBlockHeight ?? lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error(`the transaction failed: ${JSON.stringify(res.value.err)}`);
      return sig;
    } catch (e) {
      throw new Error(programError(e));
    }
  }
}

/**
 * A transaction a device signed, checked against the one tome prepared (docs/VAULT.md V2). The message
 * must be the prepared message byte for byte, the fee payer and only signer must be `signer`, and its
 * signature must verify. Returns the transaction ready to send. Pure: no network.
 */
export function checkSignedTx(signedBase64: string, preparedBase64: string, signer: string): Transaction {
  let signed: Transaction, prepared: Transaction;
  try { signed = Transaction.from(Buffer.from(signedBase64, "base64")); } catch { throw new Error("that is not a Solana transaction"); }
  try { prepared = Transaction.from(Buffer.from(preparedBase64, "base64")); } catch { throw new Error("the prepared transaction could not be read"); }
  if (!Buffer.from(signed.serializeMessage()).equals(Buffer.from(prepared.serializeMessage()))) {
    throw new Error("the signed transaction is not the one tome prepared");
  }
  if (signed.feePayer?.toBase58() !== signer || signed.signatures.length !== 1 || signed.signatures[0]!.publicKey.toBase58() !== signer) {
    throw new Error("the transaction must be signed by the registered key and nobody else");
  }
  if (!signed.signatures[0]!.signature || !signed.verifySignatures(true)) throw new Error("the transaction's signature does not verify for the registered key");
  return signed;
}

const RELAY_PROGRAMS = new Set([
  MANDATE_PROGRAM.toBase58(), SystemProgram.programId.toBase58(), ComputeBudgetProgram.programId.toBase58(),
  ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
]);

/** The program's own error name and message when a transaction failed, else the plain message. */
export function programError(e: unknown): string {
  const any = e as any;
  const logs: string[] = any?.logs ?? any?.transactionLogs ?? [];
  const line = logs.find((l) => l.includes("AnchorError") || l.includes("Error Message"));
  if (line) {
    const m = line.match(/Error Code: (\w+).*Error Message: (.*?)\.?$/);
    if (m) return `${m[1]}: ${m[2]}`;
    return line.replace(/^Program log: /, "");
  }
  return (any?.message ?? String(e)).split("\n")[0];
}

export function keypairFromFile(text: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(text)));
}
