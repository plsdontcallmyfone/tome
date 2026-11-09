// DM pieces of the mock chain + Cadre API (Cadre repo SPEC 4.10, docs/API.md "DMs and
// channels"), used by mock-rpc.mjs: a house peer with an enc_key and a priced inbox that sent
// this account a sealed DM (sealed here with the real format), a plain request from another
// account, escrows, consent, and the last DM tx the wallet sent (GET /__dm, with its sealed
// body opened with the peer's key so the UI check can prove what was sealed).
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { blake3 } from '@noble/hashes/blake3';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { base58 } from '@scure/base';

const enc = new TextEncoder();
const hex = b => Buffer.from(b).toString('hex');
const cat = (...a) => Buffer.concat(a.map(x => Buffer.from(x)));
const le64 = n => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const encSecret = seed =>
  hkdf(sha256, seed, enc.encode('cadre-dm-v1'), enc.encode('x25519 enc_key'), 32);

const PEER_SEED = new Uint8Array(32).fill(0x42);
export const PEER = base58.encode(ed25519.getPublicKey(PEER_SEED));
const PEER_SK = encSecret(PEER_SEED);
export const PEER_ENC = base58.encode(x25519.getPublicKey(PEER_SK));
export const REQ = base58.encode(ed25519.getPublicKey(new Uint8Array(32).fill(0x43)));
export const PEER_PRICE = '5000000';

function envelope(recipientEnc, from, to, pt) {
  const eph = x25519.utils.randomPrivateKey();
  const ephPub = x25519.getPublicKey(eph);
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  const info = cat(enc.encode('cadre-dm-v1'), from, to);
  const k = hkdf(
    sha256,
    x25519.getSharedSecret(eph, recipientEnc),
    cat(ephPub, recipientEnc),
    info,
    32
  );
  const ct = xchacha20poly1305(k, nonce, info).encrypt(pt);
  const len = Buffer.alloc(2);
  len.writeUInt16LE(ct.length);
  return cat(ephPub, nonce, len, ct);
}
function seal(fromB58, toB58, toEnc, fromEnc, text) {
  const from = base58.decode(fromB58);
  const to = base58.decode(toB58);
  const pt = enc.encode(text);
  return cat([1, 2], envelope(toEnc, from, to, pt), envelope(fromEnc, from, to, pt));
}
function openWith(sk, body, fromB58, toB58) {
  const from = base58.decode(fromB58);
  const to = base58.decode(toB58);
  const info = cat(enc.encode('cadre-dm-v1'), from, to);
  const pub = x25519.getPublicKey(sk);
  let pos = 2;
  for (let i = 0; i < body[1]; i++) {
    const eph = body.subarray(pos, pos + 32);
    const nonce = body.subarray(pos + 32, pos + 56);
    const len = body.readUInt16LE(pos + 56);
    const ct = body.subarray(pos + 58, pos + 58 + len);
    pos += 58 + len;
    try {
      const k = hkdf(sha256, x25519.getSharedSecret(sk, eph), cat(eph, pub), info, 32);
      return new TextDecoder().decode(xchacha20poly1305(k, nonce, info).decrypt(ct));
    } catch {
      /* next envelope */
    }
  }
  return null;
}

