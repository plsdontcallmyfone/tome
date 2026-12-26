// Jupiter on Solana mainnet (docs/KEYS.md N6, lane 2b).
//
// Quotes and swaps go through Swap API v2 `/build` (https://developers.jup.ag/docs/swap/build): it returns the
// route's raw instructions, its lookup tables and a recent blockhash, and tome compiles the v0 message itself with
// the user's registered key as fee payer. The device signs exactly those message bytes and tome relays the result
// through its own RPC. Never `/order`: its JupiterZ (RFQ) routes are filled by a market maker through Jupiter's
// `/execute` and cannot be relayed by anyone else.
//
// Before anything is compiled, every instruction Jupiter sent is checked against what a swap needs (checkSwapIxs):
// known programs only, the taker is the only signer, SOL moves only into the taker's own wrapped SOL account, token
// accounts are created for and closed to the taker, and the swap pays out to the taker's own token account. A route
// that does anything else is refused, so a wrong answer from the API cannot move the user's funds elsewhere.
//
// Tokens v2 (search, by mint or text) and Price v3 are here too, with the safety checks a buy must pass (rugChecks).
// Keyless use is limited to about one call every two seconds; JUPITER_API_KEY (x-api-key) lifts that. The key is
// never logged or put in an error.
import {
  AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedMessage, VersionedTransaction,
} from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import type { Route, RouteOrder, RouteProvider } from "./index.ts";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/** Jupiter's route_v2 instruction: accounts start [authority, source, destination, source mint, destination mint]. */
const ROUTE_V2 = "bb64facc31c4af14";
/** The most compute units a transaction may ask for. */
export const MAX_CU_LIMIT = 1_400_000;
/**
 * A quote needs a taker even when nobody will sign it (a price check before anything is signed). This is the example wallet from
 * Jupiter's own API reference; it is only ever used to read a quote, never to build something that is signed.
 */
export const QUOTE_TAKER = "GkwFnmMDvn3HGMpJpWBg8tgJxr3NxNvg3AXxvXVPbRGJ";

// ------------------------------------------------------------------------------------------------ http

const BASE = () => process.env.TOME_JUP_API_URL || "https://api.jup.ag";
const apiKey = () => process.env.JUPITER_API_KEY || null;
let chain: Promise<unknown> = Promise.resolve();
let lastAt = 0;

/**
 * One GET to Jupiter. Keyless calls are spaced out (keyless is 0.5 requests a second, 30 a minute in a sliding
 * window, https://developers.jup.ag/docs/portal/rate-limits); a 429 waits until x-ratelimit-reset (at most 20 s)
 * and tries again, twice at most.
 */
export async function jupGet<T = any>(path: string, params: Record<string, string | number | boolean | undefined | null>): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  const url = `${BASE()}${path}?${qs}`;
  const run = async (): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const gap = apiKey() ? 0 : 2100;
      const wait = lastAt + gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastAt = Date.now();
      const key = apiKey();
      const res = await fetch(url, { headers: key ? { "x-api-key": key } : {}, signal: AbortSignal.timeout(15_000) });
      if (res.status === 429 && attempt < 2) {
        const reset = Number(res.headers.get("x-ratelimit-reset"));
        const ms = Number.isFinite(reset) && reset > 0 ? reset * 1000 - Date.now() + 250 : 3000;
        await new Promise((r) => setTimeout(r, Math.min(20_000, Math.max(1000, ms))));
        continue;
      }
      const text = await res.text();
      let body: any = null;
      try { body = JSON.parse(text); } catch { /* not json */ }
      if (!res.ok) {
        const why = typeof body?.error === "string" ? body.error.slice(0, 200) : `status ${res.status}`;
        throw new Error(`Jupiter ${path} answered: ${why}`);
      }
      if (body === null) throw new Error(`Jupiter ${path} did not answer with JSON`);
      return body as T;
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

// ------------------------------------------------------------------------------------------------ /build

