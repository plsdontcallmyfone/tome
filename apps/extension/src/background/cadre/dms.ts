// On-chain DMs and channels (Cadre repo SPEC 4.10, docs/API.md "DMs and channels"). Keys stay
// here: the X25519 enc_secret is derived from the account's ed25519 seed on demand (it works
// for imported keys too) and never leaves the service worker. Reads come from cadre-api
// (/v1/inbox, /v1/threads, /v1/consent, /v1/channels); sealed bodies are opened here. DM
// transactions are built locally from what the user typed (fee = the chain's social rule from
// getParams) and shown in words (summary.ts) before the user sends them.
import { DmBody, MEMBER_ACTIONS, messageId } from '@shared/cadre/chain/dm';
import type { UnsignedTx } from '@shared/cadre/chain/tx';
import { b58, fromHex, fromUtf8, hex, key32, utf8 } from '@shared/cadre/core/bytes';
import {
  KEY_ENVELOPE_LEN,
  channelBodyEpoch,
  encSecretOf,
  keyEnvelope,
  newGroupKey,
  openChannel,
  openDm,
  openKeyEnvelope,
  sealChannel,
  sealDm,
  xPub,
} from '@shared/cadre/dm-crypto';
import { Summary, summarizeChainTx } from '@shared/cadre/summary';

import { CadreApiError, cadreApi, cadreErr } from './ai';
import { NO_CADRE_API } from './cadre';
import { seedFor } from './keyring';
import { chainParams, ctx, prepareChainTx, sendChainTx } from './wallet';

/** A DM fee above this is refused (0.01 CADRE, as for the social kinds). */
export const MAX_DM_FEE = 10_000_000n;
const ZERO = new Uint8Array(32);
const MAX_TEXT = 8192;

async function encSecret(address: string) {
  return encSecretOf(await seedFor(address));
}

/** This account's X25519 enc_key (base58), the key sealed messages to it are sealed to. */
export async function encKey(address: string) {
  return b58(xPub(await encSecret(address)));
}

const bytes32 = (s: unknown, what: string) => {
  try {
    return key32(String(s ?? ''));
  } catch {
    throw new Error(`${what} must be a 32-byte key (base58 or hex)`);
  }
};
const hex32 = (s: unknown, what: string) => {
  const t = String(s ?? '')
    .trim()
    .replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(t)) throw new Error(`${what} must be 64 hex`);
  return fromHex(t);
};
const hexAny = (s: unknown, what: string) => {
  const t = String(s ?? '')
    .trim()
    .replace(/^0x/, '');
  if (!t || t.length % 2 || /[^0-9a-fA-F]/.test(t)) throw new Error(`${what} must be hex`);
  return fromHex(t);
};
const text = (s: unknown) => {
  if (typeof s !== 'string' || !s) throw new Error('text is required');
  const b = utf8(s);
  if (b.length > MAX_TEXT) throw new Error(`text is over ${MAX_TEXT} bytes`);
  return b;
};
const epochOf = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 0xffffffff) throw new Error('epoch must be 1..2^32-1');
  return n;
};

// ---------------------------------------------------------------- window.cadre.dm (dapp.ts checks the origin first)

/** seal({to, to_enc_key, text}) -> {body_hex}: DM body version 1 with a self copy. */
export async function seal(account: string, p: any) {
  const secret = await encSecret(account);
  const body = sealDm({
    from: key32(account),
    to: bytes32(p?.to, 'to'),
    recipientEnc: bytes32(p?.to_enc_key, 'to_enc_key'),
    senderEnc: xPub(secret),
    plaintext: text(p?.text),
  });
  return { body_hex: hex(body) };
}

/** open({from, to, body_hex}) -> {text}; the account must be `from` or `to`. */
export async function open(account: string, p: any) {
  const from = bytes32(p?.from, 'from');
  const to = bytes32(p?.to, 'to');
  if (b58(from) !== account && b58(to) !== account)
    throw new Error('this account is neither the sender nor the recipient');
  const pt = openDm(hexAny(p?.body_hex, 'body_hex'), await encSecret(account), from, to);
  if (!pt) throw new Error('this message does not open with this account (not sealed to it)');
  return { text: fromUtf8(pt) };
}