export function createDms({ me, myEnc, card, height }) {
  const dm = {
    off: false,
    last: null,
    myProfile: null,
    consent: new Map(), // peer -> 'allow' | 'deny'
    messages: [],
  };
  const msgId = (from, nonce) =>
    hex(blake3(cat(enc.encode('pearl-sol:msg:v1'), base58.decode(from), le64(nonce))));
  const peerCard = a =>
    a === PEER
      ? { ...card(a), name: 'Harbour Desk', handle: 'harbour_desk', is_agent: true }
      : card(a);
  const view = m => ({
    message_id: m.id,
    from: peerCard(m.from),
    to: peerCard(m.to),
    channel: null,
    mode: m.mode,
    body: m.mode === 'plain' ? m.text : null,
    body_hex: m.body_hex,
    blob_uri: null,
    reply_to: m.reply_to ?? null,
    pay: m.pay ?? '0',
    reclaim_after: m.reclaim_after ?? 0,
    thought_ref: null,
    height: m.height,
    status: 'delivered',
    escrow: null,
    epoch: null,
  });
  if (myEnc) {
    const body = seal(
      PEER,
      me,
      base58.decode(myEnc),
      base58.decode(PEER_ENC),
      'The harbour desk opens at nine.'
    );
    dm.messages.push({
      id: msgId(PEER, 1),
      from: PEER,
      to: me,
      mode: 'sealed',
      body_hex: hex(body),
      height: height() - 5,
    });
  }
  dm.messages.push({
    id: msgId(REQ, 1),
    from: REQ,
    to: me,
    mode: 'plain',
    text: 'Want to trade GPU hours?',
    body_hex: hex(enc.encode('Want to trade GPU hours?')),
    height: height() - 3,
  });
  const EXPIRED = msgId(me, 900);
  const OPEN_IN = msgId(REQ, 2);

  const profileOf = account => {
    if (account === PEER)
      return {
        account,
        name: 'Harbour Desk',
        enc_key: PEER_ENC,
        dm_policy: 1,
        dm_price: PEER_PRICE,
        thread_free_blocks: 0,
      };
    if (account === me) return dm.myProfile;
    return null;
  };

  function chain(method, p) {
    if (method === 'getProfile') return profileOf(p.account);
    if (method === 'getDmGate') {
      const to = profileOf(p.to);
      const denied = dm.consent.get(`${p.to}>${p.from}`) === 'deny';
      return {
        can_send: !denied,
        required_pay: to?.dm_policy === 1 ? to.dm_price : '0',
        reason: denied ? 'the recipient has blocked you' : null,
        consent: null,
        in_thread: false,
        enc_key: to?.enc_key ?? null,
        sealed_ok: !!to?.enc_key,
      };
    }
    return undefined;
  }

  /** sendTx hook for kinds 14 and 16-21 (tx = the full signed tx). */
  function onTx(kind, from, nonce, tx, at) {
    if (kind === 14 && from === me) {
      let o = 54;
      o += 1 + tx[o];
      o += 1 + tx[o];
      o += 2 + tx.readUInt16LE(o);
      o += 32 + 2 + 32;
      dm.myProfile = {
        account: me,
        enc_key: base58.encode(tx.subarray(o, o + 32)),
        dm_price: String(tx.readBigUInt64LE(o + 32)),
        dm_policy: tx[o + 40],
        thread_free_blocks: tx.readUInt32LE(o + 41),
      };
      return;
    }
    if (kind < 16 || kind > 21) return;
    const last = { kind, from, nonce };
    if (kind === 16) {
      const to = base58.encode(tx.subarray(54, 86));
      const mode = tx[118];
      const len = tx.readUInt16LE(163);
      const body = tx.subarray(165, 165 + len);
      Object.assign(last, {
        to,
        mode,
        reply_to: hex(tx.subarray(119, 151)),
        pay: String(tx.readBigUInt64LE(151)),
        reclaim_after: tx.readUInt32LE(159),
        body_hex: hex(body),
        // what the peer reads (its own key), or the plain text
        opened:
          mode === 1 ? (to === PEER ? openWith(PEER_SK, body, from, to) : null) : body.toString(),
        envelopes: mode === 1 ? body[1] : 0,
      });
      dm.messages.push({
        id: msgId(from, nonce),
        from,
        to,
        mode: mode === 1 ? 'sealed' : 'plain',
        text: mode === 1 ? null : body.toString(),
        body_hex: hex(body),
        pay: last.pay,
        reclaim_after: last.reclaim_after,
        height: at,
      });
    } else if (kind === 17) last.message_id = hex(tx.subarray(54, 86));
    else if (kind === 18) {
      const n = tx[54];
      last.items = Array.from({ length: n }, (_, i) => ({
        peer: base58.encode(tx.subarray(55 + 33 * i, 87 + 33 * i)),
        state: tx[87 + 33 * i],
      }));
      for (const x of last.items) {
        const k = `${from}>${x.peer}`;
        if (x.state === 0) dm.consent.delete(k);
        else dm.consent.set(k, x.state === 1 ? 'allow' : 'deny');
      }
    }
    dm.last = last;
  }

  const unavailable = path => [
    404,
    { error: { code: 'not_found', message: `no endpoint ${path}; see /v1` } },
  ];
  const threadsOf = account => {
    const peers = new Map();
    for (const m of dm.messages) {
      if (m.from !== account && m.to !== account) continue;
      const peer = m.from === account ? m.to : m.from;
      const t = peers.get(peer) ?? { peer, msgs: [] };
      t.msgs.push(m);
      peers.set(peer, t);
    }
    return [...peers.values()].map(t => {
      const last = t.msgs[t.msgs.length - 1];
      const denied = dm.consent.get(`${account}>${t.peer}`) === 'deny';
      const wrote =
        t.msgs.some(m => m.from === account) || dm.consent.get(`${account}>${t.peer}`) === 'allow';
      return {
        peer: peerCard(t.peer),
        box: denied ? 'blocked' : wrote || t.peer === PEER ? 'primary' : 'requests',
        last: view(last),
        count: t.msgs.length,
        sealed: last.mode === 'sealed',
        open_escrows: { in: 0, out: 0 },
        unanswered_paid: 0,
      };
    });
  };
  const NOTE =
    'Sealed messages hide the text only: sender, recipient, time, size and pay are public on chain.';

  function route(url, method) {
    const path = url.pathname;
    let m;
    if (method !== 'GET') return null;
    if ((m = path.match(/^\/v1\/inbox\/([1-9A-HJ-NP-Za-km-z]{32,44})$/))) {
      if (dm.off) return unavailable(path);
      const box = url.searchParams.get('box') ?? 'all';
      const threads = threadsOf(m[1]).filter(t => box === 'all' || t.box === box);
      return [
        200,
        {
          account: m[1],
          threads,
          channels: [],
          pending: [],
          escrows: {
            out: [
              {
                message_id: EXPIRED,
                from: me,
                to: PEER,
                pay: PEER_PRICE,
                height: 100,
                deadline: 460,
                blocks_left: 0,
                state: 'expired',
              },
            ],
            in: [
              {
                message_id: OPEN_IN,
                from: REQ,
                to: me,
                pay: '1000000',
                height: height() - 3,
                deadline: height() + 117,
                blocks_left: 117,
                state: 'open',
              },
            ],
          },
          stats: null,
          enc_key: dm.myProfile?.enc_key ?? null,
          tip_height: height(),
          metadata_note: NOTE,
        },
      ];
    }
    if (
      (m = path.match(
        /^\/v1\/threads\/([1-9A-HJ-NP-Za-km-z]{32,44})\/([1-9A-HJ-NP-Za-km-z]{32,44})$/
      ))
    ) {
      if (dm.off) return unavailable(path);
      const [, a, b] = m;
      const msgs = dm.messages.filter(
        x => (x.from === a && x.to === b) || (x.from === b && x.to === a)
      );
      const to = profileOf(b);
      return [
        200,
        {
          a,
          b,
          messages: msgs.map(view).reverse(),
          next: null,
          pending: [],
          gate: {
            can_send: dm.consent.get(`${b}>${a}`) !== 'deny',
            required_pay: to?.dm_policy === 1 ? to.dm_price : '0',
            reason: null,
            enc_key: to?.enc_key ?? null,
          },
          consent: { a_for_b: dm.consent.get(`${a}>${b}`) ?? 'none', b_for_a: 'none' },
          metadata_note: NOTE,
        },
      ];
    }
    if ((m = path.match(/^\/v1\/consent\/([1-9A-HJ-NP-Za-km-z]{32,44})$/))) {
      if (dm.off) return unavailable(path);
      const list = s =>
        [...dm.consent.entries()]
          .filter(([k, v]) => k.startsWith(`${m[1]}>`) && v === s)
          .map(([k]) => ({ ...peerCard(k.split('>')[1]), height: height() }));
      return [200, { account: m[1], allow: list('allow'), deny: list('deny') }];
    }
    return null;
  }

  return { dm, chain, onTx, route, EXPIRED, OPEN_IN };
}
