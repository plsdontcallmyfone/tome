// The signer registry (docs/VAULT.md V2). tome's server never receives or stores a private key: keys live
// in a password-locked vault on the user's device. What is registered here is public data only (address,
// kind, network, label, where the key lives) so the server knows which key must sign a prepared order.
//
// What holds here, and must keep holding:
// - No route takes a secret. A body that carries a field named like one (secret, privateKey, key, ...) or
//   any value that looks like one (64 hex characters, an 87 or 88 character base58 string, a list of 64
//   bytes) is refused with a fixed sentence before anything else reads it. Nothing here logs a body, and
//   no error message repeats any part of a request.
// - Registration needs proof of control: the key signs a one-time challenge tome issued, and the
//   signature must recover (EVM) or verify (Solana) to the address being registered.
// - Testnets only. A mainnet network is refused in code (assertTestnet), whatever the config says.
// - A new signer starts switched off. Off means tome will not prepare anything for it to sign.
// - Nothing here is secret, so a connected browser or an access key may list, register, switch and remove
//   signers too (the extension holds the vault). A per-user rate limit applies (limits.keys_per_min).
import crypto from "node:crypto";
import http from "node:http";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { q, one, config, db } from "@tome/db";
import { InfoClient } from "@tome/hl";
import { NO_KEYS, hasKeyMaterial } from "@tome/executor";
import { markAddressProven, recoverPersonalSign } from "@tome/coach-service";
import { allow } from "./ops.ts";

export type KeyKind = "hl_api" | "evm_pk" | "sol_pk";
export type KeyLocation = "extension" | "web";
export const KIND_NAME: Record<KeyKind, string> = { hl_api: "Hyperliquid API key", evm_pk: "EVM private key", sol_pk: "Solana private key" };

/**
 * Every network a signer can be registered for. All are testnets except Solana mainnet, which the owner allowed
 * on 2026-11-29 for small capped swaps through Jupiter, and only while config sol.mainnet_enabled is true (the
 * per-trade and daily caps are sol.mainnet_max_trade_usd and sol.mainnet_max_daily_usd, enforced by the executor).
 * Config keys.allowed_networks can only narrow this list.
 */
const NETWORKS: Record<string, { kinds: KeyKind[]; name: string; account: { venue: "hyperliquid" | "solana" | "evm"; network: string } | null; mainnet?: string }> = {
  "hyperliquid:testnet": { kinds: ["hl_api", "evm_pk"], name: "Hyperliquid testnet", account: { venue: "hyperliquid", network: "testnet" } },
  // mainnets: `mainnet` names the config switch that must be on (owner 2026-11-29: capped real-money test)
  "hyperliquid:mainnet": { kinds: ["hl_api", "evm_pk"], name: "Hyperliquid mainnet (small capped trades)", account: { venue: "hyperliquid", network: "mainnet" }, mainnet: "hl.mainnet_enabled" },
  "solana:devnet": { kinds: ["sol_pk"], name: "Solana devnet", account: { venue: "solana", network: "devnet" } },
  "solana:mainnet": { kinds: ["sol_pk"], name: "Solana mainnet (small capped swaps)", account: { venue: "solana", network: "mainnet" }, mainnet: "sol.mainnet_enabled" },
  "evm:arbitrum": { kinds: ["evm_pk"], name: "Arbitrum (small capped swaps)", account: { venue: "evm", network: "arbitrum" }, mainnet: "evm.mainnet_enabled" },
  "evm:sepolia": { kinds: ["evm_pk"], name: "Sepolia", account: { venue: "evm", network: "sepolia" } },
  "evm:base-sepolia": { kinds: ["evm_pk"], name: "Base Sepolia", account: { venue: "evm", network: "base-sepolia" } },
};
const TESTNETS = NETWORKS;

/** Solana mainnet is open only while the owner's switch is on. */
export async function solMainnetEnabled(): Promise<boolean> {
  return switchOn("sol.mainnet_enabled");
}
const switchOn = async (key: string) => (await config<boolean>(key).catch(() => false)) === true;