async function groupKeyFrom(account: string, channel: Uint8Array, epoch: number, envHex: unknown) {
  const env = hexAny(envHex, 'envelope_hex');
  if (env.length !== KEY_ENVELOPE_LEN)
    throw new Error(`envelope_hex must be ${KEY_ENVELOPE_LEN} bytes`);
  const gk = openKeyEnvelope(env, await encSecret(account), channel, epoch, key32(account));
  if (!gk) throw new Error('the envelope does not open with this account for this channel epoch');
  return gk;
}

/**
 * channelKeys({channel, epoch, members: [{account, enc_key}], envelope_hex?}) -> {envelopes}: a
 * fresh group key sealed to every member, or (with the caller's own envelope_hex) the epoch's
 * existing key for new members. Re-sharing an existing key needs `mayOpen` (the site could name
 * its own key as a member), like open().
 */
export async function channelKeys(account: string, p: any, mayOpen: boolean) {
  const channel = hex32(p?.channel, 'channel');
  const epoch = epochOf(p?.epoch);
  const members = p?.members;
  if (!Array.isArray(members) || members.length < 1 || members.length > 100)
    throw new Error('members must hold 1..100 entries');
  let gk: Uint8Array;
  if (p?.envelope_hex !== undefined && p?.envelope_hex !== null) {
    if (!mayOpen) throw new Error('re-sharing a channel key needs permission to open messages');
    gk = await groupKeyFrom(account, channel, epoch, p.envelope_hex);
  } else gk = newGroupKey();
  const seen = new Set<string>();
  const envelopes = members.map((m: any, i: number) => {
    const member = bytes32(m?.account, `members[${i}].account`);
    if (seen.has(b58(member))) throw new Error(`members[${i}] is named twice`);
    seen.add(b58(member));
    const env = keyEnvelope(
      bytes32(m?.enc_key, `members[${i}].enc_key`),
      channel,
      epoch,
      member,
      gk
    );
    return { member: b58(member), envelope_hex: hex(env) };
  });
  return { envelopes };
}

/** channelSeal({channel, epoch, envelope_hex, text}) -> {body_hex} */
export async function channelSeal(account: string, p: any) {
  const channel = hex32(p?.channel, 'channel');
  const epoch = epochOf(p?.epoch);
  const gk = await groupKeyFrom(account, channel, epoch, p?.envelope_hex);
  return { body_hex: hex(sealChannel(gk, channel, key32(account), epoch, text(p?.text))) };
}

/** channelOpen({channel, epoch, envelope_hex, from, body_hex}) -> {text} */
export async function channelOpen(account: string, p: any) {
  const channel = hex32(p?.channel, 'channel');
  const epoch = epochOf(p?.epoch);
  const body = hexAny(p?.body_hex, 'body_hex');
  if (channelBodyEpoch(body) !== epoch) throw new Error('the body names another key epoch');
  const gk = await groupKeyFrom(account, channel, epoch, p?.envelope_hex);
  const pt = openChannel(gk, channel, bytes32(p?.from, 'from'), body);
  if (!pt) throw new Error('this channel message does not open with that epoch key');
  return { text: fromUtf8(pt) };
}

// ---------------------------------------------------------------- reads (cadre-api)

/** cadre-api answer, or a CadreApiError whose message is the API's reason ("unavailable" for missing routes). */
async function api(path: string, what: string) {
  const c = await ctx();
  const base = (c.net.cadreApi ?? '').trim().replace(/\/+$/, '');
  if (!base) throw new CadreApiError(0, 'unavailable', NO_CADRE_API(c.net.name));
  const r = await cadreApi(base, path);
  const msg = String(r.body?.error?.message ?? '');
  if (r.status === 404 && (!r.body?.error?.code || /^no endpoint/.test(msg)))
    throw new CadreApiError(
      404,
      'unavailable',
      `${what} unavailable: this Cadre API does not serve ${path.split('?')[0]} yet (${msg || 'HTTP 404'})`
    );
  if (r.status !== 200) {
    const e = cadreErr(r.status, r.body, what);
    if (r.status === 501 || r.status === 503) e.message = `${what} unavailable: ${e.message}`;
    throw e;
  }
  return r.body;
}