export interface JupIx { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }
export interface JupBuild {
  inputMint: string; outputMint: string; inAmount: string; outAmount: string; otherAmountThreshold: string;
  swapMode: string; slippageBps: number; priceImpactPct: string;
  routePlan: { percent: number; bps: number; swapInfo: { ammKey: string; label: string; inputMint: string; outputMint: string; inAmount: string; outAmount: string } }[];
  computeBudgetInstructions: JupIx[]; setupInstructions: JupIx[]; swapInstruction: JupIx; cleanupInstruction: JupIx | null;
  otherInstructions: JupIx[]; tipInstruction: JupIx | null;
  addressesByLookupTableAddress: Record<string, string[]> | null;
  blockhashWithMetadata: { blockhash: number[]; lastValidBlockHeight: number };
  transactionVersion?: number;
}

export interface BuildParams {
  inputMint: string; outputMint: string; amount: bigint | string; taker: string; slippageBps: number;
  /** tome's platform fee; only sent with a feeAccount */
  platformFeeBps?: number; feeAccount?: string | null;
}

const isIx = (x: any): x is JupIx =>
  x && typeof x.programId === "string" && typeof x.data === "string" && Array.isArray(x.accounts) &&
  x.accounts.every((a: any) => a && typeof a.pubkey === "string" && typeof a.isSigner === "boolean" && typeof a.isWritable === "boolean");

/** Check the shape of a /build answer; throws a plain sentence when something a swap needs is missing. */
export function parseBuild(j: any): JupBuild {
  const bad = (what: string) => { throw new Error(`Jupiter's route is missing ${what}`); };
  if (!j || typeof j !== "object") bad("everything");
  for (const k of ["inputMint", "outputMint", "inAmount", "outAmount", "otherAmountThreshold"]) if (typeof j[k] !== "string") bad(k);
  if (!/^\d+$/.test(j.inAmount) || !/^\d+$/.test(j.outAmount) || !/^\d+$/.test(j.otherAmountThreshold)) bad("whole amounts");
  if (!isIx(j.swapInstruction)) bad("the swap instruction");
  for (const k of ["computeBudgetInstructions", "setupInstructions", "otherInstructions"]) if (!Array.isArray(j[k]) || !j[k].every(isIx)) bad(k);
  if (j.cleanupInstruction != null && !isIx(j.cleanupInstruction)) bad("a readable cleanup instruction");
  const bh = j.blockhashWithMetadata;
  if (!bh || !Array.isArray(bh.blockhash) || bh.blockhash.length !== 32 || typeof bh.lastValidBlockHeight !== "number") bad("a recent blockhash");
  if (j.transactionVersion !== undefined && j.transactionVersion !== 0) bad("a v0 transaction");
  if (!Array.isArray(j.routePlan)) bad("the route plan");
  return { ...j, cleanupInstruction: j.cleanupInstruction ?? null, tipInstruction: j.tipInstruction ?? null, priceImpactPct: String(j.priceImpactPct ?? "0") } as JupBuild;
}

/**
 * Byte budgets asked of /build (`maxBytes`, which counts Jupiter's own swap only): tome adds a compute unit limit
 * instruction (about 8 bytes) to what Jupiter sizes, so the first ask leaves a little room and the second more.
 * A Solana transaction is at most 1232 bytes.
 */
export const BUILD_MAX_BYTES = [1200, 1100] as const;

/** Ask Jupiter for a route and its instructions (ExactIn). Nothing is signed or sent. */
export async function buildSwap(p: BuildParams & { maxBytes?: number }): Promise<JupBuild> {
  const fee = p.platformFeeBps && p.platformFeeBps > 0 && p.feeAccount ? { platformFeeBps: p.platformFeeBps, feeAccount: p.feeAccount } : {};
  const j = await jupGet("/swap/v2/build", {
    inputMint: p.inputMint, outputMint: p.outputMint, amount: String(p.amount), taker: p.taker, slippageBps: p.slippageBps,
    transactionVersion: "0", maxBytes: p.maxBytes ?? BUILD_MAX_BYTES[0], ...fee,
  });
  return parseBuild(j);
}

