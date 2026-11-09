// Signed wallet config (docs/REMOTE-CONFIG.md): canonical bytes, signature, every refusal,
// rollback, unknown keys ignored, and fund-moving fields refused even when signed.
import { ed25519 } from '@noble/curves/ed25519';
import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonical';
import { explorerLink, largeTransferWarnings, noticesFor, readApiBase } from '../effective';
import { CONFIG_URLS, TRUSTED_CONFIG_KEYS } from '../keys';
import {
  BUILT_IN_MAX_PENDING_PER_ORIGIN,
  BUNDLED_CONFIG,
  ConfigRefusal,
  type EffectiveConfig,
  FORBIDDEN_KEYS,
} from '../schema';
import { type UnsignedConfig, signingBytes, verifyConfig } from '../verify';

const seedA = new Uint8Array(32).fill(7);
const seedB = new Uint8Array(32).fill(9);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const KEYS = [
  { id: 'k1', publicKeyHex: hex(ed25519.getPublicKey(seedA)) },
  { id: 'k2', publicKeyHex: hex(ed25519.getPublicKey(seedB)) },
];
const NOW = 2_000_000_000;

function unsigned(over: Partial<UnsignedConfig> = {}): UnsignedConfig {
  return { schema: 1, seq: 5, not_before: NOW - 60, expires: NOW + 3600, payload: {}, ...over };
}
function sign(d: UnsignedConfig, seed = seedA, keyId = 'k1') {
  const sig = ed25519.sign(signingBytes(d), seed);
  return { ...d, signature: { key_id: keyId, ed25519: Buffer.from(sig).toString('base64') } };
}
const verify = (doc: unknown, lastSeq = 0, now = NOW) =>
  verifyConfig(doc, { keys: KEYS, now, lastSeq });
function refusal(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigRefusal);
    return (e as ConfigRefusal).code;
  }
  throw new Error('expected a refusal');
}

describe('canonical JSON', () => {
  it('sorts keys at every depth and drops whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [true, null], c: 'x"y' } })).toBe(
      '{"a":{"c":"x\\"y","d":[true,null]},"b":1}'
    );
  });
  it('signs the same bytes whatever the key order of the source', () => {
    const a = unsigned({ payload: { flags: { swapBuy: false }, notices: [] } });
    const b = {
      payload: { notices: [], flags: { swapBuy: false } },
      expires: a.expires,
      seq: 5,
      schema: 1,
      not_before: a.not_before,
    };
    expect(hex(signingBytes(a))).toBe(hex(signingBytes(b as UnsignedConfig)));
    expect(new TextDecoder().decode(signingBytes(a)).startsWith('cadre-wallet-config:v1\n')).toBe(
      true
    );
  });
  it('refuses floats so signer and wallet never format a number differently', () => {
    expect(() => canonicalJson({ x: 1.5 })).toThrow(/safe integer/);
  });
});