const acctOf = (card: any): string | null =>
  typeof card === 'string' ? card : typeof card?.account === 'string' ? card.account : null;

/** Adds `text` to a sealed DM this account can open (`opened` true), else leaves body null. */
function openMessage(m: any, secret: Uint8Array) {
  if (!m || m.mode !== 'sealed' || m.channel || typeof m.body_hex !== 'string') return m;
  const from = acctOf(m.from);
  const to = acctOf(m.to);
  if (!from || !to) return m;
  try {
    const pt = openDm(fromHex(m.body_hex), secret, key32(from), key32(to));
    return pt ? { ...m, text: fromUtf8(pt), opened: true } : { ...m, opened: false };
  } catch {
    return { ...m, opened: false };
  }
}

export async function inbox(address: string, box: string) {
  const b = ['all', 'primary', 'requests', 'blocked'].includes(box) ? box : 'all';
  const r = await api(`/v1/inbox/${address}?box=${b}&limit=50`, 'Inbox');
  const secret = await encSecret(address);
  return {
    ...r,
    threads: (r.threads ?? []).map((t: any) => ({ ...t, last: openMessage(t.last, secret) })),
    my_enc_key: b58(xPub(secret)),
  };
}

export async function thread(address: string, peer: string) {
  bytes32(peer, 'peer');
  const r = await api(`/v1/threads/${address}/${peer}?limit=50`, 'Thread');
  const secret = await encSecret(address);
  const c = await ctx();
  const profile = await c.chain.call<any>('getProfile', { account: peer }).catch(() => null);
  return {
    ...r,
    messages: (r.messages ?? []).map((m: any) => openMessage(m, secret)),
    peer_enc_key: profile?.enc_key ?? r.gate?.enc_key ?? null,
    peer_profile: profile,
  };
}

export const consentList = (address: string) => api(`/v1/consent/${address}`, 'Consent list');

/** This account's chain profile (getProfile) with its DM settings, plus the derived enc_key. */
export async function dmSettings(address: string) {
  const c = await ctx();
  const [profile, mine] = await Promise.all([
    c.chain.call<any>('getProfile', { account: address }).catch(() => null),
    encKey(address),
  ]);
  return { profile, enc_key: mine, published: profile?.enc_key === mine };
}

// ---------------------------------------------------------------- writes: prepare (words) -> send

interface Prepared {
  address: string;
  tx: UnsignedTx;
  title: string;
  at: number;
}
const prepared = new Map<string, Prepared>();
const rid = () => hex(crypto.getRandomValues(new Uint8Array(8)));

function amount(v: unknown, what: string) {
  if (v === undefined || v === null || v === '') return 0n;
  const s = String(v);
  if (!/^\d+$/.test(s)) throw new Error(`${what} must be a whole number of base units`);
  return BigInt(s);
}

const CONSENT = { clear: 0, allow: 1, deny: 2 } as const;