/** True when compileSwap refused a route for its size; the caller asks again with a smaller byte budget. */
export const isTooBig = (e: unknown) => /does not fit in one Solana transaction/.test((e as Error)?.message ?? "");

/** A /build answer as a route (amounts in base units). Jupiter's outAmount is what the taker receives. */
export function routeOf(b: JupBuild): Route {
  return {
    provider: "jupiter", inputToken: b.inputMint, outputToken: b.outputMint, amountIn: b.inAmount, amountOut: b.outAmount,
    minOut: b.otherAmountThreshold, netOut: b.outAmount, priceImpact: Math.abs(Number(b.priceImpactPct) || 0),
    hops: b.routePlan.map((r) => r.swapInfo.label), raw: b,
  };
}

export const jupiterProvider: RouteProvider = {
  name: "jupiter",
  supports: (o) => o.chain === "solana" && o.network === "mainnet",
  async quote(o: RouteOrder) {
    const b = await buildSwap({ inputMint: o.inputToken, outputMint: o.outputToken, amount: o.amountIn, taker: o.taker ?? QUOTE_TAKER, slippageBps: o.slippageBps });
    return [routeOf(b)];
  },
};

// ------------------------------------------------------------------------------------- what a swap may do

/** The taker's associated token account for a mint under a token program. */
export function ataOf(owner: string, mint: string, tokenProgram: string = TOKEN_PROGRAM): string {
  return PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), new PublicKey(tokenProgram).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(ATA_PROGRAM))[0].toBase58();
}
const atasOf = (owner: string, mint: string) => new Set([ataOf(owner, mint, TOKEN_PROGRAM), ataOf(owner, mint, TOKEN_2022_PROGRAM)]);
const raw = (ix: JupIx) => Buffer.from(ix.data, "base64");

/**
 * Refuse a route that does more than swap for the taker. Throws a sentence naming the first thing that is wrong.
 * Allowed: compute budget (price only; tome sets the limit), associated token account creation paid by and for the
 * taker, SOL moved only into the taker's wrapped SOL account, sync native, closing an account back to the taker,
 * and the Jupiter program, with the taker the only signer everywhere and the swap paying the taker's own account.
 */