describe('verify', () => {
  it('accepts a document signed by either trusted key', () => {
    const d = unsigned({ payload: { flags: { swapSell: false } } });
    expect(verify(sign(d)).payload.flags).toEqual({ swapBuy: true, swapSell: false });
    expect(verify(sign(d, seedB, 'k2')).doc.seq).toBe(5);
  });
  it('refuses an unsigned document', () => {
    expect(refusal(() => verify(unsigned()))).toBe('unsigned');
  });
  it('refuses a bad signature, a tampered payload and a key the build does not trust', () => {
    const s = sign(unsigned());
    expect(
      refusal(() => verify({ ...s, signature: { ...s.signature, ed25519: 'A'.repeat(86) + '==' } }))
    ).toBe('bad-signature');
    expect(refusal(() => verify({ ...s, payload: { flags: { swapBuy: false } } }))).toBe(
      'bad-signature'
    );
    expect(refusal(() => verify({ ...s, seq: 6 }))).toBe('bad-signature');
    expect(refusal(() => verify(sign(unsigned(), seedA, 'other')))).toBe('unknown-key');
    // right id, wrong key
    expect(refusal(() => verify(sign(unsigned(), seedB, 'k1')))).toBe('bad-signature');
  });
  it('refuses expired and not yet valid documents', () => {
    expect(refusal(() => verify(sign(unsigned({ expires: NOW }))))).toBe('expired');
    expect(refusal(() => verify(sign(unsigned({ not_before: NOW + 1 }))))).toBe('not-yet-valid');
  });
  it('refuses an older or equal sequence (rollback)', () => {
    expect(refusal(() => verify(sign(unsigned({ seq: 5 })), 5))).toBe('rollback');
    expect(refusal(() => verify(sign(unsigned({ seq: 4 })), 5))).toBe('rollback');
    expect(verify(sign(unsigned({ seq: 6 })), 5).doc.seq).toBe(6);
  });
  it('refuses unknown envelope fields and malformed envelopes', () => {
    expect(refusal(() => verify({ ...sign(unsigned()), extra: 1 }))).toBe('unknown-field');
    expect(refusal(() => verify(sign(unsigned({ schema: 2 }))))).toBe('malformed');
    expect(refusal(() => verify(sign(unsigned({ seq: 0 }))))).toBe('malformed');
    expect(refusal(() => verify(sign(unsigned({ expires: NOW - 120 }))))).toBe('malformed');
    expect(refusal(() => verify('not json object'))).toBe('malformed');
  });
  it('refuses invalid values of known fields', () => {
    const bad = [
      { flags: { swapBuy: 'no' } },
      { networks: { devnet: { cadreApiRead: 'http://evil.example' } } },
      { networks: { devnet: { cadreApiRead: 'javascript:alert(1)' } } },
      { networks: { devnet: { links: { explorerCadreTx: 'https://x.example/tx' } } } },
      { notices: [{ id: 'a', level: 'danger', text: 'x' }] },
      { notices: [{ id: 'a', level: 'info', text: 'x'.repeat(281) }] },
      { notices: Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, level: 'info', text: 'x' })) },
      { limits: { largeSolOutflowWarnLamports: 1000 } },
      { limits: { maxPendingApprovalsPerOrigin: BUILT_IN_MAX_PENDING_PER_ORIGIN + 1 } },
      { limits: { maxPendingApprovalsPerOrigin: 0 } },
      { cadreSites: ['https://cadre.example/path'] },
    ];
    for (const payload of bad)
      expect(refusal(() => verify(sign(unsigned({ payload }))))).toBe('invalid-field');
  });
  it('ignores unknown keys and unknown networks, never applying them', () => {
    const v = verify(
      sign(
        unsigned({
          payload: {
            futureThing: { a: 1 },
            flags: { swapBuy: false, newFlag: true },
            networks: { mainnet: { cadreApiRead: 'https://x.example' } },
          },
        })
      )
    );
    expect(v.ignored.sort()).toEqual([
      'payload.flags.newFlag',
      'payload.futureThing',
      'payload.networks.mainnet',
    ]);
    expect(v.payload.flags).toEqual({ swapBuy: false, swapSell: true });
    expect(v.payload.networks).toEqual({});
    expect(JSON.stringify(v.payload)).not.toContain('futureThing');
  });
});