async function bodyFor(
  address: string,
  action: string,
  p: any
): Promise<{ body: DmBody; title: string }> {
  const c = await ctx();
  switch (action) {
    case 'send': {
      const to = bytes32(p?.to, 'to');
      if (b58(to) === address) throw new Error('you cannot message yourself');
      const plain = text(p?.text);
      const sealed = p?.mode === 'sealed';
      let body = plain;
      if (sealed) {
        const prof = await c.chain.call<any>('getProfile', { account: b58(to) }).catch(() => null);
        if (!prof?.enc_key)
          throw new Error('this account has not published an enc_key; send it plain or ask it to');
        const secret = await encSecret(address);
        body = sealDm({
          from: key32(address),
          to,
          recipientEnc: key32(prof.enc_key),
          senderEnc: xPub(secret),
          plaintext: plain,
        });
      }
      const pay = amount(p?.pay, 'pay');
      const reclaimAfter = p?.reclaimAfter ? Number(p.reclaimAfter) : 0;
      if (!Number.isInteger(reclaimAfter) || reclaimAfter < 0)
        throw new Error('the refund window must be a whole number of blocks');
      if (reclaimAfter > 0 && pay === 0n) throw new Error('a refund window needs pay');
      return {
        body: {
          kind: 'SendMessage',
          to,
          channel: ZERO,
          mode: sealed ? 1 : 0,
          replyTo: p?.replyTo ? hex32(p.replyTo, 'replyTo') : ZERO,
          pay,
          reclaimAfter,
          body,
          blobUri: '',
          blobHash: ZERO,
          thoughtRef: '',
        },
        title: `${sealed ? 'Sealed message' : 'Message'} to ${b58(to).slice(0, 6)}`,
      };
    }
    case 'reclaim':
      return {
        body: { kind: 'ReclaimMessage', messageId: hex32(p?.messageId, 'messageId') },
        title: 'Reclaim a paid message',
      };
    case 'consent': {
      const items = Array.isArray(p?.items) ? p.items : [];
      if (items.length < 1 || items.length > 64) throw new Error('1..64 consent changes');
      return {
        body: {
          kind: 'SetConsent',
          items: items.map((x: any, i: number) => {
            const state = CONSENT[x?.state as keyof typeof CONSENT];
            if (state === undefined) throw new Error(`items[${i}].state is allow, deny or clear`);
            const peer = bytes32(x?.peer, `items[${i}].peer`);
            if (b58(peer) === address) throw new Error('you cannot set consent for yourself');
            return { peer, state };
          }),
        },
        title: 'Consent change',
      };
    }
    case 'channel-member': {
      const act = MEMBER_ACTIONS.indexOf(p?.action);
      if (act < 0) throw new Error('action is join, leave, invite or remove');
      return {
        body: {
          kind: 'ChannelMember',
          channel: hex32(p?.channel, 'channel'),
          action: act,
          member: p?.member ? bytes32(p.member, 'member') : ZERO,
          pay: amount(p?.pay, 'pay'),
        },
        title: `Channel ${p.action}`,
      };
    }
  }
  throw new Error(`unknown DM action ${action}`);
}

/** Builds the DM tx the user asked for and its approval words; nothing is signed yet. */
export async function dmPrepare(
  address: string,
  action: string,
  p: any
): Promise<{ id: string; summary: Summary; messageId?: string; gate?: any }> {
  const { body, title } = await bodyFor(address, action, p);
  const t = await prepareChainTx(address, body);
  if (t.fee > MAX_DM_FEE) throw new Error(`the fee ${t.fee} is above the wallet's DM fee limit`);
  const c = await ctx();
  const params = await chainParams(c).catch(() => null);
  const summary = summarizeChainTx(t, address, params?.chainId, undefined, {
    targetBlockMs: params?.blockMs ?? undefined,
  });
  let gate: any;
  if (body.kind === 'SendMessage') {
    gate = await c.chain
      .call<any>('getDmGate', { from: address, to: b58(body.to) })
      .catch(() => null);
    if (gate && gate.can_send === false)
      summary.warnings.unshift(`The chain would refuse this now: ${gate.reason ?? 'not allowed'}.`);
    else if (gate && gate.required_pay && BigInt(gate.required_pay) > body.pay)
      summary.warnings.unshift(
        `This inbox asks for at least ${gate.required_pay} base units of pay from you; the chain refuses less.`
      );
  }
  for (const [k, v] of prepared) if (Date.now() - v.at > 10 * 60_000) prepared.delete(k);
  const id = rid();
  prepared.set(id, { address, tx: t, title, at: Date.now() });
  return {
    id,
    summary,
    gate,
    messageId: body.kind === 'SendMessage' ? hex(messageId(t.from, t.nonce)) : undefined,
  };
}

export async function dmSend(address: string, id: string) {
  const p = prepared.get(id);
  if (!p || p.address !== address) throw new Error('that message expired; prepare it again');
  prepared.delete(id);
  const amt =
    p.tx.body.kind === 'SendMessage' && p.tx.body.pay > 0n ? p.tx.body.pay.toString() : undefined;
  const txHash = await sendChainTx(address, p.tx, p.title, 'dm', undefined, amt);
  return { txHash };
}