export function checkSwapIxs(b: JupBuild, taker: string): void {
  const no = (why: string) => { throw new Error(`tome refused Jupiter's route: ${why}`); };
  if (b.tipInstruction) no("it carries a tip transfer, which tome does not send");
  const wsol = ataOf(taker, SOL_MINT, TOKEN_PROGRAM);
  const all = [...b.computeBudgetInstructions, ...b.setupInstructions, b.swapInstruction, ...(b.cleanupInstruction ? [b.cleanupInstruction] : []), ...b.otherInstructions];
  for (const ix of all) {
    for (const a of ix.accounts) if (a.isSigner && a.pubkey !== taker) no(`it asks ${a.pubkey} to sign`);
    const d = raw(ix);
    switch (ix.programId) {
      case COMPUTE_BUDGET_PROGRAM:
        if (!b.computeBudgetInstructions.includes(ix) || d[0] !== 3) no("an unexpected compute budget instruction");
        break;
      case ATA_PROGRAM: {
        // create (0 or empty) / create idempotent (1): [payer, ata, wallet, mint, system, token program]
        if (!(d.length === 0 || d[0] === 0 || d[0] === 1)) no("an associated token account instruction other than create");
        if (ix.accounts[0]?.pubkey !== taker || ix.accounts[2]?.pubkey !== taker) no("a token account created for someone else");
        break;
      }
      case SYSTEM_PROGRAM: {
        // transfer (2): [from, to]; only into the taker's own wrapped SOL account
        if (d.readUInt32LE(0) !== 2 || ix.accounts[0]?.pubkey !== taker || ix.accounts[1]?.pubkey !== wsol) no("SOL sent somewhere other than the taker's wrapped SOL account");
        break;
      }
      case TOKEN_PROGRAM:
      case TOKEN_2022_PROGRAM: {
        // sync native (17) [account]; close account (9) [account, destination, owner]
        if (d[0] === 17) { if (ix.accounts[0]?.pubkey !== wsol) no("sync native on an account that is not the taker's"); break; }
        if (d[0] === 9) { if (ix.accounts[1]?.pubkey !== taker || ix.accounts[2]?.pubkey !== taker) no("a token account closed to someone else"); break; }
        no("a token instruction other than sync and close");
        break;
      }
      case JUPITER_PROGRAM:
        if (ix !== b.swapInstruction) no("a second Jupiter instruction");
        break;
      default:
        no(`it calls ${ix.programId}, which tome does not relay`);
    }
  }
  // the swap pays the taker: its destination is the taker's own account for the output mint
  const outs = atasOf(taker, b.outputMint);
  const sw = b.swapInstruction;
  const writable = sw.accounts.filter((a) => a.isWritable).map((a) => a.pubkey);
  if (!writable.some((k) => outs.has(k))) no("the swap does not pay into the taker's own token account");
  if (raw(sw).subarray(0, 8).toString("hex") === ROUTE_V2) {
    if (sw.accounts[0]?.pubkey !== taker) no("the swap's authority is not the taker");
    if (!outs.has(sw.accounts[2]?.pubkey ?? "")) no("the swap's destination is not the taker's own token account");
    if (sw.accounts[3]?.pubkey !== b.inputMint || sw.accounts[4]?.pubkey !== b.outputMint) no("the swap's mints are not the ones asked for");
  }
}

// ---------------------------------------------------------------------------------------------- compile

const toIx = (ix: JupIx) => new TransactionInstruction({
  programId: new PublicKey(ix.programId),
  keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
  data: raw(ix),
});

export function lookupTables(b: JupBuild): AddressLookupTableAccount[] {
  return Object.entries(b.addressesByLookupTableAddress ?? {}).map(([key, addresses]) => new AddressLookupTableAccount({
    key: new PublicKey(key),
    state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: addresses.map((a) => new PublicKey(a)) },
  }));
}

export const blockhashOf = (b: JupBuild) => new PublicKey(Uint8Array.from(b.blockhashWithMetadata.blockhash)).toBase58();

/** The compute unit price Jupiter suggests (micro-lamports), or null when it sent none. */
export function suggestedCuPrice(b: JupBuild): bigint | null {
  const ix = b.computeBudgetInstructions.find((i) => raw(i)[0] === 3);
  return ix ? raw(ix).readBigUInt64LE(1) : null;
}

export interface Compiled {
  /** the exact message bytes the device signs (v0: starts with the version byte 0x80) */
  message: Uint8Array;
  /** the unsigned transaction: one empty signature slot and the message */
  txBase64: string;
  blockhash: string; lastValidBlockHeight: number; cuLimit: number; cuPrice: bigint;
}

/**
 * Compile the v0 message tome keeps and the device signs: compute unit limit (tome's), compute unit price (Jupiter's,
 * clamped), then Jupiter's setup, swap, cleanup and other instructions, with the taker as fee payer. Runs checkSwapIxs
 * first. The tip instruction is never included.
 */
