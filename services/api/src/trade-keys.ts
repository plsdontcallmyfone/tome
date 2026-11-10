// Imported trading keys (docs/KEYS.md N4). tome is not a wallet: on the web dashboard the user imports a
// key so tome can place and close trades with it, after the user approves each trade.
//
// What holds here, and must keep holding:
// - The secret arrives once, in the import request. It is checked, the address is derived from it on the
//   server, it is sealed (AES-256-GCM, services/executor/src/keys.ts) and stored. No route returns it or
//   the sealed bytes, nothing here logs it, and no error message repeats any part of the request.
// - Only the fixed trade code paths in services/executor read a key. There is no transfer or withdraw
//   path, and the model never sees a key.
// - Testnets only. A mainnet network is refused in code (assertTestnet), whatever the config says.
// - A new key starts switched off. Off means the executor refuses it.
// - These routes need the web sign-in itself: an access key or connected browser gets 403.
import http from "node:http";
import { Keypair } from "@solana/web3.js";
import { z } from "zod";
import { q, one, config, db } from "@tome/db";
import { InfoClient, privateKeyToAddress } from "@tome/hl";
import { seal } from "@tome/executor";

export type KeyKind = "hl_api" | "evm_pk" | "sol_pk";
export const KIND_NAME: Record<KeyKind, string> = { hl_api: "Hyperliquid API key", evm_pk: "EVM private key", sol_pk: "Solana private key" };

/** Every network a key can be imported for today. All are testnets; config keys.allowed_networks can only narrow this. */
const TESTNETS: Record<string, { kinds: KeyKind[]; name: string; account: { venue: "hyperliquid" | "solana"; network: "testnet" | "devnet" } | null }> = {
  "hyperliquid:testnet": { kinds: ["hl_api", "evm_pk"], name: "Hyperliquid testnet", account: { venue: "hyperliquid", network: "testnet" } },
  "solana:devnet": { kinds: ["sol_pk"], name: "Solana devnet", account: { venue: "solana", network: "devnet" } },
  // stored and switched only: on-chain EVM swaps are docs/KEYS.md N6
  "evm:sepolia": { kinds: ["evm_pk"], name: "Sepolia", account: null },
  "evm:base-sepolia": { kinds: ["evm_pk"], name: "Base Sepolia", account: null },
};

export class KeyRouteError extends Error {
  constructor(public code: number, message: string) { super(message); }
}

/** Testnets only, in code: a mainnet (or any network this file does not know) is refused even if config lists it. */
export function assertTestnet(network: string): void {
  if (/main/i.test(network) || /^(evm:(ethereum|base|arbitrum|optimism|polygon|bsc)|solana:mainnet-beta|hyperliquid:mainnet)$/i.test(network)) {
    throw new KeyRouteError(400, "Mainnet keys are not accepted. tome trades on testnets only for now.");
  }
  if (!TESTNETS[network]) throw new KeyRouteError(400, "That network is not one tome accepts keys for.");
}

async function allowedNetworks(): Promise<string[]> {
  const v = await config<unknown>("keys.allowed_networks");
  return (Array.isArray(v) ? v.map(String) : []).filter((n) => TESTNETS[n] && !/main/i.test(n));
}

/** The networks each kind of key may be imported for right now (what the import form offers). */
export async function networksByKind(): Promise<Record<KeyKind, { id: string; name: string; trades: boolean }[]>> {
  const allowed = await allowedNetworks();
  const out: Record<KeyKind, { id: string; name: string; trades: boolean }[]> = { hl_api: [], evm_pk: [], sol_pk: [] };
  for (const id of allowed) for (const k of TESTNETS[id]!.kinds) out[k].push({ id, name: TESTNETS[id]!.name, trades: TESTNETS[id]!.account !== null });
  return out;
}

// ---- reading a pasted secret. Nothing in here may put the secret, or any part of it, in an error.

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Decode(s: string): Uint8Array | null {
  const bytes: number[] = [];
  for (const ch of s) {
    let carry = B58.indexOf(ch);
    if (carry < 0) return null;
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i]! * 58; bytes[i] = carry & 0xff; carry >>= 8; }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of s) { if (ch !== "1") break; bytes.push(0); }
  return Uint8Array.from(bytes.reverse());
}

const BAD_EVM = "That is not an EVM private key. It should be 64 hex characters, with or without 0x in front.";
const BAD_SOL = "That is not a Solana private key. Paste the base58 secret key, or the list of 64 numbers a key file holds.";

/** An EVM private key (32 bytes hex, 0x optional): the normalised key to seal and the address it controls. */
export function readEvmKey(secret: string): { sealed: string; address: string } {
  const m = secret.trim().match(/^(?:0x)?([0-9a-fA-F]{64})$/);
  if (!m) throw new KeyRouteError(400, BAD_EVM);
  const key = `0x${m[1]!.toLowerCase()}`;
  let address: string;
  try { address = privateKeyToAddress(key).toLowerCase(); } catch { throw new KeyRouteError(400, BAD_EVM); }
  return { sealed: key, address };
}

