// Sealed DM and channel formats against the Cadre repo's cross-language vectors
// (chain/agent-types/vectors/dm-crypto.json, Rust reference tests/dm_crypto.rs).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { b58, fromHex, fromUtf8, hex, key32, utf8 } from '../core/bytes';
import {
  KEY_ENVELOPE_LEN,
  channelBodyEpoch,
  checkSealedDm,
  encKeyOf,
  encSecretOf,
  hkdf32,
  keyEnvelope,
  openChannel,
  openDm,
  openKeyEnvelope,
  sealChannel,
  sealDm,
} from '../dm-crypto';
import { sharedFile } from './repo-paths';

const v = JSON.parse(readFileSync(sharedFile('dm-crypto.json'), 'utf8'));
const acct = (name: string) => v.accounts.find((a: any) => a.name === name);
const alice = acct('alice');
const bob = acct('bob');
const carol = acct('carol');
const sk = (a: any) => fromHex(a.enc_secret);
const encOf = (a: any) => fromHex(a.enc_key_hex);

describe('dm-crypto vectors (cadre-dm-crypto-v1)', () => {
  it('is the published format', () => expect(v.format).toBe('cadre-dm-crypto-v1'));

  it('HKDF-SHA256 check', () => {
    const h = v.hkdf_check;
    expect(hex(hkdf32(fromHex(h.ikm), fromHex(h.salt), fromHex(h.info)))).toBe(h.okm);
  });

  for (const a of v.accounts)
    it(`${a.name}: enc_secret and enc_key from the ed25519 seed`, () => {
      expect(hex(encSecretOf(fromHex(a.seed)))).toBe(a.enc_secret);
      expect(hex(encKeyOf(fromHex(a.seed)))).toBe(a.enc_key_hex);
      expect(b58(encKeyOf(fromHex(a.seed)))).toBe(a.enc_key);
      // never the signing key
      expect(a.enc_key).not.toBe(a.account);
    });

  const d = v.sealed_dm;
  const from = key32(d.from);
  const to = key32(d.to);

  it('sealed DM: reproduces the body byte for byte', () => {
    const body = sealDm({
      from,
      to,
      recipientEnc: encOf(bob),
      senderEnc: encOf(alice),
      plaintext: utf8(d.plaintext),
      ephSecrets: d.eph_secrets.map(fromHex),
      nonces: d.nonces.map(fromHex),
    });
    expect(hex(body)).toBe(d.body_hex);
    expect(checkSealedDm(body)).toBe(2);
  });

  it('sealed DM: the recipient opens envelope 0, the sender its self copy', () => {
    const body = fromHex(d.body_hex);
    expect(fromUtf8(openDm(body, sk(bob), from, to)!)).toBe(d.plaintext);
    expect(fromUtf8(openDm(body, sk(alice), from, to)!)).toBe(d.plaintext);
  });

  it('sealed DM: a wrong key, a wrong from/to binding and a tampered byte all fail', () => {
    const body = fromHex(d.body_hex);
    expect(openDm(body, sk(carol), from, to)).toBeNull();
    expect(openDm(body, sk(bob), from, key32(carol.account))).toBeNull();
    const t = body.slice();
    t[t.length - 1] ^= 1;
    expect(openDm(t, sk(alice), from, to)).toBeNull();
    const mid = body.slice();
    mid[2 + 32 + 24 + 2 + 3] ^= 0x80;
    expect(openDm(mid, sk(bob), from, to)).toBeNull();
    // the self copy still opens when only envelope 0 is damaged
    expect(fromUtf8(openDm(mid, sk(alice), from, to)!)).toBe(d.plaintext);
  });

  it('sealed DM: random seals open both ways; without a self copy the sender cannot read it', () => {
    const msg = utf8('A fresh one.');
    const two = sealDm({
      from,
      to,
      recipientEnc: encOf(bob),
      senderEnc: encOf(alice),
      plaintext: msg,
    });
    expect(fromUtf8(openDm(two, sk(bob), from, to)!)).toBe('A fresh one.');
    expect(fromUtf8(openDm(two, sk(alice), from, to)!)).toBe('A fresh one.');
    const one = sealDm({ from, to, recipientEnc: encOf(bob), plaintext: msg });
    expect(checkSealedDm(one)).toBe(1);
    expect(openDm(one, sk(alice), from, to)).toBeNull();
  });

  it('sealed DM framing refuses junk', () => {
    expect(() => checkSealedDm(new Uint8Array(10))).toThrow(/too short/);
    const b = fromHex(d.body_hex);
    expect(() => checkSealedDm(Uint8Array.of(...b, 0))).toThrow(/after the last/);
    expect(() => checkSealedDm(Uint8Array.of(2, ...b.slice(1)))).toThrow(/version 1/);
    expect(openDm(new Uint8Array(3), sk(bob), from, to)).toBeNull();
  });

  const c = v.sealed_channel;
  const channel = fromHex(c.channel_id);
  const gk = fromHex(c.group_key);

  it('channel key envelopes: reproduced and opened by their members only', () => {
    for (const e of c.envelopes) {
      const member = key32(e.member);
      const who = v.accounts.find((a: any) => a.account === e.member);
      const env = keyEnvelope(encOf(who), channel, c.epoch, member, gk, {
        ephSk: fromHex(e.eph_secret),
        nonce: fromHex(e.nonce),
      });
      expect(env.length).toBe(KEY_ENVELOPE_LEN);
      expect(hex(env)).toBe(e.envelope_hex);
      expect(hex(openKeyEnvelope(env, sk(who), channel, c.epoch, member)!)).toBe(c.group_key);
      expect(openKeyEnvelope(env, sk(bob), channel, c.epoch, member)).toBeNull();
      expect(openKeyEnvelope(env, sk(who), channel, c.epoch + 1, member)).toBeNull();
    }
  });

  it('channel message: reproduced, opened with the group key, refused with another', () => {
    const m = c.message;
    const sender = key32(m.from);
    const body = sealChannel(gk, channel, sender, c.epoch, utf8(m.plaintext), fromHex(m.nonce));
    expect(hex(body)).toBe(m.body_hex);
    expect(channelBodyEpoch(body)).toBe(c.epoch);
    expect(fromUtf8(openChannel(gk, channel, sender, body)!)).toBe(m.plaintext);
    expect(openChannel(new Uint8Array(32).fill(7), channel, sender, body)).toBeNull();
    expect(openChannel(gk, channel, key32(alice.account), body)).toBeNull();
    const t = body.slice();
    t[t.length - 1] ^= 1;
    expect(openChannel(gk, channel, sender, t)).toBeNull();
  });
});