export function compileSwap(b: JupBuild, feePayer: string, o: { cuLimit: number; maxCuPrice: bigint | number }): Compiled {
  checkSwapIxs(b, feePayer);
  const cuLimit = Math.max(1, Math.min(MAX_CU_LIMIT, Math.floor(o.cuLimit)));
  const max = BigInt(o.maxCuPrice);
  const want = suggestedCuPrice(b) ?? 0n;
  const cuPrice = want > max ? max : want;
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
    ...(cuPrice > 0n ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice })] : []),
    ...b.setupInstructions.map(toIx), toIx(b.swapInstruction), ...(b.cleanupInstruction ? [toIx(b.cleanupInstruction)] : []), ...b.otherInstructions.map(toIx),
  ];
  const blockhash = blockhashOf(b);
  const msg = new TransactionMessage({ payerKey: new PublicKey(feePayer), recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(lookupTables(b));
  const tx = new VersionedTransaction(msg);
  let bytes: Uint8Array;
  try { bytes = tx.serialize(); } catch { throw new Error("Jupiter's route does not fit in one Solana transaction"); }
  if (bytes.length > 1232) throw new Error("Jupiter's route does not fit in one Solana transaction");
  return { message: msg.serialize(), txBase64: Buffer.from(bytes).toString("base64"), blockhash, lastValidBlockHeight: b.blockhashWithMetadata.lastValidBlockHeight, cuLimit, cuPrice };
}

/**
 * The device's signed copy, checked without any key: its message must equal the prepared message byte for byte,
 * it must carry exactly one signature, and that signature must verify for `signer` (the fee payer) over those bytes.
 * Returns the transaction to relay, rebuilt from the PREPARED message and that signature (never the client's bytes).
 */
export function checkSignedV0(signedBase64: string, preparedBase64: string, signer: string): Uint8Array {
  let signed: VersionedTransaction, prepared: VersionedTransaction;
  try { signed = VersionedTransaction.deserialize(Buffer.from(signedBase64, "base64")); } catch { throw new Error("that is not a Solana transaction"); }
  try { prepared = VersionedTransaction.deserialize(Buffer.from(preparedBase64, "base64")); } catch { throw new Error("the prepared transaction could not be read"); }
  const want = prepared.message.serialize(), got = signed.message.serialize();
  if (!Buffer.from(got).equals(Buffer.from(want))) throw new Error("the signed transaction is not the one tome prepared");
  const payer = prepared.message.staticAccountKeys[0]?.toBase58();
  if (payer !== signer || prepared.message.header.numRequiredSignatures !== 1 || signed.signatures.length !== 1) {
    throw new Error("the transaction must be signed by the registered key and nobody else");
  }
  const sig = signed.signatures[0]!;
  if (sig.every((x) => x === 0) || !ed25519.verify(sig, want, new PublicKey(signer).toBytes())) {
    throw new Error("the transaction's signature does not verify for the registered key");
  }
  const out = new VersionedTransaction(VersionedMessage.deserialize(want), [sig]);
  return out.serialize();
}

// ------------------------------------------------------------------------------------------ tokens, prices

export interface JupToken {
  id: string; name: string; symbol: string; decimals: number; icon?: string; tokenProgram?: string;
  mintAuthority?: string | null; freezeAuthority?: string | null; holderCount?: number; usdPrice?: number; liquidity?: number; mcap?: number;
  stats1h?: { numBuys?: number; numSells?: number };
  firstPool?: { id: string; createdAt: string } | null;
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number; isSus?: boolean } | null;
  organicScore?: number; organicScoreLabel?: string; isVerified?: boolean | null; tags?: string[];
}

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = (s: string) => MINT.test(s);

/**
 * Tokens v2 search. A list of mints (comma separated, at most 100) returns those tokens whatever they are; any other
 * text returns only tokens Jupiter has verified, so a look-alike symbol never comes back as the real one.
 */
export async function searchTokens(query: string): Promise<JupToken[]> {
  const q = query.trim();
  if (!q) return [];
  const parts = q.split(",").map((s) => s.trim()).filter(Boolean);
  const byMint = parts.every(isMint);
  if (byMint && parts.length > 100) throw new Error("ask for at most 100 mints at once");
  const list = await jupGet<JupToken[]>("/tokens/v2/search", { query: byMint ? parts.join(",") : q.slice(0, 64) });
  if (!Array.isArray(list)) throw new Error("Jupiter's token search did not answer with a list");
  return byMint ? list : list.filter((t) => t.isVerified === true);
}