/** A Solana secret key (base58 of 64 bytes, or a JSON array of 64 bytes). Sealed as base64, the form the executor reads. */
export function readSolKey(secret: string): { sealed: string; address: string } {
  const s = secret.trim();
  let bytes: Uint8Array | null = null;
  if (s.startsWith("[")) {
    try {
      const arr: unknown = JSON.parse(s);
      if (Array.isArray(arr) && arr.length === 64 && arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) bytes = Uint8Array.from(arr as number[]);
    } catch { /* falls through to the plain refusal */ }
  } else if (/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s)) {
    bytes = base58Decode(s);
  }
  if (!bytes || bytes.length !== 64) throw new KeyRouteError(400, BAD_SOL);
  let kp: Keypair;
  // fromSecretKey checks that the public half matches the secret half
  try { kp = Keypair.fromSecretKey(bytes); } catch { throw new KeyRouteError(400, BAD_SOL); }
  return { sealed: Buffer.from(kp.secretKey).toString("base64"), address: kp.publicKey.toBase58() };
}

// ---- Hyperliquid's own view of an imported key (read-only info calls)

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
const hlChecks = (): HlChecks => {
  const info = InfoClient.forNetwork("testnet");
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

// ---- import, list, toggle, remove

const ImportInput = z.object({
  kind: z.enum(["hl_api", "evm_pk", "sol_pk"]),
  label: z.string().trim().min(1).max(60),
  network: z.string().min(1).max(40),
  secret: z.string().min(1).max(600),
  mainAddress: z.string().trim().optional(),
});
const FIELD_ERR: Record<string, string> = {
  kind: "Choose what kind of key this is.",
  label: "Give the key a label of up to 60 characters.",
  network: "Choose a network.",
  secret: "Paste the key.",
  mainAddress: "Enter the Hyperliquid account address this API key trades for.",
};

const PUBLIC_COLS = "k.id, k.kind, k.label, k.network, k.address, k.main_address, k.enabled, k.created_at, k.last_used_at";
export interface PublicKeyRow {
  id: string; kind: KeyKind; label: string; network: string; address: string; main_address: string | null;
  enabled: boolean; created_at: Date; last_used_at: Date | null;
  /** false when tome has no trade path for this key's network yet (it is stored and can be switched, nothing more) */
  trades: boolean;
  /** live positions still open on this key's account: tome cannot close them while the key is off or gone */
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

export async function importTradeKey(userId: string, raw: unknown, checks: HlChecks = hlChecks()): Promise<{ key: PublicKeyRow; verification?: Verification }> {
  const parsed = ImportInput.safeParse(raw);
  // a fixed message per field: a zod issue can carry the value it rejected, and that must never go back out
  if (!parsed.success) throw new KeyRouteError(400, FIELD_ERR[String(parsed.error.issues[0]?.path[0])] ?? "The request could not be read.");
  const input = parsed.data;

  assertTestnet(input.network);
  const net = TESTNETS[input.network]!;
  if (!(await allowedNetworks()).includes(input.network)) throw new KeyRouteError(400, `${net.name} is switched off for key imports right now.`);
  if (!net.kinds.includes(input.kind)) throw new KeyRouteError(400, `A ${KIND_NAME[input.kind]} cannot be used on ${net.name}.`);
  if (net.account?.venue === "hyperliquid" && (await config<string>("hl.network")) !== net.account.network) {
    throw new KeyRouteError(400, "tome's Hyperliquid trading is not set to testnet, so this key cannot be imported.");
  }

  const read = input.kind === "sol_pk" ? readSolKey(input.secret) : readEvmKey(input.secret);
  let main: string | null = null;
  if (input.kind === "hl_api") {
    if (!input.mainAddress || !/^0x[0-9a-fA-F]{40}$/.test(input.mainAddress)) throw new KeyRouteError(400, FIELD_ERR.mainAddress!);
    main = input.mainAddress.toLowerCase();
  }

  const max = Number(await config("keys.max_per_user"));
  const have = (await one<{ n: number }>("select count(*)::int as n from trade_keys where user_id = $1 and removed_at is null", [userId]))!.n;
  if (have >= max) throw new KeyRouteError(400, `You already have ${max} trading keys. Remove one to import another.`);
  const DUP = "This key is already imported for that network.";
  if (await one("select 1 from trade_keys where user_id = $1 and kind = $2 and network = $3 and address = $4 and removed_at is null", [userId, input.kind, input.network, read.address])) {
    throw new KeyRouteError(409, DUP);
  }

  // the account row this key trades through (none for a network without a trade path yet)
  const acct = net.account ? { ...net.account, address: main ?? read.address } : null;
  if (acct) {
    const taken = await one(
      `select 1 from accounts a join trade_keys k on k.id = a.trade_key_id and k.removed_at is null
        where a.user_id = $1 and a.venue = $2 and a.network = $3 and a.address = $4`,
      [userId, acct.venue, acct.network, acct.address],
    );
    if (taken) throw new KeyRouteError(409, "Another key is already imported for this account. Remove that one first.");
  }

  // Hyperliquid's view, read before anything is written: is the API wallet approved, is the builder fee approved
  let verification: Verification | undefined;
  let validUntil: string | null = null, builderFee: string | null = null;
  if (acct?.venue === "hyperliquid") {
    if (input.kind === "hl_api") {
      verification = await verifyApiWallet(checks, main!, read.address);
      if (verification.status === "verified") validUntil = verification.validUntil;
    }
    builderFee = await builderApproval(checks, acct.address);
  }

  const sealed = seal(read.sealed);
  const c = await db().connect();
  try {
    await c.query("begin");
    const k = (await c.query(
      `insert into trade_keys (user_id, kind, label, network, address, main_address, key_enc) values ($1,$2,$3,$4,$5,$6,$7)
       returning id, kind, label, network, address, main_address, enabled, created_at, last_used_at`,
      [userId, input.kind, input.label, input.network, read.address, main, sealed],
    )).rows[0];
    if (acct) {
      // One row per (venue, network, address). A row that already exists is taken over by this key; an existing
      // Solana vault on the same wallet keeps its own vault trading key (the imported key is read from trade_keys).
      await c.query(
        `insert into accounts (user_id, venue, network, address, agent_address, agent_key_enc, agent_name, agent_valid_until, builder_fee_approved, trade_key_id)
         values ($1,$2,$3,$4,$5,$6,null,$7,$8,$9)
         on conflict (user_id, venue, network, address) do update set
           agent_address = case when accounts.mandate is null then excluded.agent_address else accounts.agent_address end,
           agent_key_enc = case when accounts.mandate is null then excluded.agent_key_enc else accounts.agent_key_enc end,
           agent_name = case when accounts.mandate is null then null else accounts.agent_name end,
           agent_valid_until = case when accounts.mandate is null then excluded.agent_valid_until else accounts.agent_valid_until end,
           builder_fee_approved = coalesce(excluded.builder_fee_approved, accounts.builder_fee_approved),
           trade_key_id = excluded.trade_key_id`,
        [userId, acct.venue, acct.network, acct.address, read.address, sealed, validUntil, builderFee, k.id],
      );
    }
    await c.query("commit");
    return { key: decorate(k), ...(verification ? { verification } : {}) };
  } catch (e) {
    await c.query("rollback");
    // two imports of the same key at once: the unique index decides
    if ((e as { code?: string }).code === "23505") throw new KeyRouteError(409, DUP);
    throw new KeyRouteError(500, "The key could not be stored. Nothing was saved.");
  } finally {
    c.release();
  }
}

export async function toggleTradeKey(userId: string, id: string, enabled: boolean): Promise<PublicKeyRow> {
  const k = await one(`update trade_keys k set enabled = $3 where k.id = $1 and k.user_id = $2 and k.removed_at is null and k.key_enc is not null returning ${PUBLIC_COLS}`, [id, userId, enabled]);
  if (!k) throw new KeyRouteError(404, "No such key.");
  return (await listTradeKeys(userId)).find((r) => r.id === id)!;
}

/** Remove a key: the ciphertext is deleted from both places it lives, and the account row is detached. */
export async function removeTradeKey(userId: string, id: string): Promise<void> {
  const c = await db().connect();
  try {
    await c.query("begin");
    const k = await c.query("update trade_keys set removed_at = now(), key_enc = null, enabled = false where id = $1 and user_id = $2 and removed_at is null returning id", [id, userId]);
    if (!k.rowCount) { await c.query("rollback"); throw new KeyRouteError(404, "No such key."); }
    // a Solana vault row keeps its own vault trading key: that one was never the imported key
    await c.query(
      `update accounts set trade_key_id = null,
              agent_key_enc = case when mandate is null then null else agent_key_enc end,
              agent_address = case when mandate is null then null else agent_address end,
              agent_valid_until = case when mandate is null then null else agent_valid_until end
        where trade_key_id = $1`,
      [id],
    );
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
  const guard = (h: H): H => async (req, res, c, m) => {
    // importing or switching a key needs the web sign-in itself; a leaked access token must not reach keys
    if (c.tokenId) return json(res, 403, { error: "Sign in on the tome website to manage trading keys; an access key or connected browser cannot." });
    try { await h(req, res, c, m); } catch (e) {
      if (e instanceof KeyRouteError) return json(res, e.code, { error: e.message });
      console.error(`[trade-keys] ${req.method} failed (${(e as { code?: string })?.code ?? (e as Error)?.name ?? "error"})`);
      json(res, 500, { error: "Something went wrong on tome's side. Nothing was changed." });
    }
  };
  const read = async (req: http.IncomingMessage) => {
    try { return await body(req); } catch { throw new KeyRouteError(400, "The request could not be read."); }
  };
  return [
    ["GET", /^\/api\/keys\/trading$/, guard(async (_q, res, c) => {
      json(res, 200, { keys: await listTradeKeys(c.userId), max: Number(await config("keys.max_per_user")), networks: await networksByKind() });
    })],
    ["POST", /^\/api\/keys\/trading$/, guard(async (req, res, c) => {
      json(res, 200, await importTradeKey(c.userId, await read(req), checks));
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
