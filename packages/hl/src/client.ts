// Hyperliquid REST clients: `/info` (public, unauthenticated) and `/exchange` (signed).
//
// MONEY SAFETY, AND READ THIS BEFORE TRUSTING THE GUARD BELOW.
//
// This comment used to say every signed action here was testnet-only and that nothing in the
// repo set `HL_ALLOW_MAINNET`. BOTH WERE TRUE ONCE AND NEITHER IS NOW. `.env.mainnet` sets
// `HL_ALLOW_MAINNET=1` and `HL_NETWORK=mainnet`, and mainnet signed actions have been run
// deliberately: a real order was placed and filled on 2026-09-23.
//
// The consequence is the part that matters. ANYONE WHO SOURCES `.env.mainnet` FOR READ-ONLY WORK
// HAS THIS GUARD ALREADY OPEN. It is a guard against reaching mainnet by accident from a clean
// shell, and it is not a guard against a mainnet action in a session that has loaded that file.
// If you want something that cannot fire, gate it on its own variable rather than on this one:
// `services/agentdriver/src/trade/bounds.ts` does exactly that, and it is separate for this
// reason.
//
// The read-only `InfoClient` has no guard because reading public state on mainnet moves nothing;
// the attestor does exactly that today.
import * as fs from "fs";
import { Action, MAINNET_API_URL, TESTNET_API_URL, signL1Action, signUserSignedAction } from "./signing";
import { Signature, TypedField, privateKeyToAddress } from "./eip712";

export type Network = "mainnet" | "testnet";

/**
 * The API address for a network. TOME_HL_API_URL points the TESTNET at a local fake exchange (packages/hl/test/fake-hl.ts)
 * for checks that run a whole server; it must be a loopback address and never applies to mainnet.
 */
export function baseUrlFor(network: Network): string {
  if (network === "mainnet") return MAINNET_API_URL;
  const fake = process.env?.TOME_HL_API_URL;
  if (fake) {
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(fake)) throw new Error("TOME_HL_API_URL must be http://127.0.0.1:<port> (a local fake exchange)");
    return fake;
  }
  return TESTNET_API_URL;
}

/** History pulls run in the background, so they wait out a full rate-limit minute (about 95 s in all). */
const HISTORY_RETRIES = 8;

export class InfoClient {
  constructor(readonly baseUrl: string) {}

  static forNetwork(network: Network): InfoClient {
    return new InfoClient(baseUrlFor(network));
  }