describe('fund-moving fields cannot be set remotely, even when signed', () => {
  const attempts: Record<string, unknown>[] = [
    { networks: { devnet: { programs: { bridge: '11111111111111111111111111111111' } } } },
    { networks: { devnet: { chainRpc: 'https://evil.example' } } },
    { networks: { devnet: { solanaRpc: 'https://evil.example' } } },
    { networks: { devnet: { cadreApi: 'https://evil.example' } } },
    { networks: { devnet: { siteUrl: 'https://evil.example' } } },
    { networks: { devnet: { miningPool: 'https://evil.example' } } },
    { networks: { devnet: { mint: '11111111111111111111111111111111' } } },
    { networks: { devnet: { solanaChain: 'solana:mainnet' } } },
    { chain_id: 2 },
    { fee_recipient: '11111111111111111111111111111111' },
    { feeRecipients: [] },
    { storefront: 'x' },
    { permissions: { 'https://evil.example': { solana: true } } },
    { notices: [{ id: 'a', level: 'info', text: 'x', payTo: 'x' }] },
    { limits: { autoLockMinutes: 0 } },
    { script: 'fetch("https://evil.example")' },
  ];
  it.each(attempts)('refuses %j', payload => {
    expect(refusal(() => verify(sign(unsigned({ payload }))))).toBe('forbidden-field');
  });
  it('the applied payload type has no place for them', () => {
    const v = verify(
      sign(unsigned({ payload: { networks: { devnet: { cadreApiRead: 'https://r.example' } } } }))
    );
    const keys = JSON.stringify(v.payload).toLowerCase().replace(/[_-]/g, '');
    for (const k of FORBIDDEN_KEYS) expect(keys).not.toContain(`"${k}"`);
  });
});

describe('build keys and sources', () => {
  it('bakes two valid ed25519 keys with distinct ids', () => {
    expect(TRUSTED_CONFIG_KEYS).toHaveLength(2);
    expect(new Set(TRUSTED_CONFIG_KEYS.map(k => k.id)).size).toBe(2);
    for (const k of TRUSTED_CONFIG_KEYS) {
      expect(k.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
      expect(() => ed25519.ExtendedPoint.fromHex(k.publicKeyHex)).not.toThrow();
    }
  });
  it('fetches only over https', () => {
    for (const u of CONFIG_URLS) expect(new URL(u).protocol).toBe('https:');
  });
});

describe('applied helpers', () => {
  const cfg = (p: Partial<EffectiveConfig>): EffectiveConfig => ({ ...BUNDLED_CONFIG, ...p });
  it('read API base falls back to the build value', () => {
    const net = { id: 'devnet', cadreApi: 'https://api.build.example/' };
    expect(readApiBase(BUNDLED_CONFIG, net)).toBe('https://api.build.example');
    expect(
      readApiBase(cfg({ networks: { devnet: { cadreApiRead: 'https://read.example' } } }), net)
    ).toBe('https://read.example');
  });
  it('explorer links only when configured, per id shape', () => {
    const c = cfg({
      networks: { devnet: { links: { explorerCadreTx: 'https://e.example/tx/{id}' } } },
    });
    expect(explorerLink(c, 'devnet', 'ab'.repeat(32))).toBe(
      `https://e.example/tx/${'ab'.repeat(32)}`
    );
    expect(explorerLink(c, 'devnet', '5'.repeat(88))).toBeNull();
    expect(explorerLink(BUNDLED_CONFIG, 'devnet', 'ab'.repeat(32))).toBeNull();
  });
  it('warning levels only add lines, and are off by default', () => {
    expect(
      largeTransferWarnings(BUNDLED_CONFIG, { solLamports: 10n ** 18n, cadreBase: 10n ** 18n })
    ).toEqual([]);
    const c = cfg({
      limits: { ...BUNDLED_CONFIG.limits, largeSolOutflowWarnLamports: '1000000000' },
    });
    expect(largeTransferWarnings(c, { solLamports: 999_999_999n })).toEqual([]);
    expect(largeTransferWarnings(c, { solLamports: 1_000_000_000n })[0]).toMatch(
      /Large transfer: this sends 1 SOL/
    );
  });
  it('notices filter by network and until', () => {
    const c = cfg({
      notices: [
        { id: 'a', level: 'info', text: 'a', networks: ['devnet'] },
        { id: 'b', level: 'info', text: 'b', until: NOW },
        { id: 'c', level: 'warning', text: 'c' },
      ],
    });
    expect(noticesFor(c, 'devnet', NOW).map(n => n.id)).toEqual(['a', 'c']);
    expect(noticesFor(c, 'localnet', NOW - 1).map(n => n.id)).toEqual(['b', 'c']);
  });
});