export class KeyRouteError extends Error {
  constructor(public code: number, message: string) { super(message); }
}

/**
 * Testnets only, in code: a mainnet (or any network this file does not know) is refused even if config lists it.
 * The one exception is "solana:mainnet", which passes here and is then refused unless sol.mainnet_enabled is on
 * (assertNetworkOpen).
 */
export function assertTestnet(network: string): void {
  if (NETWORKS[network]?.mainnet) return; // a listed mainnet passes here and is held to its switch in assertNetworkOpen
  if (/main/i.test(network) || /^(evm:(ethereum|base|arbitrum|optimism|polygon|bsc)|solana:mainnet-beta|hyperliquid:mainnet)$/i.test(network)) {
    throw new KeyRouteError(400, "Mainnet keys are not accepted. tome trades on testnets only for now.");
  }
  if (!TESTNETS[network]) throw new KeyRouteError(400, "That network is not one tome accepts keys for.");
}

/** A mainnet network passes only while its switch is on. */
export async function assertNetworkOpen(network: string): Promise<void> {
  assertTestnet(network);
  const sw = NETWORKS[network]?.mainnet;
  if (sw && !(await switchOn(sw))) throw new KeyRouteError(400, `${NETWORKS[network]!.name.replace(/ \(.*\)$/, "")} is switched off. tome trades on testnets there for now.`);
}

async function allowedNetworks(): Promise<string[]> {
  const v = await config<unknown>("keys.allowed_networks");
  const out: string[] = [];
  for (const n of Array.isArray(v) ? v.map(String) : []) {
    const net = NETWORKS[n];
    if (!net) continue;
    if (net.mainnet ? await switchOn(net.mainnet) : !/main/i.test(n)) out.push(n);
  }
  return out;
}

/** The networks each kind of key may be registered for right now (what the vault's import form offers). */
export async function networksByKind(): Promise<Record<KeyKind, { id: string; name: string; trades: boolean }[]>> {
  const allowed = await allowedNetworks();
  const out: Record<KeyKind, { id: string; name: string; trades: boolean }[]> = { hl_api: [], evm_pk: [], sol_pk: [] };
  for (const id of allowed) for (const k of TESTNETS[id]!.kinds) out[k].push({ id, name: TESTNETS[id]!.name, trades: TESTNETS[id]!.account !== null });
  return out;
}

// ---- the challenge a key signs to show a device holds it

/**
 * A one-time text for the key to sign. EVM and Hyperliquid API keys sign it as personal_sign (EIP-191)
 * does; a Solana key signs its UTF-8 bytes with ed25519. Signing it moves nothing and approves nothing.
 */
export async function issueChallenge(userId: string): Promise<{ challenge: string; expiresAt: string }> {
  const ttl = Number(await config("keys.challenge_ttl_secs"));
  const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  const challenge = [
    "tome: register this key as a signer",
    "",
    "Signing this moves no funds and places no order. It shows that this device holds the key.",
    "",
    `Challenge: ${crypto.randomBytes(16).toString("hex")}`,
    `Expires: ${expiresAt}`,
  ].join("\n");
  await q("insert into key_challenges (challenge, user_id, expires_at) values ($1,$2,$3)", [challenge, userId, expiresAt]);
  await q("delete from key_challenges where created_at < now() - interval '1 day'");
  return { challenge, expiresAt };
}

/** The DER header that turns 32 raw bytes into an ed25519 public key node:crypto can verify with. */
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");
const BAD_PROOF = "The proof did not check out. Ask for a new challenge and sign it with the key you are registering.";

