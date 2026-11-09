// Verifies a signed wallet config document (docs/REMOTE-CONFIG.md). Pure data in, pure data
// out: nothing in a document is ever evaluated. Refuses unsigned, bad signature, unknown key
// id, not yet valid, expired, older or equal sequence (rollback), unknown envelope fields and
// invalid or fund-moving payload fields.
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';

import { canonicalJson } from './canonical';
import type { TrustedConfigKey } from './keys';
import {
  CONFIG_SCHEMA_VERSION,
  ConfigRefusal,
  type RemotePayload,
  validatePayload,
} from './schema';

/** Domain separation: these bytes can never be a chain tx, a Solana message or a sign-in. */
export const CONFIG_SIGNING_DOMAIN = 'cadre-wallet-config:v1\n';

export interface UnsignedConfig {
  schema: number;
  seq: number;
  /** unix seconds */
  not_before: number;
  /** unix seconds */
  expires: number;
  payload: unknown;
}

export interface SignedConfig extends UnsignedConfig {
  signature: { key_id: string; ed25519: string };
}

export interface Verified {
  doc: SignedConfig;
  payload: RemotePayload;
  ignored: string[];
  /** sha256 hex of the signed bytes */
  hash: string;
}

const ENVELOPE = ['schema', 'seq', 'not_before', 'expires', 'payload', 'signature'];

const hexOf = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
function bytesOfHex(s: string) {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
function bytesOfB64(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]{86}==$/.test(s)) return null;
  const bin = atob(s);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

/** The exact bytes signed: domain line + canonical JSON of the document without its signature. */
export function signingBytes(d: UnsignedConfig): Uint8Array {
  const { schema, seq, not_before, expires, payload } = d;
  return new TextEncoder().encode(
    CONFIG_SIGNING_DOMAIN + canonicalJson({ schema, seq, not_before, expires, payload })
  );
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface VerifyOptions {
  keys: readonly TrustedConfigKey[];
  /** unix seconds */
  now: number;
  /** highest sequence accepted so far (0 = none); a document must be above it */
  lastSeq: number;
}

/** Returns the verified document or throws a ConfigRefusal saying why. */
export function verifyConfig(raw: unknown, o: VerifyOptions): Verified {
  if (!isObj(raw)) throw new ConfigRefusal('malformed', 'expected a JSON object');
  for (const k of Object.keys(raw))
    if (!ENVELOPE.includes(k)) throw new ConfigRefusal('unknown-field', `unknown field ${k}`);
  const sig = raw.signature;
  if (sig === undefined) throw new ConfigRefusal('unsigned', 'the document is not signed');
  if (raw.schema !== CONFIG_SCHEMA_VERSION)
    throw new ConfigRefusal('malformed', `schema ${String(raw.schema)} is not supported`);
  for (const k of ['seq', 'not_before', 'expires'] as const)
    if (!Number.isSafeInteger(raw[k]) || (raw[k] as number) < 0)
      throw new ConfigRefusal('malformed', `${k} must be a non-negative integer`);
  const seq = raw.seq as number;
  const notBefore = raw.not_before as number;
  const expires = raw.expires as number;
  if (seq < 1) throw new ConfigRefusal('malformed', 'seq starts at 1');
  if (expires <= notBefore) throw new ConfigRefusal('malformed', 'expires is not after not_before');
  if (!isObj(sig) || Object.keys(sig).some(k => k !== 'key_id' && k !== 'ed25519'))
    throw new ConfigRefusal('malformed', 'signature must be { key_id, ed25519 }');
  if (typeof sig.key_id !== 'string' || typeof sig.ed25519 !== 'string')
    throw new ConfigRefusal('unsigned', 'the signature is empty');
  const key = o.keys.find(k => k.id === sig.key_id);
  if (!key)
    throw new ConfigRefusal('unknown-key', `key ${sig.key_id} is not trusted by this build`);
  const sigBytes = bytesOfB64(sig.ed25519);
  if (!sigBytes)
    throw new ConfigRefusal('bad-signature', 'the signature is not 64 bytes of base64');
  const doc = raw as unknown as SignedConfig;
  let msg: Uint8Array;
  try {
    msg = signingBytes(doc);
  } catch (e) {
    throw new ConfigRefusal('malformed', (e as Error).message);
  }
  let good = false;
  try {
    good = ed25519.verify(sigBytes, msg, bytesOfHex(key.publicKeyHex));
  } catch {
    good = false;
  }
  if (!good) throw new ConfigRefusal('bad-signature', 'the signature does not match');
  if (o.now < notBefore) throw new ConfigRefusal('not-yet-valid', `not valid before ${notBefore}`);
  if (o.now >= expires) throw new ConfigRefusal('expired', `expired at ${expires}`);
  if (seq <= o.lastSeq)
    throw new ConfigRefusal('rollback', `seq ${seq} is not above the accepted seq ${o.lastSeq}`);
  const { payload, ignored } = validatePayload(doc.payload);
  return { doc, payload, ignored, hash: hexOf(sha256(msg)) };
}
