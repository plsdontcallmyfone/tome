// Sealed DM and channel formats (Cadre repo docs/SPEC.md 4.10; reference and vectors:
// chain/agent-types/tests/dm_crypto.rs and vectors/dm-crypto.json, checked in
// __tests__/dm-crypto.spec.ts). X25519 + HKDF-SHA256 + XChaCha20-Poly1305. The chain checks
// framing only; these functions run in the background service worker, which holds the keys.
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { x25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';

import { concat, utf8 } from './core/bytes';

const DM_LABEL = utf8('cadre-dm-v1');
const CHAN_LABEL = utf8('cadre-chan-v1');
const ENC_INFO = utf8('x25519 enc_key');

const SEALED_DM_V1 = 1;
const SEALED_CHANNEL_V2 = 2;
const EPH_LEN = 32;
const NONCE_LEN = 24;
const TAG_LEN = 16;
export const KEY_ENVELOPE_LEN = EPH_LEN + NONCE_LEN + 32 + TAG_LEN;
/** Header of a sealed channel body: version, epoch, nonce. */
const CHANNEL_HEADER_LEN = 1 + 4 + NONCE_LEN;

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const le32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const le16 = (n: number) => {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
};
const check32 = (b: Uint8Array, what: string) => {
  if (b.length !== 32) throw new Error(`${what} must be 32 bytes`);
};

// ts-unused-exports:disable-next-line
export const hkdf32 = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array) =>
  hkdf(sha256, ikm, salt, info, 32);

/** enc_secret = HKDF-SHA256(ikm = the ed25519 seed, salt "cadre-dm-v1", info "x25519 enc_key"). */
export function encSecretOf(edSeed: Uint8Array): Uint8Array {
  check32(edSeed, 'seed');
  return hkdf32(edSeed, DM_LABEL, ENC_INFO);
}
export const xPub = (sk: Uint8Array) => x25519.getPublicKey(sk);
/** enc_key = X25519(enc_secret, 9): the key published in SetProfile. */
// ts-unused-exports:disable-next-line
export const encKeyOf = (edSeed: Uint8Array) => xPub(encSecretOf(edSeed));

function dh(sk: Uint8Array, pk: Uint8Array) {
  const s = x25519.getSharedSecret(sk, pk);
  // an all-zero shared secret means a low-order public key: refuse it
  if (s.every(x => x === 0)) throw new Error('bad X25519 public key');
  return s;
}

const aeadSeal = (k: Uint8Array, nonce: Uint8Array, pt: Uint8Array, aad: Uint8Array) =>
  xchacha20poly1305(k, nonce, aad).encrypt(pt);