  async post(body: Record<string, unknown>, retries = 4): Promise<any> {
    let res: Response;
    let text: string;
    for (let attempt = 0; ; attempt++) {
      res = await fetch(`${this.baseUrl}/info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      text = await res.text();
      // rate limited: back off (1 s, 2 s, 4 s, 8 s, then 20 s steps) and try again
      if (res.status !== 429 || attempt >= retries) break;
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 20_000)));
    }
    if (!res.ok) {
      throw new Error(`POST ${this.baseUrl}/info ${body.type}: HTTP ${res.status} ${text.slice(0, 400)}`);
    }
    return JSON.parse(text);
  }

  clearinghouseState(user: string, dex = "") {
    return this.post({ type: "clearinghouseState", user, dex });
  }
  meta(dex = "") {
    return this.post({ type: "meta", dex });
  }
  metaAndAssetCtxs() {
    return this.post({ type: "metaAndAssetCtxs" });
  }
  allMids(dex = "") {
    return this.post({ type: "allMids", dex });
  }
  openOrders(user: string) {
    return this.post({ type: "openOrders", user });
  }
  userFills(user: string) {
    return this.post({ type: "userFills", user });
  }
  subAccounts(user: string) {
    return this.post({ type: "subAccounts", user });
  }
  /** `extraAgents` lists the API wallets an account has approved, with their expiry. This is
   *  how an approveAgent is confirmed from the venue's own state rather than from our own log. */
  extraAgents(user: string) {
    return this.post({ type: "extraAgents", user });
  }
  spotClearinghouseState(user: string) {
    return this.post({ type: "spotClearinghouseState", user });
  }
  /** Fills in [startTime, endTime], oldest first, at most 2000 per call (HL keeps the latest 10000). */
  userFillsByTime(user: string, startTime: number, endTime?: number, aggregateByTime = false) {
    return this.post({ type: "userFillsByTime", user, startTime, ...(endTime !== undefined ? { endTime } : {}), aggregateByTime }, HISTORY_RETRIES) as Promise<HlFill[]>;
  }
  /** Every fill from `startTime` on, paging past the 2000-per-call limit. Fills sharing the last
   *  timestamp of a page are fetched again and deduped by tid, so none are lost at page edges. */
  async allFillsSince(user: string, startTime: number, endTime = Date.now(), maxPages = 20): Promise<HlFill[]> {
    const seen = new Map<number, HlFill>();
    let from = startTime;
    for (let page = 0; page < maxPages; page++) {
      const batch = await this.userFillsByTime(user, from, endTime);
      let added = 0;
      for (const f of batch) if (!seen.has(f.tid)) { seen.set(f.tid, f); added++; }
      if (batch.length < 2000 || added === 0) break;
      const last = batch[batch.length - 1]!.time;
      // more than a page of fills on one millisecond would stall; step past it
      from = last > from ? last : last + 1;
    }
    return [...seen.values()].sort((a, b) => a.time - b.time || a.tid - b.tid);
  }
  /** The latest 2000 orders with their final status, including trigger (TP/SL) orders and edits. */
  historicalOrders(user: string) {
    return this.post({ type: "historicalOrders", user }, HISTORY_RETRIES) as Promise<HlHistoricalOrder[]>;
  }
  /** Open orders with trigger details (isTrigger, triggerPx, reduceOnly, isPositionTpsl). */
  frontendOpenOrders(user: string, dex = "") {
    return this.post({ type: "frontendOpenOrders", user, dex }) as Promise<HlOrder[]>;
  }
  userFunding(user: string, startTime: number, endTime?: number) {
    return this.post({ type: "userFunding", user, startTime, ...(endTime !== undefined ? { endTime } : {}) }, HISTORY_RETRIES) as Promise<HlFunding[]>;
  }
  portfolio(user: string) {
    return this.post({ type: "portfolio", user }) as Promise<[string, { accountValueHistory: [number, string][]; pnlHistory: [number, string][]; vlm: string }][]>;
  }
}

/** A fill as /info reports it (strings are decimal numbers). */
export interface HlFill {
  coin: string; px: string; sz: string; side: "B" | "A"; time: number; startPosition: string; dir: string;
  closedPnl: string; hash: string; oid: number; crossed: boolean; fee: string; tid: number; feeToken?: string;
}
export interface HlOrder {
  coin: string; side: "B" | "A"; limitPx: string; sz: string; oid: number; timestamp: number; triggerCondition: string;
  isTrigger: boolean; triggerPx: string; isPositionTpsl: boolean; reduceOnly: boolean; orderType: string; origSz: string;
  tif?: string | null; cloid?: string | null; children?: unknown[];
}
export interface HlHistoricalOrder { order: HlOrder; status: string; statusTimestamp: number }
export interface HlFunding { time: number; hash: string; delta: { type: string; coin: string; usdc: string; szi: string; fundingRate: string } }

export interface ExchangeResult {
  status?: string;
  response?: any;
  [k: string]: unknown;
}

export class ExchangeClient {
  readonly address: string;
  readonly isMainnet: boolean;

  constructor(
    private readonly privateKeyHex: string,
    readonly baseUrl: string,
    /** Sub-account or vault to act for, per the docs: "Subaccounts and vaults do not have
     *  private keys ... signing should be done by the master account and the vaultAddress
     *  field should be set to the address of the subaccount or vault." */
    readonly vaultAddress: string | null = null
  ) {
    this.isMainnet = baseUrl === MAINNET_API_URL;
    if (this.isMainnet && process.env.HL_ALLOW_MAINNET !== "1") {
      throw new Error(
        "refusing to build a signing client against Hyperliquid MAINNET without " +
          "HL_ALLOW_MAINNET=1. A mainnet signed action moves real value. Note that " +
          ".env.mainnet sets this variable, so sourcing it opens this guard."
      );
    }
    this.address = privateKeyToAddress(privateKeyHex);
  }

  static forNetwork(privateKeyHex: string, network: Network, vaultAddress: string | null = null) {
    return new ExchangeClient(privateKeyHex, baseUrlFor(network), vaultAddress);
  }

  private async post(payload: Record<string, unknown>): Promise<ExchangeResult> {
    const res = await fetch(`${this.baseUrl}/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`POST ${this.baseUrl}/exchange: HTTP ${res.status} non-JSON: ${text.slice(0, 400)}`);
    }
    // Hyperliquid answers 200 with an in-body error for most rejections, and only some with a
    // non-200. Return the body either way and let the caller judge: swallowing a rejection into
    // a thrown error loses the exact message, which is the whole point of the permission probe.
    return parsed;
  }

