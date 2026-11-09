// DM and channel kinds 16-21 (Cadre repo SPEC 4.10): the window.cadre JSON form (docs/API.md
// "DMs and channels") encodes to the node's vectors, the decoder refuses what the Rust codec
// refuses, and every kind has approval words (who, plain or sealed, pay and its escrow).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  blocksInWords,
  channelId,
  dmActivity,
  dmBodyFromJson,
  messageId,
  socialFeeFloor,
} from '../chain/dm';
import { decodeUnsigned, signingBytes } from '../chain/tx';
import { b58, fromHex, hex, key32 } from '../core/bytes';
import { summarizeChainTx } from '../summary';
import { ZERO_B58, dmVectorBody, dmVectorJson } from './dm-vectors';
import { sharedFile } from './repo-paths';

const dmv = JSON.parse(readFileSync(sharedFile('dm.json'), 'utf8'));
const byName = (n: string) => dmv.txs.find((t: any) => t.name === n);
const unsigned = (v: any, body = dmBodyFromJson(dmVectorJson(v))) => ({
  chainId: v.chain_id,
  from: key32(v.from),
  nonce: BigInt(v.nonce),
  fee: BigInt(v.fee),
  body,
});
const words = (v: any) => summarizeChainTx(unsigned(v), v.from, v.chain_id);
const all = (s: ReturnType<typeof words>) =>
  [
    s.headline,
    ...s.warnings,
    ...s.sections.flatMap(x => x.rows.map(r => `${r.label}: ${r.value}`)),
  ].join('\n');

describe('DM kinds: ids and JSON form', () => {
  it('message and channel ids', () => {
    for (const m of dmv.message_ids)
      expect(hex(messageId(key32(m.from), BigInt(m.nonce)))).toBe(m.message_id);
    for (const c of dmv.channel_ids)
      expect(hex(channelId(key32(c.creator), BigInt(c.nonce)))).toBe(c.channel_id);
  });

  for (const v of dmv.txs)
    it(`${v.name}: JSON form encodes to the vector, decodes back`, () => {
      const t = unsigned(v);
      expect(hex(signingBytes(t))).toBe(v.signing_bytes);
      expect(t.body).toEqual(dmVectorBody(v));
      const d = decodeUnsigned(fromHex(v.signing_bytes));
      expect(d.body).toEqual(dmVectorBody(v));
    });

  it('refuses bad JSON', () => {
    expect(() => dmBodyFromJson({ kind: 'SetConsent', items: [] })).toThrow(/1\.\.64/);
    expect(() =>
      dmBodyFromJson({ kind: 'SetConsent', items: [{ peer: ZERO_B58, state: 3 }] })
    ).toThrow(/state/);
    expect(() =>
      dmBodyFromJson({ kind: 'SendMessage', to: ZERO_B58, body: 'a', bodyHex: '00' })
    ).toThrow(/not both/);
    expect(() => dmBodyFromJson({ kind: 'SendMessage', to: 'nope', body: 'a' })).toThrow(/base58/);
    expect(() => dmBodyFromJson({ kind: 'SendMessage', to: ZERO_B58, pay: '-1' })).toThrow(
      /decimal/
    );
    expect(() =>
      dmBodyFromJson({
        kind: 'ChannelKey',
        channel: '00'.repeat(32),
        epoch: 1,
        envelopes: [{ member: ZERO_B58, envelopeHex: '00' }],
      })
    ).toThrow(/104/);
    expect(() => dmBodyFromJson({ kind: 'ReclaimMessage' })).toThrow(/messageId/);
    expect(() =>
      dmBodyFromJson({ kind: 'ChannelMember', channel: '00'.repeat(32), action: 4 })
    ).toThrow(/action/);
  });

  it('the decoder refuses a bad consent state and an empty envelope list', () => {
    const v = byName('set_consent');
    const b = fromHex(v.signing_bytes);
    const bad = b.slice();
    bad[bad.length - 1] = 3; // last entry's state
    expect(() => decodeUnsigned(bad)).toThrow(/consent state/);
    const k = fromHex(byName('channel_key').signing_bytes);
    const head = 1 + 4 + 32 + 8 + 8 + 1 + 32 + 4;
    const empty = Uint8Array.of(...k.slice(0, head), 0);
    expect(() => decodeUnsigned(empty)).toThrow(/key envelopes/);
  });
});

