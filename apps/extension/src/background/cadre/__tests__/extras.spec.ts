// Payout lien inputs (SetRoute) as the lien page sends them, and how approvals summarise
// SetRoute / ClearRoute; the route-clear message a release key signs.
import { describe, expect, it } from 'vitest';

import { routeClearMessage } from '@shared/cadre/chain/messages';
import { decodeEither, signTx } from '@shared/cadre/chain/tx';
import { b58, fromHex, hex } from '@shared/cadre/core/bytes';
import { pubkeyOf } from '@shared/cadre/core/crypto';
import { summarizeChainTx } from '@shared/cadre/summary';

import { _test } from '../extras';

const seed = fromHex('b5802e2c4b58c29279a877868859e11d9c2ae86ee8bdb15ab912176fa6e74c9e');
const me = pubkeyOf(seed);
const recipient = b58(new Uint8Array(32).fill(7));
const release = b58(new Uint8Array(32).fill(9));

describe('SetRoute input (lien page)', () => {
  it('parses a lien with a release key', () => {
    const body = _test.parseSetRoute({
      solanaRecipient: recipient,
      routeBps: 2500,
      untilHeight: 4000,
      cap: '100000000000',
      releaseKey: release,
    });
    expect(body.kind).toBe('SetRoute');
    expect(body.routeBps).toBe(2500);
    expect(body.untilHeight).toBe(4000n);
    expect(body.cap).toBe(100000000000n);
    expect(b58(body.releaseKey)).toBe(release);
  });
  it('an empty release key is all zero (no early release)', () => {
    const body = _test.parseSetRoute({
      solanaRecipient: recipient,
      routeBps: 1,
      untilHeight: 1,
      cap: '1',
      releaseKey: '',
    });
    expect(body.releaseKey.every(x => x === 0)).toBe(true);
  });
  it('refuses out-of-range shares, caps and recipients', () => {
    const ok = {
      solanaRecipient: recipient,
      routeBps: 100,
      untilHeight: 10,
      cap: '5',
      releaseKey: '',
    };
    expect(() => _test.parseSetRoute({ ...ok, routeBps: 0 })).toThrow(/bps/);
    expect(() => _test.parseSetRoute({ ...ok, routeBps: 10001 })).toThrow(/bps/);
    expect(() => _test.parseSetRoute({ ...ok, cap: '0' })).toThrow(/cap/);
    expect(() => _test.parseSetRoute({ ...ok, untilHeight: 0 })).toThrow(/height/);
    expect(() => _test.parseSetRoute({ ...ok, solanaRecipient: 'not-an-address' })).toThrow(
      /address/
    );
  });
  it('signs, round-trips and summarises the warning the approver shows', () => {
    const body = _test.parseSetRoute({
      solanaRecipient: recipient,
      routeBps: 5000,
      untilHeight: 9000,
      cap: '1000000000',
      releaseKey: '',
    });
    const t = { chainId: 1347616769, from: me, nonce: 3n, fee: 1000n, body };
    const { bytes } = signTx(seed, t);
    const { tx } = decodeEither(bytes);
    expect(tx.body.kind).toBe('SetRoute');
    const s = summarizeChainTx(tx, b58(me), 1347616769);
    expect(s.headline).toBe('Set a payout lien: 50.00% of income');
    expect(s.sections[0].rows.map(r => r.value)).toContain('none (cannot be cleared early)');
    expect(s.warnings.join(' ')).toMatch(/cannot shorten or cancel/);
  });
});

describe('ClearRoute', () => {
  it('route-clear message binds chain id, account and route nonce', () => {
    const m = routeClearMessage(1347616769, me, 2n);
    expect(new TextDecoder().decode(m.subarray(0, 24))).toBe('pearl-sol:route-clear:v1');
    expect(hex(m.subarray(24, 28))).toBe('01005350');
    expect(hex(m.subarray(28, 60))).toBe(hex(me));
    expect(hex(m.subarray(60))).toBe('0200000000000000');
  });
  it('approver summary names the account and lien nonce', () => {
    const t = {
      chainId: 1347616769,
      from: me,
      nonce: 4n,
      fee: 1000n,
      body: { kind: 'ClearRoute' as const, account: me, routeNonce: 2n, sig: new Uint8Array(64) },
    };
    const s = summarizeChainTx(t, b58(me), 1347616769);
    expect(s.headline).toBe('Clear a payout lien');
    expect(s.sections[0].rows.find(r => r.label === 'Lien nonce')?.value).toBe('2');
  });
});