function aeadOpen(k: Uint8Array, nonce: Uint8Array, ct: Uint8Array, aad: Uint8Array) {
  try {
    return xchacha20poly1305(k, nonce, aad).decrypt(ct);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- DMs (body version 1)

const dmInfo = (from: Uint8Array, to: Uint8Array) => concat(DM_LABEL, from, to);

/** One DM envelope to `recipientEnc`: eph_pub | nonce | ct_len u16 LE | ct. */
function dmEnvelope(
  ephSk: Uint8Array,
  nonce: Uint8Array,
  recipientEnc: Uint8Array,
  from: Uint8Array,
  to: Uint8Array,
  plaintext: Uint8Array
): Uint8Array {
  check32(recipientEnc, 'enc_key');
  if (nonce.length !== NONCE_LEN) throw new Error('nonce must be 24 bytes');
  const ephPub = xPub(ephSk);
  const info = dmInfo(from, to);
  const k = hkdf32(dh(ephSk, recipientEnc), concat(ephPub, recipientEnc), info);
  const ct = aeadSeal(k, nonce, plaintext, info);
  if (ct.length > 0xffff) throw new Error('message too long');
  return concat(ephPub, nonce, le16(ct.length), ct);
}

interface SealDmInput {
  from: Uint8Array;
  to: Uint8Array;
  /** the recipient's enc_key (envelope 0) */
  recipientEnc: Uint8Array;
  /** the sender's own enc_key for the self copy (envelope 1); omitted = no self copy */
  senderEnc?: Uint8Array;
  plaintext: Uint8Array;
  /** fixed ephemeral secrets and nonces (test vectors only) */
  ephSecrets?: Uint8Array[];
  nonces?: Uint8Array[];
}

/** 0x01 | count | envelope to the recipient | envelope to the sender (self copy). */
export function sealDm(i: SealDmInput): Uint8Array {
  const keys = i.senderEnc ? [i.recipientEnc, i.senderEnc] : [i.recipientEnc];
  const envs = keys.map((k, n) =>
    dmEnvelope(
      i.ephSecrets?.[n] ?? x25519.utils.randomPrivateKey(),
      i.nonces?.[n] ?? rand(NONCE_LEN),
      k,
      i.from,
      i.to,
      i.plaintext
    )
  );
  return concat(Uint8Array.of(SEALED_DM_V1, envs.length), ...envs);
}

/** Envelope count of a well-framed sealed DM body, or the reason it is not one. */
// ts-unused-exports:disable-next-line
export function checkSealedDm(b: Uint8Array): number {
  if (b.length < 2 + EPH_LEN + NONCE_LEN + 2 + TAG_LEN) throw new Error('sealed body too short');
  if (b[0] !== SEALED_DM_V1) throw new Error('sealed DM body must start with version 1');
  const count = b[1];
  if (count < 1 || count > 2) throw new Error('sealed DM body carries 1 or 2 envelopes');
  let pos = 2;
  for (let n = 0; n < count; n++) {
    if (b.length < pos + EPH_LEN + NONCE_LEN + 2) throw new Error('sealed envelope truncated');
    pos += EPH_LEN + NONCE_LEN;
    const len = b[pos] | (b[pos + 1] << 8);
    pos += 2;
    if (len < TAG_LEN) throw new Error('sealed ciphertext shorter than its tag');
    if (b.length < pos + len) throw new Error('sealed ciphertext truncated');
    pos += len;
  }
  if (pos !== b.length) throw new Error('bytes after the last sealed envelope');
  return count;
}

/** Opens a sealed DM body with the reader's X25519 secret (tries each envelope); null if none opens. */
export function openDm(
  body: Uint8Array,
  readerSk: Uint8Array,
  from: Uint8Array,
  to: Uint8Array
): Uint8Array | null {
  let n: number;
  try {
    n = checkSealedDm(body);
  } catch {
    return null;
  }
  const readerPub = xPub(readerSk);
  const info = dmInfo(from, to);
  let pos = 2;
  for (let e = 0; e < n; e++) {
    const eph = body.subarray(pos, pos + 32);
    const nonce = body.subarray(pos + 32, pos + 56);
    const len = body[pos + 56] | (body[pos + 57] << 8);
    const ct = body.subarray(pos + 58, pos + 58 + len);
    pos += 58 + len;
    let k: Uint8Array;
    try {
      k = hkdf32(dh(readerSk, eph), concat(eph, readerPub), info);
    } catch {
      continue;
    }
    const pt = aeadOpen(k, nonce, ct, info);
    if (pt) return pt;
  }
  return null;
}

// ---------------------------------------------------------------- channels (key epochs, body version 2)

const chanKeyInfo = (channel: Uint8Array, epoch: number, member: Uint8Array) =>
  concat(CHAN_LABEL, channel, le32(epoch), member);
const chanMsgAad = (channel: Uint8Array, from: Uint8Array, epoch: number) =>
  concat(CHAN_LABEL, channel, from, le32(epoch));

/** The epoch's group key sealed to member M's enc_key: eph_pub | nonce | ct (104 bytes). */
export function keyEnvelope(
  memberEnc: Uint8Array,
  channel: Uint8Array,
  epoch: number,
  member: Uint8Array,
  groupKey: Uint8Array,
  fixedEph?: { ephSk: Uint8Array; nonce: Uint8Array }
): Uint8Array {
  check32(memberEnc, 'enc_key');
  check32(groupKey, 'group key');
  const ephSk = fixedEph?.ephSk ?? x25519.utils.randomPrivateKey();
  const nonce = fixedEph?.nonce ?? rand(NONCE_LEN);
  const ephPub = xPub(ephSk);
  const info = chanKeyInfo(channel, epoch, member);
  const k = hkdf32(dh(ephSk, memberEnc), concat(ephPub, memberEnc), info);
  return concat(ephPub, nonce, aeadSeal(k, nonce, groupKey, info));
}

export function openKeyEnvelope(
  env: Uint8Array,
  memberSk: Uint8Array,
  channel: Uint8Array,
  epoch: number,
  member: Uint8Array
): Uint8Array | null {
  if (env.length !== KEY_ENVELOPE_LEN) return null;
  const eph = env.subarray(0, 32);
  const nonce = env.subarray(32, 56);
  const info = chanKeyInfo(channel, epoch, member);
  try {
    const k = hkdf32(dh(memberSk, eph), concat(eph, xPub(memberSk)), info);
    const gk = aeadOpen(k, nonce, env.subarray(56), info);
    return gk && gk.length === 32 ? gk : null;
  } catch {
    return null;
  }
}

/** 0x02 | epoch u32 LE | nonce | XChaCha20-Poly1305(group_key, nonce, text, aad). */
export function sealChannel(
  groupKey: Uint8Array,
  channel: Uint8Array,
  from: Uint8Array,
  epoch: number,
  plaintext: Uint8Array,
  nonce: Uint8Array = rand(NONCE_LEN)
): Uint8Array {
  check32(groupKey, 'group key');
  return concat(
    Uint8Array.of(SEALED_CHANNEL_V2),
    le32(epoch),
    nonce,
    aeadSeal(groupKey, nonce, plaintext, chanMsgAad(channel, from, epoch))
  );
}

/** The epoch a sealed channel body names (framing check), or throws. */
export function channelBodyEpoch(b: Uint8Array): number {
  if (b.length < CHANNEL_HEADER_LEN + TAG_LEN) throw new Error('sealed channel body too short');
  if (b[0] !== SEALED_CHANNEL_V2) throw new Error('sealed channel body must start with version 2');
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(1, true);
}

export function openChannel(
  groupKey: Uint8Array,
  channel: Uint8Array,
  from: Uint8Array,
  body: Uint8Array
): Uint8Array | null {
  let epoch: number;
  try {
    epoch = channelBodyEpoch(body);
  } catch {
    return null;
  }
  return aeadOpen(
    groupKey,
    body.subarray(5, CHANNEL_HEADER_LEN),
    body.subarray(CHANNEL_HEADER_LEN),
    chanMsgAad(channel, from, epoch)
  );
}

export const newGroupKey = () => rand(32);