/** True when `proof` is this address's signature over the challenge text. Never throws. */
export function proofHolds(kind: KeyKind, address: string, challenge: string, proof: string): boolean {
  try {
    if (kind === "sol_pk") {
      const sig = Buffer.from(proof, "base64");
      if (sig.length !== 64) return false;
      const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI, new PublicKey(address).toBytes()]), format: "der", type: "spki" });
      return crypto.verify(null, Buffer.from(challenge, "utf8"), key, sig);
    }
    return recoverPersonalSign(challenge, proof).toLowerCase() === address.toLowerCase();
  } catch {
    return false;
  }
}

// ---- Hyperliquid's own view of a registered key (read-only info calls)

export type Verification =
  | { status: "verified"; validUntil: string | null }   // Hyperliquid lists the API wallet for that account
  | { status: "not_listed" }                            // the check ran; the API wallet is not in the account's list
  | { status: "not_verified" };                         // the check could not be made
export interface HlChecks {
  /** the account's approved API wallets, as /info extraAgents returns them */
  extraAgents(user: string): Promise<{ address: string; name?: string; validUntil?: number }[]>;
  /** the builder fee (tenths of a basis point) the account has approved for a builder */
  maxBuilderFee(user: string, builder: string): Promise<number>;
}
const timeout = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);
const hlChecks = (network: "testnet" | "mainnet" = "testnet"): HlChecks => {
  const info = InfoClient.forNetwork(network);
  return {
    extraAgents: (user) => timeout(info.post({ type: "extraAgents", user }, 1), 8000),
    maxBuilderFee: async (user, builder) => Number(await timeout(info.post({ type: "maxBuilderFee", user, builder }, 1), 8000)),
  };
};

async function verifyApiWallet(checks: HlChecks, main: string, apiWallet: string): Promise<Verification> {
  try {
    const agents = await checks.extraAgents(main);
    if (!Array.isArray(agents)) return { status: "not_verified" };
    const hit = agents.find((a) => String(a?.address).toLowerCase() === apiWallet);
    if (!hit) return { status: "not_listed" };
    return { status: "verified", validUntil: hit.validUntil ? new Date(Number(hit.validUntil)).toISOString() : null };
  } catch {
    return { status: "not_verified" };
  }
}

/** The fee rate string to record when Hyperliquid reports the account already approved tome's builder fee, else null. */
async function builderApproval(checks: HlChecks, account: string): Promise<string | null> {
  try {
    const builder = await config<string | null>("fees.builder_address").catch(() => null);
    if (!builder) return null;
    const fee = Number(await config<number>("fees.hl_perp_builder_tenths_bp"));
    const max = await checks.maxBuilderFee(account, builder);
    return Number.isFinite(max) && max >= fee ? `${fee / 1000}%` : null;
  } catch {
    return null;
  }
}

// ---- register, list, toggle, remove

const RegisterInput = z.object({
  kind: z.enum(["hl_api", "evm_pk", "sol_pk"]),
  label: z.string().trim().min(1).max(60),
  network: z.string().min(1).max(40),
  address: z.string().trim().min(32).max(44),
  mainAddress: z.string().trim().optional(),
  location: z.enum(["extension", "web"]),
  proof: z.string().trim().min(80).max(200),
  /** the challenge text that was signed; without it the caller's open challenges are tried */
  challenge: z.string().max(600).optional(),
});
const FIELD_ERR: Record<string, string> = {
  kind: "Choose what kind of key this is.",
  label: "Give the key a label of up to 60 characters.",
  network: "Choose a network.",
  address: "Send the key's public address.",
  mainAddress: "Enter the Hyperliquid account address this API key trades for.",
  location: "Say where the key is kept: extension or web.",
  proof: "Sign the challenge with the key and send the signature as proof.",
  challenge: "The challenge could not be read.",
};

const PUBLIC_COLS = "k.id, k.kind, k.label, k.network, k.address, k.main_address, k.location, k.enabled, k.proven_at, k.created_at, k.last_used_at";
export interface PublicKeyRow {
  id: string; kind: KeyKind; label: string; network: string; address: string; main_address: string | null; location: KeyLocation | null;
  enabled: boolean; proven_at: Date | null; created_at: Date; last_used_at: Date | null;
  /** false when tome has no trade path for this key's network yet (it is registered and can be switched, nothing more) */
  trades: boolean;
  /** live positions still open on this key's account: only a device that holds the key can close them */
  open_positions: number;
}