/** One token by mint, or null when Jupiter does not know it. */
export async function tokenByMint(mint: string): Promise<JupToken | null> {
  if (!isMint(mint)) throw new Error(`${mint} is not a Solana token address`);
  return (await searchTokens(mint)).find((t) => t.id === mint) ?? null;
}

export interface JupPrice { usdPrice: number; decimals: number; liquidity?: number; blockId?: number }
const priceCache = new Map<string, { at: number; p: JupPrice }>();

/** Price v3 for up to 50 mints. A mint Jupiter has no reliable price for is left out of the answer. `maxAgeMs` reuses a recent read. */
export async function prices(ids: string[], maxAgeMs = 0): Promise<Record<string, JupPrice>> {
  const want = [...new Set(ids)];
  const out: Record<string, JupPrice> = {};
  const now = Date.now();
  const need = want.filter((id) => { const c = priceCache.get(id); if (c && now - c.at <= maxAgeMs) { out[id] = c.p; return false; } return true; });
  if (need.length) {
    const j = await jupGet<Record<string, any>>("/price/v3", { ids: need.join(",") });
    for (const id of need) {
      const r = j?.[id];
      if (r && Number.isFinite(Number(r.usdPrice)) && Number(r.usdPrice) > 0) {
        const p: JupPrice = { usdPrice: Number(r.usdPrice), decimals: Number(r.decimals), liquidity: r.liquidity, blockId: r.blockId };
        out[id] = p; priceCache.set(id, { at: now, p });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------- rug checks

export interface SafetyThresholds {
  minLiquidityUsd: number; minOrganicScore: number; maxTopHoldersPct: number; maxBuysPerSell1h: number; minAgeHours: number;
  refuseSus: boolean; stockTags: string[];
}
export interface SafetyCheck { id: string; label: string; value: string | number | boolean | null; limit: string | number | boolean | null; pass: boolean; note?: string }
export interface Safety {
  mint: string; symbol: string | null; name: string | null; verified: boolean;
  /** a verified tokenized stock: the authority and top-holder checks do not apply */
  stock: boolean; ok: boolean; checks: SafetyCheck[];
  /** the plain sentence the request is refused with, or null when every check passed */
  refusal: string | null;
}

/** Every check a token must pass before tome buys it, from Jupiter's token data. Pure: the caller fetches. */
export function rugChecks(t: JupToken | null, mint: string, th: SafetyThresholds, now = Date.now()): Safety {
  if (!t) {
    return {
      mint, symbol: null, name: null, verified: false, stock: false, ok: false,
      checks: [{ id: "known", label: "Jupiter knows this token", value: false, limit: true, pass: false }],
      refusal: `tome will not buy ${mint.slice(0, 4)}...${mint.slice(-4)}: Jupiter has no data on this token, so it cannot be checked.`,
    };
  }
  const a = t.audit ?? {};
  const verified = t.isVerified === true;
  const stock = verified && (t.tags ?? []).some((x) => th.stockTags.includes(x));
  const stockNote = "tokenized stock: the issuer keeps this, so it is not checked";
  const checks: SafetyCheck[] = [];
  const add = (c: SafetyCheck) => checks.push(c);
  add(stock
    ? { id: "mint_authority", label: "Nobody can mint more", value: a.mintAuthorityDisabled === true, limit: true, pass: true, note: stockNote }
    : { id: "mint_authority", label: "Nobody can mint more", value: a.mintAuthorityDisabled === true, limit: true, pass: a.mintAuthorityDisabled === true });
  add(stock
    ? { id: "freeze_authority", label: "Nobody can freeze holders", value: a.freezeAuthorityDisabled === true, limit: true, pass: true, note: stockNote }
    : { id: "freeze_authority", label: "Nobody can freeze holders", value: a.freezeAuthorityDisabled === true, limit: true, pass: a.freezeAuthorityDisabled === true });
  const liq = Number.isFinite(Number(t.liquidity)) ? Number(t.liquidity) : null;
  add({ id: "liquidity", label: "Liquidity (USD)", value: liq === null ? null : Math.round(liq), limit: th.minLiquidityUsd, pass: liq !== null && liq >= th.minLiquidityUsd });
  const org = Number.isFinite(Number(t.organicScore)) ? Number(t.organicScore) : null;
  add({ id: "organic_score", label: "Organic trading score (0 to 100)", value: org === null ? null : +org.toFixed(1), limit: th.minOrganicScore, pass: org !== null && org >= th.minOrganicScore });
  const top = Number.isFinite(Number(a.topHoldersPercentage)) ? Number(a.topHoldersPercentage) : null;
  add(stock
    ? { id: "top_holders", label: "Held by the top holders (%)", value: top === null ? null : +top.toFixed(1), limit: th.maxTopHoldersPct, pass: true, note: stockNote }
    : { id: "top_holders", label: "Held by the top holders (%)", value: top === null ? null : +top.toFixed(1), limit: th.maxTopHoldersPct, pass: top !== null && top <= th.maxTopHoldersPct });
  const buys = Number(t.stats1h?.numBuys ?? 0), sells = Number(t.stats1h?.numSells ?? 0);
  if (buys === 0 && sells === 0) add({ id: "buys_per_sell", label: "Buys per sell, last hour", value: null, limit: th.maxBuysPerSell1h, pass: true, note: "no trades in the last hour" });
  else if (sells === 0) add({ id: "buys_per_sell", label: "Buys per sell, last hour", value: `${buys} buys, no sells`, limit: th.maxBuysPerSell1h, pass: false, note: "nobody sold in the last hour" });
  else add({ id: "buys_per_sell", label: "Buys per sell, last hour", value: +(buys / sells).toFixed(2), limit: th.maxBuysPerSell1h, pass: buys / sells <= th.maxBuysPerSell1h });
  const born = t.firstPool?.createdAt ? Date.parse(t.firstPool.createdAt) : NaN;
  const hours = Number.isFinite(born) ? (now - born) / 3_600_000 : null;
  add({ id: "age", label: "Hours since its first pool", value: hours === null ? null : Math.floor(hours), limit: th.minAgeHours, pass: hours !== null && hours >= th.minAgeHours });
  add({ id: "not_suspicious", label: "Not flagged by Jupiter", value: a.isSus !== true, limit: true, pass: !(th.refuseSus && a.isSus === true) });
  const failed = checks.filter((c) => !c.pass);
  const name = `${t.symbol || "this token"} (${mint.slice(0, 4)}...${mint.slice(-4)})`;
  const refusal = failed.length === 0 ? null : `tome will not buy ${name}: ${failed.map((c) => failWords(c)).join("; ")}.`;
  return { mint, symbol: t.symbol ?? null, name: t.name ?? null, verified, stock, ok: failed.length === 0, checks, refusal };
}

function failWords(c: SafetyCheck): string {
  switch (c.id) {
    case "mint_authority": return "someone can still mint more of it";
    case "freeze_authority": return "someone can still freeze holders' tokens";
    case "liquidity": return c.value === null ? "its liquidity is not known" : `its liquidity is $${c.value}, under the $${c.limit} minimum`;
    case "organic_score": return c.value === null ? "its organic trading score is not known" : `its organic trading score is ${c.value}, under ${c.limit}`;
    case "top_holders": return c.value === null ? "how much its top holders own is not known" : `its top holders own ${c.value}%, over ${c.limit}%`;
    case "buys_per_sell": return typeof c.value === "number" ? `it had ${c.value} buys per sell in the last hour, over ${c.limit}` : "it had buys and no sells in the last hour";
    case "age": return c.value === null ? "its age is not known" : `its first pool is ${c.value} hours old, under ${c.limit}`;
    case "not_suspicious": return "Jupiter flags it as suspicious";
    default: return c.label;
  }
}