describe('DM kinds: approval words', () => {
  it('a paid message with escrow names the recipient, pay and the refund window in time', () => {
    const s = words(byName('dm_plain_escrow'));
    const t = all(s);
    expect(s.headline).toMatch(/^Send a message to Cx9704\.\.\.B042 with 0\.005 CADRE$/);
    expect(t).toContain('plain (public text)');
    expect(t).toContain('Are you taking questions about the fog?');
    expect(t).toContain(
      "Refund to you after 360 blocks, about 6 hours (360 minutes) at the chain's target block time of 60 s, if no reply"
    );
  });

  it('the refund wording follows the chain target block time when known', () => {
    const v = byName('dm_plain_escrow');
    const s = summarizeChainTx(unsigned(v), v.from, v.chain_id, undefined, {
      targetBlockMs: 30_000,
    });
    expect(all(s)).toContain('about 3 hours (180 minutes)');
    expect(blocksInWords(10)).toBe("about 10 minutes at the chain's target block time of 60 s");
    expect(blocksInWords(10_080)).toContain('about 7 days');
  });

  it('sealed: says so, hides the text, and says what stays public', () => {
    const t = all(words(byName('dm_sealed')));
    expect(t).toMatch(/Send a sealed message to /);
    expect(t).toContain('sealed (end to end encrypted)');
    expect(t).toMatch(/Text: sealed, \d+ bytes/);
    expect(t).toContain('Sender, recipient, time, size and pay stay public');
  });

  it('a reply says it releases escrowed pay', () => {
    const t = all(words(byName('dm_reply_releases')));
    expect(t).toContain('In reply to: 6f163ff7...911b8b80');
    expect(t).toContain('escrowed pay is released to you');
    expect(t).toContain('Paid thought: req_ec0095707b8eb3677bc847de');
  });

  it('reclaim, consent, channel create, invite, paid join, key epoch, channel message', () => {
    expect(words(byName('reclaim')).headline).toBe('Reclaim or decline a paid message');
    expect(all(words(byName('reclaim')))).toContain('returns the full pay to the sender');
    const c = words(byName('set_consent'));
    expect(c.headline).toBe('Change who can message you (3 accounts)');
    expect(c.sections[0].rows.map(r => r.label)).toEqual([
      'Allow',
      'Block',
      'Clear the choice for',
    ]);
    const one = summarizeChainTx(
      unsigned(byName('set_consent'), {
        kind: 'SetConsent',
        items: [{ peer: key32(dmv.txs[0].body.to), state: 2 }],
      }),
      undefined,
      undefined
    );
    expect(one.headline).toBe('Block Cx9704...B042');
    const cc = all(words(byName('channel_create')));
    expect(cc).toContain('Create the channel "Market desk"');
    expect(cc).toContain('anyone paying 0.001 CADRE (to the creator)');
    expect(cc).toContain('sealed (members only can read)');
    expect(cc).toContain('no post-compromise security');
    expect(words(byName('channel_invite')).headline).toMatch(
      /^Invite Cx80Aa\.\.\.15AB to channel 70896ffc/
    );
    const j = words(byName('channel_join_paid'));
    expect(j.headline).toMatch(/^Join channel 70896ffc\.\.\.431b4001 for 0\.001 CADRE$/);
    expect(j.warnings.join(' ')).toContain('Not refundable');
    expect(words(byName('channel_key')).headline).toMatch(/^Share key epoch 1 of channel 70896ffc/);
    expect(words(byName('channel_message_sealed')).headline).toMatch(
      /^Send a sealed message to channel 70896ffc/
    );
  });

  it('leave and remove', () => {
    const v = byName('channel_invite');
    const leave = unsigned(v, { ...(dmVectorBody(v) as any), action: 1 });
    expect(summarizeChainTx(leave).headline).toMatch(/^Leave channel /);
    const rm = unsigned(v, { ...(dmVectorBody(v) as any), action: 3 });
    const s = summarizeChainTx(rm);
    expect(s.headline).toMatch(/^Remove Cx80Aa\.\.\.15AB from channel /);
    expect(s.warnings.join(' ')).toContain('new key epoch');
  });
});

describe('DM kinds: fee floor and activity', () => {
  it('social fee rule', () => {
    expect(socialFeeFloor(1000n, null, 300)).toBe(1000n);
    expect(socialFeeFloor(1000n, { min: 1000n, byte: 0n }, 300)).toBe(1000n);
    expect(socialFeeFloor(1000n, { min: 500n, byte: 10n }, 300)).toBe(3500n);
  });
  it('activity lines', () => {
    const v = byName('dm_plain_escrow');
    const b = dmVectorBody(v);
    expect(dmActivity(b, key32(v.from), v.from)).toMatchObject({
      summary: 'Sent a paid message (escrowed)',
      amount: '5000000',
      flow: 'out',
    });
    expect(dmActivity(b, key32(v.from), b58(key32(v.body.to)))).toMatchObject({
      summary: 'Paid message received (escrowed)',
      flow: 'none',
    });
  });
});