const decorate = (r: any): PublicKeyRow => ({ ...r, open_positions: Number(r.open_positions ?? 0), trades: Boolean(TESTNETS[r.network]?.account) });

export async function listTradeKeys(userId: string): Promise<PublicKeyRow[]> {
  const rows = await q<any>(
    `select ${PUBLIC_COLS},
            (select count(*)::int from positions p join accounts a on a.id = p.account_id
              where a.trade_key_id = k.id and p.mode = 'live' and p.closed_at is null) as open_positions
       from trade_keys k where k.user_id = $1 and k.removed_at is null order by k.created_at desc`,
    [userId],
  );
  return rows.map(decorate);
}

function readAddress(kind: KeyKind, raw: string): string {
  if (kind === "sol_pk") {
    try { const pk = new PublicKey(raw); if (pk.toBase58() === raw) return raw; } catch { /* refused below */ }
    throw new KeyRouteError(400, "That is not a Solana address.");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new KeyRouteError(400, "That is not an EVM address. It should be 0x and 40 hex characters.");
  return raw.toLowerCase();
}

/** Register a signer: public data plus a signature by that key over a challenge tome issued. */
export async function registerTradeKey(userId: string, raw: unknown, checksIn?: HlChecks): Promise<{ key: PublicKeyRow; verification?: Verification }> {
  // before anything else reads the body: nothing that is, or is named like, a private key gets in
  if (hasKeyMaterial(raw)) throw new KeyRouteError(400, NO_KEYS);
  const parsed = RegisterInput.safeParse(raw);
  // a fixed message per field: a zod issue can carry the value it rejected, and that must never go back out
  if (!parsed.success) throw new KeyRouteError(400, FIELD_ERR[String(parsed.error.issues[0]?.path[0])] ?? "The request could not be read.");
  const input = parsed.data;

  await assertNetworkOpen(input.network);
  const net = TESTNETS[input.network]!;
  if (!(await allowedNetworks()).includes(input.network)) throw new KeyRouteError(400, `${net.name} is switched off for new keys right now.`);
  if (!net.kinds.includes(input.kind)) throw new KeyRouteError(400, `A ${KIND_NAME[input.kind]} cannot be used on ${net.name}.`);
  if (net.account?.venue === "hyperliquid" && !net.mainnet && (await config<string>("hl.network")) !== net.account.network) {
    throw new KeyRouteError(400, "tome's Hyperliquid trading is not set to testnet, so this key cannot be registered.");
  }
  // Hyperliquid's view of the key is read on the network it is registered for
  const checks = checksIn ?? hlChecks(net.account?.venue === "hyperliquid" && net.account.network === "mainnet" ? "mainnet" : "testnet");
  const address = readAddress(input.kind, input.address);
  let main: string | null = null;
  if (input.kind === "hl_api") {
    if (!input.mainAddress || !/^0x[0-9a-fA-F]{40}$/.test(input.mainAddress)) throw new KeyRouteError(400, FIELD_ERR.mainAddress!);
    main = input.mainAddress.toLowerCase();
  }

  // proof of control: the signature must be this key's, over a challenge issued to this user that is still good
  const open = await q<{ challenge: string }>(
    "select challenge from key_challenges where user_id = $1 and used_at is null and expires_at > now() and ($2::text is null or challenge = $2) order by created_at desc limit 5",
    [userId, input.challenge ?? null],
  );
  const signed = open.find((c) => proofHolds(input.kind, address, c.challenge, input.proof));
  if (!signed) throw new KeyRouteError(400, BAD_PROOF);

  const max = Number(await config("keys.max_per_user"));
  const have = (await one<{ n: number }>("select count(*)::int as n from trade_keys where user_id = $1 and removed_at is null", [userId]))!.n;
  if (have >= max) throw new KeyRouteError(400, `You already have ${max} trading keys. Remove one to add another.`);
  const DUP = "This key is already registered for that network.";
  if (await one("select 1 from trade_keys where user_id = $1 and kind = $2 and network = $3 and address = $4 and removed_at is null", [userId, input.kind, input.network, address])) {
    throw new KeyRouteError(409, DUP);
  }

  // the account row this key trades through (none for a network without a trade path yet)
  const acct = net.account ? { ...net.account, address: main ?? address } : null;
  if (acct) {
    const taken = await one(
      `select 1 from accounts a join trade_keys k on k.id = a.trade_key_id and k.removed_at is null
        where a.user_id = $1 and a.venue = $2 and a.network = $3 and a.address = $4`,
      [userId, acct.venue, acct.network, acct.address],
    );
    if (taken) throw new KeyRouteError(409, "Another key is already registered for this account. Remove that one first.");
  }

  // Hyperliquid's view, read before anything is written: is the API wallet approved, is the builder fee approved
  let verification: Verification | undefined;
  let validUntil: string | null = null, builderFee: string | null = null;
  if (acct?.venue === "hyperliquid") {
    if (input.kind === "hl_api") {
      verification = await verifyApiWallet(checks, main!, address);
      if (verification.status === "verified") validUntil = verification.validUntil;
    }
    builderFee = await builderApproval(checks, acct.address);
  }

  const c = await db().connect();
  let row: any;
  try {
    await c.query("begin");
    // the challenge is spent with the registration, once
    const burned = await c.query("update key_challenges set used_at = now() where challenge = $1 and user_id = $2 and used_at is null", [signed.challenge, userId]);
    if (!burned.rowCount) { await c.query("rollback"); throw new KeyRouteError(400, BAD_PROOF); }
    row = (await c.query(
      `insert into trade_keys (user_id, kind, label, network, address, main_address, location, proven_at) values ($1,$2,$3,$4,$5,$6,$7,now())
       returning id, kind, label, network, address, main_address, location, enabled, proven_at, created_at, last_used_at`,
      [userId, input.kind, input.label, input.network, address, main, input.location],
    )).rows[0];
    if (acct) {
      // One row per (venue, network, address); a row that already exists is taken over by this signer.
      // agent_address is the signer's public address (the API wallet for an hl_api key).
      await c.query(
        `insert into accounts (user_id, venue, network, address, agent_address, agent_name, agent_valid_until, builder_fee_approved, trade_key_id)
         values ($1,$2,$3,$4,$5,null,$6,$7,$8)
         on conflict (user_id, venue, network, address) do update set
           agent_address = excluded.agent_address, agent_name = null, agent_valid_until = excluded.agent_valid_until,
           builder_fee_approved = coalesce(excluded.builder_fee_approved, accounts.builder_fee_approved), trade_key_id = excluded.trade_key_id`,
        [userId, acct.venue, acct.network, acct.address, address, validUntil, builderFee, row.id],
      );
    }
    await c.query("commit");
  } catch (e) {
    if (e instanceof KeyRouteError) throw e;
    await c.query("rollback").catch(() => {});
    // two registrations of the same key at once: the unique index decides
    if ((e as { code?: string }).code === "23505") throw new KeyRouteError(409, DUP);
    throw new KeyRouteError(500, "The key could not be registered. Nothing was saved.");
  } finally {
    c.release();
  }
  // The coach counts a track record only on addresses the user has shown are theirs. A signed challenge
  // shows it for the key's own address; for an API wallet it shows it for the account once Hyperliquid
  // lists that wallet as approved by the account (only the account's own key can approve one).
  const proven = input.kind === "evm_pk" ? address : input.kind === "hl_api" && verification?.status === "verified" ? main : null;
  if (proven) await markAddressProven(userId, proven, "testnet", false).catch(() => 0);
  return { key: decorate(row), ...(verification ? { verification } : {}) };
}

export async function toggleTradeKey(userId: string, id: string, enabled: boolean): Promise<PublicKeyRow> {
  const k = await one(`update trade_keys k set enabled = $3 where k.id = $1 and k.user_id = $2 and k.removed_at is null returning ${PUBLIC_COLS}`, [id, userId, enabled]);
  if (!k) throw new KeyRouteError(404, "No such key.");
  return (await listTradeKeys(userId)).find((r) => r.id === id)!;
}

/** Remove a signer: the registry row is retired and the account row is detached. There is no key here to delete. */
export async function removeTradeKey(userId: string, id: string): Promise<void> {
  const c = await db().connect();
  try {
    await c.query("begin");
    const k = await c.query("update trade_keys set removed_at = now(), enabled = false where id = $1 and user_id = $2 and removed_at is null returning id", [id, userId]);
    if (!k.rowCount) { await c.query("rollback"); throw new KeyRouteError(404, "No such key."); }
    await c.query("update accounts set trade_key_id = null, agent_address = null, agent_valid_until = null where trade_key_id = $1", [id]);
    await c.query("commit");
  } catch (e) {
    if (!(e instanceof KeyRouteError)) await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// ---- routes

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage) => Promise<any>;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string; tokenId?: string }, m: RegExpMatchArray) => Promise<void>;

