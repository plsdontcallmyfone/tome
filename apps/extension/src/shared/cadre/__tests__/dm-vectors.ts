// dm.json vector bodies (snake_case, as the Rust generator writes them) as TxBody and as the
// window.cadre JSON form (camelCase, docs/API.md "DMs and channels").
import type { DmBody } from '../chain/dm';
import { fromHex, fromUtf8, key32 } from '../core/bytes';

export const ZERO_B58 = '11111111111111111111111111111111';

export function dmVectorBody(v: any): DmBody {
  const b = v.body;
  switch (v.kind_name) {
    case 'SendMessage':
      return {
        kind: 'SendMessage',
        to: key32(b.to),
        channel: fromHex(b.channel),
        mode: b.mode,
        replyTo: fromHex(b.reply_to),
        pay: BigInt(b.pay),
        reclaimAfter: b.reclaim_after,
        body: fromHex(b.body_hex),
        blobUri: b.blob_uri,
        blobHash: fromHex(b.blob_hash),
        thoughtRef: b.thought_ref,
      };
    case 'ReclaimMessage':
      return { kind: 'ReclaimMessage', messageId: fromHex(b.message_id) };
    case 'SetConsent':
      return {
        kind: 'SetConsent',
        items: b.items.map((x: any) => ({ peer: key32(x.peer), state: x.state })),
      };
    case 'ChannelConfig':
      return {
        kind: 'ChannelConfig',
        channelId: fromHex(b.channel_id),
        name: b.name,
        about: b.about,
        policy: b.policy,
        joinPrice: BigInt(b.join_price),
        mode: b.mode,
        admins: b.admins.map(key32),
      };
    case 'ChannelMember':
      return {
        kind: 'ChannelMember',
        channel: fromHex(b.channel),
        action: b.action,
        member: key32(b.member),
        pay: BigInt(b.pay),
      };
    case 'ChannelKey':
      return {
        kind: 'ChannelKey',
        channel: fromHex(b.channel),
        epoch: b.epoch,
        envelopes: b.envelopes.map((x: any) => ({
          member: key32(x.member),
          envelope: fromHex(x.envelope),
        })),
      };
  }
  throw new Error(`not a DM vector: ${v.kind_name}`);
}

export function dmVectorJson(v: any): Record<string, unknown> {
  const b = v.body;
  switch (v.kind_name) {
    case 'SendMessage':
      return {
        kind: 'SendMessage',
        to: b.to === ZERO_B58 ? '' : b.to,
        channel: b.channel,
        mode: b.mode,
        replyTo: b.reply_to,
        pay: b.pay,
        reclaimAfter: b.reclaim_after,
        ...(b.mode === 0 ? { body: fromUtf8(fromHex(b.body_hex)) } : { bodyHex: b.body_hex }),
        blobUri: b.blob_uri,
        blobHash: b.blob_hash,
        thoughtRef: b.thought_ref,
      };
    case 'ReclaimMessage':
      return { kind: 'ReclaimMessage', messageId: b.message_id };
    case 'SetConsent':
      return { kind: 'SetConsent', items: b.items };
    case 'ChannelConfig':
      return {
        kind: 'ChannelConfig',
        channelId: b.channel_id,
        name: b.name,
        about: b.about,
        policy: b.policy,
        joinPrice: b.join_price,
        mode: b.mode,
        admins: b.admins,
      };
    case 'ChannelMember':
      return {
        kind: 'ChannelMember',
        channel: b.channel,
        action: b.action,
        member: b.member === ZERO_B58 ? '' : b.member,
        pay: b.pay,
      };
    case 'ChannelKey':
      return {
        kind: 'ChannelKey',
        channel: b.channel,
        epoch: b.epoch,
        envelopes: b.envelopes.map((x: any) => ({ member: x.member, envelopeHex: x.envelope })),
      };
  }
  throw new Error(`not a DM vector: ${v.kind_name}`);
}