  /** L1 action: msgpack-hashed, phantom-agent signed, vaultAddress-scoped. */
  async postL1(action: Action, nonce = Date.now()): Promise<ExchangeResult> {
    const signature: Signature = signL1Action(
      this.privateKeyHex,
      action,
      this.vaultAddress,
      nonce,
      null,
      this.isMainnet
    );
    return this.post({
      action,
      nonce,
      signature,
      vaultAddress: this.vaultAddress,
      expiresAfter: null,
    });
  }

  /**
   * Relay an L1 action (order, cancel, updateLeverage) that was signed somewhere else, on the user's
   * device. No private key is involved here: the caller passes the action exactly as it was signed, its
   * nonce and the signature. Check the signer with `recoverL1Signer` before calling this.
   */
  static async relayL1(
    baseUrl: string,
    action: Action,
    nonce: number,
    signature: Signature,
    vaultAddress: string | null = null
  ): Promise<ExchangeResult> {
    if (baseUrl === MAINNET_API_URL && process.env.HL_ALLOW_MAINNET !== "1") {
      throw new Error("refusing to relay a signed action to Hyperliquid MAINNET without HL_ALLOW_MAINNET=1");
    }
    const res = await fetch(`${baseUrl}/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, nonce, signature, vaultAddress, expiresAfter: null }),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`POST ${baseUrl}/exchange: HTTP ${res.status} non-JSON: ${text.slice(0, 400)}`);
    }
  }

  /** Relay a user-signed action that the user's own wallet already signed (Privy or the tome
   *  extension). `action` must be the enriched action from `userSignedTypedData`. */
  static async relayUserSigned(
    baseUrl: string,
    action: Action,
    nonce: number,
    signature: Signature,
    vaultAddress: string | null = null
  ): Promise<ExchangeResult> {
    const res = await fetch(`${baseUrl}/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, nonce, signature, vaultAddress, expiresAfter: null }),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`POST ${baseUrl}/exchange: HTTP ${res.status} non-JSON: ${text.slice(0, 400)}`);
    }
  }

  /** User-signed action: plain EIP-712 over the action, environment in `hyperliquidChain`. */
  async postUserSigned(
    action: Action,
    payloadTypes: TypedField[],
    primaryType: string,
    nonce = Date.now(),
    /** `usdClassTransfer` and `sendAsset` must NOT carry vaultAddress; see `_post_action` in
     *  the vendor's exchange.py, which excludes exactly those two. */
    includeVaultAddress = true
  ): Promise<ExchangeResult> {
    const { signature, action: enriched } = signUserSignedAction(
      this.privateKeyHex,
      action,
      payloadTypes,
      primaryType,
      this.isMainnet
    );
    return this.post({
      action: enriched,
      nonce,
      signature,
      vaultAddress: includeVaultAddress ? this.vaultAddress : null,
      expiresAfter: null,
    });
  }
}

/** Read a private key from one of the `.devnet-keys/*.txt` files, which are `cast wallet new`
 *  output ("Address: 0x...\nPrivate key: 0x..."), or from a file holding just the hex key. */
export function readEvmKeyFile(path: string): { privateKey: string; address: string } {
  const raw = fs.readFileSync(path, "utf8");
  const keyMatch = raw.match(/Private key:\s*(0x[0-9a-fA-F]{64})/);
  const bare = raw.trim().match(/^(0x)?([0-9a-fA-F]{64})$/);
  const privateKey = keyMatch ? keyMatch[1] : bare ? `0x${bare[2]}` : null;
  if (!privateKey) throw new Error(`no private key found in ${path}`);
  const derived = privateKeyToAddress(privateKey);
  const stated = raw.match(/Address:\s*(0x[0-9a-fA-F]{40})/);
  if (stated && stated[1]!.toLowerCase() !== derived.toLowerCase()) {
    throw new Error(
      `${path}: the recorded address ${stated[1]} is not the one its private key derives to ` +
        `(${derived}). Refusing to use a key file that contradicts itself.`
    );
  }
  return { privateKey, address: derived };
}

/** Resolve the network from the environment, defaulting to testnet and refusing to be talked
 *  into mainnet by a typo. */
export function networkFromEnv(env: NodeJS.ProcessEnv = process.env): Network {
  const raw = (env.HL_NETWORK ?? "testnet").toLowerCase();
  if (raw === "testnet") return "testnet";
  if (raw === "mainnet") {
    if (env.HL_ALLOW_MAINNET !== "1") {
      throw new Error(
        "HL_NETWORK=mainnet requires HL_ALLOW_MAINNET=1. .env.mainnet sets both, so this " +
          "refusal means you are in a shell that has not loaded it."
      );
    }
    return "mainnet";
  }
  throw new Error(`HL_NETWORK must be "testnet" or "mainnet", got "${raw}"`);
}