export function tradeKeyRoutes(json: Json, body: Body, checks?: HlChecks): [string, RegExp, H][] {
  // Every failure leaves here as a fixed sentence. Nothing thrown below this line reaches server.ts's
  // catch, which would send the error's own message: a JSON parse error quotes the text it choked on.
  const guard = (h: H, limited = true): H => async (req, res, c, m) => {
    try {
      if (limited && !allow(c.userId, "keys", Number(await config("limits.keys_per_min")))) {
        res.setHeader("retry-after", "10");
        return json(res, 429, { error: "Too many key requests. Give it a few seconds." });
      }
      await h(req, res, c, m);
    } catch (e) {
      if (e instanceof KeyRouteError) return json(res, e.code, { error: e.message });
      console.error(`[trade-keys] ${req.method} failed (${(e as { code?: string })?.code ?? (e as Error)?.name ?? "error"})`);
      json(res, 500, { error: "Something went wrong on tome's side. Nothing was changed." });
    }
  };
  const read = async (req: http.IncomingMessage) => {
    let b: unknown;
    try { b = await body(req); } catch { throw new KeyRouteError(400, "The request could not be read."); }
    // every body on these routes, not only registration
    if (hasKeyMaterial(b)) throw new KeyRouteError(400, NO_KEYS);
    return b as any;
  };
  return [
    // the list is public data; the extension reads it with its access token
    ["GET", /^\/api\/keys\/trading$/, guard(async (_q, res, c) => {
      json(res, 200, { keys: await listTradeKeys(c.userId), max: Number(await config("keys.max_per_user")), networks: await networksByKind() });
    }, false)],
    ["GET", /^\/api\/keys\/trading\/challenge$/, guard(async (_q, res, c) => {
      json(res, 200, await issueChallenge(c.userId));
    })],
    ["POST", /^\/api\/keys\/trading$/, guard(async (req, res, c) => {
      json(res, 200, await registerTradeKey(c.userId, await read(req), checks));
    })],
    ["POST", /^\/api\/keys\/trading\/([0-9a-f-]{36})\/toggle$/, guard(async (req, res, c, m) => {
      const b = await read(req);
      if (typeof b?.enabled !== "boolean") throw new KeyRouteError(400, "Say whether the key should be on or off.");
      json(res, 200, { key: await toggleTradeKey(c.userId, m[1]!, b.enabled) });
    })],
    ["POST", /^\/api\/keys\/trading\/([0-9a-f-]{36})\/remove$/, guard(async (_q, res, c, m) => {
      await removeTradeKey(c.userId, m[1]!);
      json(res, 200, { ok: true });
    })],
  ];
}
