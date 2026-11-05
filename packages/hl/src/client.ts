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

export function baseUrlFor(network: Network): string {
  return network === "mainnet" ? MAINNET_API_URL : TESTNET_API_URL;
}

export class InfoClient {
  constructor(readonly baseUrl: string) {}

  static forNetwork(network: Network): InfoClient {
    return new InfoClient(baseUrlFor(network));
  }

  async post(body: Record<string, unknown>): Promise<any> {
    const res = await fetch(`${this.baseUrl}/info`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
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
}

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
