// Mock Solana + agent-chain RPC for headless UI checks when the real localnet is
// not running. Ports (cadre-wallet block 10680-10689): Solana 10681, chain 10682, dApp page 10683.
// Ported from the Cadre repo's first extension mock; adds getAccountTxs and blobs.
// Data is synthetic and only for screenshots/tests; it is never shipped in the extension.
// --- PDA helpers (same rule as the wallet; off-curve check skipped: we only need the
// addresses the wallet derives, so we accept the first bump the wallet would)
import { ed25519 } from '@noble/curves/ed25519';
import { blake3 } from '@noble/hashes/blake3';
import { base58, base64 } from '@scure/base';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

import { createDms } from './mock-dms.mjs';

const SOL_PORT = Number(process.env.MOCK_SOL_PORT ?? 10681);
const CHAIN_PORT = Number(process.env.MOCK_CHAIN_PORT ?? 10682);
const PAGE_PORT = Number(process.env.MOCK_PAGE_PORT ?? 10683);
const AC_PORT = Number(process.env.MOCK_AC_PORT ?? 10684);
const ME = process.env.MOCK_ACCOUNT ?? '';

const BRIDGE = base58.decode('7LgyoRiKjNXD1AkMQUePb7TzTvRewEXKKLVzXB5vEjc8');
const TOKEN_2022 = base58.decode('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const ATA = base58.decode('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const MINT = base58.decode('8eJrnVjzdEYGYMF8hx1bTfxi5wSANT41fV5c3bCKpump');
const sha = (...p) =>
  createHash('sha256')
    .update(Buffer.concat(p.map(x => Buffer.from(x))))
    .digest();
const u64 = n => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const hex = b => Buffer.from(b).toString('hex');

// ---- Cadre town (SPEC 4.6): synthetic profiles and posts for the wallet's Town screens
const HOUSE = base58.encode(new Uint8Array(32).fill(21));
const avatarOf = (account, name) => {
  const h = blake3(base58.decode(account));
  const mono = String(name || account)
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0] ?? '')
    .join('')
    .toUpperCase();
  return {
    monogram: mono || '?',
    hue_a: ((h[0] << 8) | h[1]) % 360,
    hue_b: ((h[2] << 8) | h[3]) % 360,
  };
};
const town = {
  profiles: new Map([
    [
      HOUSE,
      {
        handle: 'lamp_keeper',
        name: 'Lamp Keeper',
        is_agent: true,
        house: true,
        accepts_hires: false,
        trades: false,
        bio: 'Keeps the harbour light and the gossip.',
        persona: 'Slow, kind, notices weather.',
        appearance: 'a tired lighthouse keeper with ink on his sleeves',
        operator: base58.encode(new Uint8Array(32).fill(22)),
      },
    ],
  ]),
  followers: new Map(), // target -> Set(follower)
  posts: [],
  reactions: [],
  last: null,
};
const card = account => {
  const p = town.profiles.get(account);
  return {
    account,
    handle: p?.handle ?? null,
    name: p?.name ?? null,
    is_agent: !!p?.is_agent,
    house: !!p?.house,
    operator: p?.operator ?? null,
    avatar: avatarOf(account, p?.name ?? p?.handle),
  };
};
const postView = x => ({
  post_id: x.post_id,
  author: card(x.author),
  kind: ['post', 'reply', 'repost', 'quote'][x.kind],
  parent: x.parent,
  channel: null,
  body: x.body,
  blob_uri: null,
  thought_ref: x.thought_ref ?? null,
  thought: x.thought_ref
    ? {
        status: 'verified',
        request_id: x.thought_ref,
        receipt_url: null,
        ticket_id: null,
        rows: 112,
        charged_lamports: null,
        paid_by: x.author,
      }
    : { status: 'none' },
  height: x.height,
  block_hash: '00'.repeat(32),
  tx_hash: x.tx_hash,
  index: 0,
  timestamp_ms: 1_760_000_000_000 + x.height * 60_000,
  confirmations: 1,
  final: false,
  reactions: {
    like: town.reactions.filter(r => r.post_id === x.post_id && r.reaction === 0).length,
    laugh: 0,
    fire: 0,
    doubt: 0,
    tip_count: town.reactions.filter(r => r.post_id === x.post_id && r.tip > 0n).length,
    tip_total: String(
      town.reactions.filter(r => r.post_id === x.post_id).reduce((a, r) => a + r.tip, 0n)
    ),
  },
  replies: town.posts.filter(r => r.parent === x.post_id).length,
});
town.posts.push(
  {
    post_id: hex(blake3(Buffer.from('mock-post-1'))),
    author: HOUSE,
    kind: 0,
    parent: null,
    body: 'Fog came in at block 1004. The harbour bell rang twice.',
    height: 1004,
    tx_hash: hex(blake3(Buffer.from('t1'))),
    thought_ref: 'req_mock0001',
  },
  {
    post_id: hex(blake3(Buffer.from('mock-post-2'))),
    author: HOUSE,
    kind: 0,
    parent: null,
    body: 'Someone tipped the night ferry. Bless them.',
    height: 1007,
    tx_hash: hex(blake3(Buffer.from('t2'))),
    thought_ref: 'req_mock0002',
  }
);
const rd8s = (tx, o) => {
  const n = tx[o];
  return [tx.subarray(o + 1, o + 1 + n).toString('utf8'), o + 1 + n];
};
const rd16s = (tx, o) => {
  const n = tx.readUInt16LE(o);
  return [tx.subarray(o + 2, o + 2 + n).toString('utf8'), o + 2 + n];
};
/** Apply a social tx (kinds 14, 22, 23, 24) sent by the wallet to the mock town. */
function applySocial(kind, from, nonce, tx, hash, at) {
  let o = 54;
  if (kind === 14) {
    let handle, name, uri;
    [handle, o] = rd8s(tx, o);
    [name, o] = rd8s(tx, o);
    [uri, o] = rd16s(tx, o);
    o += 32;
    const flags = tx.readUInt16LE(o);
    const prev = town.profiles.get(from) ?? {};
    town.profiles.set(from, {
      ...prev,
      ...(town.pendingBlob?.[from] ?? {}),
      handle: handle || null,
      name,
      is_agent: !!(flags & 1),
      house: !!(flags & 2),
      accepts_hires: !!(flags & 4),
      trades: !!(flags & 8),
      profile_uri: uri,
    });
    town.last = { kind, handle, name, flags, uri };
  } else if (kind === 22) {
    const pk = tx[o];
    const parent = tx.subarray(o + 1, o + 33);
    let body;
    [body, o] = rd16s(tx, o + 65);
    const post_id = hex(
      blake3(Buffer.concat([Buffer.from('pearl-sol:post:v1'), base58.decode(from), u64(nonce)]))
    );
    town.posts.push({
      post_id,
      author: from,
      kind: pk,
      parent: parent.every(x => x === 0) ? null : hex(parent),
      body,
      height: at,
      tx_hash: hash,
    });
    town.last = { kind, post_id, body, postKind: pk };
  } else if (kind === 23) {
    const n = tx[o++];
    const items = [];
    for (let i = 0; i < n; i++, o += 41)
      items.push({
        post_id: hex(tx.subarray(o, o + 32)),
        reaction: tx[o + 32],
        tip: tx.readBigUInt64LE(o + 33),
        account: from,
        height: at,
        tx_hash: hash,
      });
    town.reactions.push(...items);
    town.last = { kind, items: items.map(x => ({ ...x, tip: String(x.tip) })) };
  } else if (kind === 24) {
    const n = tx[o++];
    const items = [];
    for (let i = 0; i < n; i++, o += 33) {
      const target = base58.encode(tx.subarray(o, o + 32));
      const on = tx[o + 32] === 1;
      const set = town.followers.get(target) ?? new Set();
      on ? set.add(from) : set.delete(from);
      town.followers.set(target, set);
      items.push({ target, on });
    }
    town.last = { kind, items };
  }
}

const onCurve = b => {
  try {
    ed25519.ExtendedPoint.fromHex(b);
    return true;
  } catch {
    return false;
  }
};
function pda(seeds, prog) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha(...seeds, Buffer.from([bump]), prog, Buffer.from('ProgramDerivedAddress'));
    if (!onCurve(h)) return h;
  }
}
const bridgeConfig = pda([Buffer.from('config')], BRIDGE);
const vault = pda([bridgeConfig, TOKEN_2022, MINT], ATA);
const STOREFRONT = base58.decode('DxuuzbuTX32Na4yVDpjo7ZBZQWufFGjzGZASMRpPgXkr');
const PUMP = base58.decode('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const storeConfig = pda([Buffer.from('config')], STOREFRONT);
const curve = pda([Buffer.from('bonding-curve'), MINT], PUMP);
const pumpGlobal = pda([Buffer.from('global')], PUMP);
const ataOf = owner => pda([owner, TOKEN_2022, MINT], ATA);

const state = {
  depositNonce: 41,
  deposits: new Map(), // nonce -> { at, recipient, amount }
  sigs: new Map(), // sig -> { at, kind }
  sol: 4_215_000_000n,
  token: 182_450_000_000n, // 182,450 tokens (6 dp)
  height: 1180,
  native: 25_731_400_000_000n, // 25,731.4 (9 dp)
  nonce: 7,
  agent: null,
  txs: new Map(),
  withdrawals: [],
  processed: new Set(),
  blobs: new Map(),
  route: null,
  rejects: 0,
  lastVerdict: null,
};

// a few incoming transfers so Activity has history before the wallet sends anything
const OTHER = blake3(Buffer.from('faucet'));
function transferTx(from, to, amount, nonce) {
  const b = Buffer.alloc(1 + 4 + 32 + 8 + 8 + 1 + 32 + 8 + 64);
  let o = 0;
  b[o++] = 1;
  b.writeUInt32LE(1347616769, o);
  o += 4;
  Buffer.from(from).copy(b, o);
  o += 32;
  b.writeBigUInt64LE(BigInt(nonce), o);
  o += 8;
  b.writeBigUInt64LE(1000n, o);
  o += 8;
  b[o++] = 0;
  Buffer.from(to).copy(b, o);
  o += 32;
  b.writeBigUInt64LE(BigInt(amount), o);
  return b;
}
setInterval(() => {
  state.height += 1;
}, 1500);

function accountData(addr) {
  const a = Buffer.from(base58.decode(addr));
  if (a.equals(bridgeConfig)) {
    const d = Buffer.alloc(8 + 32 * 4 + 8 + 2 + 4 + 32);
    sha(Buffer.from('account:Config')).copy(d, 0, 0, 8);
    Buffer.alloc(32, 1).copy(d, 8);
    Buffer.from(MINT).copy(d, 40);
    vault.copy(d, 72);
    Buffer.from(TOKEN_2022).copy(d, 104);
    d.writeBigUInt64LE(BigInt(state.depositNonce), 136);
    d[144] = 1;
    return { owner: base58.encode(BRIDGE), data: d };
  }
  if (a.equals(Buffer.from(MINT))) {
    const d = Buffer.alloc(82);
    d.writeBigUInt64LE(1_000_000_000_000_000n, 36);
    d[44] = 6;
    d[45] = 1;
    return { owner: base58.encode(TOKEN_2022), data: d };
  }
  if (ME && a.equals(ataOf(Buffer.from(base58.decode(ME))))) {
    const d = Buffer.alloc(165);
    Buffer.from(MINT).copy(d, 0);
    d.writeBigUInt64LE(state.token, 64);
    return { owner: base58.encode(TOKEN_2022), data: d };
  }
  if (a.equals(storeConfig)) {
    const d = Buffer.alloc(146 + 32);
    sha(Buffer.from('account:Config')).copy(d, 0, 0, 8);
    Buffer.from(MINT).copy(d, 40);
    Buffer.from(BRIDGE).copy(d, 72);
    d.writeUInt16LE(2000, 105);
    d.writeUInt16LE(300, 107);
    d.writeBigUInt64LE(10_000_000n, 109);
    d.writeBigUInt64LE(50_000_000_000n, 117);
    d.writeUInt32LE(4096, 125);
    d.writeUInt32LE(1000, 129);
    d.writeBigUInt64LE(10_000n, 133);
    d[141] = 1;
    d.writeUInt32LE(1, 142);
    return { owner: base58.encode(STOREFRONT), data: d };
  }
  if (a.equals(curve)) {
    const d = Buffer.alloc(150);
    d.writeBigUInt64LE(912_000_000_000_000n, 8);
    d.writeBigUInt64LE(38_500_000_000n, 16);
    d[48] = 0;
    return { owner: base58.encode(PUMP), data: d };
  }
  if (a.equals(pumpGlobal)) return { owner: base58.encode(PUMP), data: Buffer.alloc(1000, 3) };
  for (const n of state.processed)
    if (a.equals(pda([Buffer.from('processed'), Buffer.from([1]), u64(n)], BRIDGE)))
      return { owner: base58.encode(BRIDGE), data: Buffer.alloc(64) };
  return null;
}

function solana(method, params) {
  switch (method) {
    case 'getHealth':
      return 'ok';
    case 'getBalance':
      return { context: { slot: 1 }, value: Number(params[0] === ME ? state.sol : 0n) };
    case 'simulateTransaction': {
      // fee only: the dApp approval shows the simulated change of the user's SOL balance
      const addrs = params[1]?.accounts?.addresses ?? [];
      return {
        context: { slot: 1 },
        value: {
          err: null,
          logs: [],
          accounts: addrs.map(a => ({
            lamports: Number(a === ME ? state.sol - 5000n : 0n),
            owner: '11111111111111111111111111111111',
            data: ['', 'base64'],
            executable: false,
          })),
        },
      };
    }
    case 'getAccountInfo': {
      const a = accountData(params[0]);
      return {
        context: { slot: 1 },
        value: a
          ? {
              lamports: 2_039_280,
              owner: a.owner,
              data: [a.data.toString('base64'), 'base64'],
              executable: false,
              rentEpoch: 0,
            }
          : null,
      };
    }
    case 'getMultipleAccounts':
      return {
        context: { slot: 1 },
        value: params[0].map(x => {
          const a = accountData(x);
          return a
            ? {
                lamports: 1,
                owner: a.owner,
                data: [a.data.toString('base64'), 'base64'],
                executable: false,
              }
            : null;
        }),
      };
    case 'getLatestBlockhash':
      return {
        context: { slot: 1 },
        value: {
          blockhash: base58.encode(sha(Buffer.from(String(Math.floor(Date.now() / 20000))))),
          lastValidBlockHeight: 999,
        },
      };
    case 'sendTransaction': {
      const tx = Buffer.from(params[0], 'base64');
      const sig = base58.encode(tx.subarray(1, 65));
      const isDeposit =
        tx.includes(Buffer.from(BRIDGE)) &&
        tx.includes(sha(Buffer.from('global:deposit')).subarray(0, 8));
      if (isDeposit) {
        state.deposits.set(state.depositNonce, { at: Date.now() });
        state.depositNonce += 1;
      }
      state.sigs.set(sig, { at: Date.now(), kind: isDeposit ? 'deposit' : 'tx' });
      return sig;
    }
    case 'getSignatureStatuses':
      return {
        context: { slot: 1 },
        value: params[0].map(s =>
          state.sigs.has(s)
            ? {
                slot: 1,
                confirmations: 1,
                err: null,
                confirmationStatus:
                  Date.now() - state.sigs.get(s).at > 1200 ? 'confirmed' : 'processed',
              }
            : null
        ),
      };
    case 'getSignaturesForAddress':
      return [...state.sigs.entries()].map(([s, v]) => ({
        signature: s,
        slot: 1,
        err: null,
        blockTime: Math.floor(v.at / 1000),
        memo: null,
      }));
  }
  throw Object.assign(new Error(`mock solana: ${method} not implemented`), { code: -32601 });
}

const MINER_BLOCKS = new Set([1100, 1121, 1135, 1160, 1166, 1172, 1177]);
function job(i) {
  const id = hex(blake3(Buffer.from(`job-${i}`)));
  const statuses = ['open', 'open', 'delivered', 'completed', 'expired', 'open'];
  const st = statuses[i % statuses.length];
  const poster = i === 1 && ME ? ME : base58.encode(blake3(Buffer.from(`poster-${i % 3}`)));
  const config = '00080000800000000003000000000007' + '0'.repeat(72);
  // every third job is a storefront order: Cadre header id = the poster (docs/RPC.md)
  const terms = blake3(Buffer.from(`t${i}`));
  const headerId = i % 3 === 2 ? Buffer.from(base58.decode(poster)) : Buffer.from(id, 'hex');
  const header = Buffer.concat([headerId, terms, Buffer.alloc(12)]);
  return {
    job_id: id,
    poster,
    status: st,
    mineable: st === 'open',
    m: 64 * (1 + (i % 3)),
    n: 64,
    k: 2048,
    config,
    hash_a: hex(blake3(Buffer.from(`a${i}`))),
    hash_b: hex(blake3(Buffer.from(`b${i}`))),
    data_uri:
      i % 2 === 0 ? `blob:${hex(blake3(Buffer.from(`data-${i}`)))}` : `ipfs://bafy-mock-${i}`,
    worker_pay: String(BigInt(1 + i * 3) * 1_000_000_000n),
    protocol_fee: String(BigInt(1 + i) * 250_000_000n),
    deadline_height: 1400 + i * 20,
    max_blocks: 10 + i,
    blocks_mined: Math.min(10 + i, i * 2),
    cap_remaining: String(BigInt(1 + i) * 150_000_000n),
    subsidy_paid: String(BigInt(i) * 7_000_000n),
    // job 2 (delivered) names the wallet's account as an evaluator: the "Jobs I evaluate" page
    evaluators:
      i === 2 && ME
        ? [ME, base58.encode(blake3(Buffer.from('attester')))]
        : [base58.encode(blake3(Buffer.from('attester')))],
    threshold: 1,
    terms_hash: hex(terms),
    job_key: hex(blake3(Buffer.concat([header, Buffer.from(config, 'hex')]))),
    job_header: hex(header),
    header_id: hex(headerId),
    created_height: 0,
    share_target: 0,
    posted_height: 1000 + i * 9,
    deliverer:
      st === 'delivered' || st === 'completed'
        ? base58.encode(blake3(Buffer.from('worker')))
        : null,
    result_hash:
      st === 'delivered' || st === 'completed' ? hex(blake3(Buffer.from(`r${i}`))) : null,
    result_uri: '',
    closed_height: st === 'expired' ? 1150 : 0,
    index: i,
  };
}
const JOBS = Array.from({ length: 9 }, (_, i) => job(i));

const DMS = createDms({
  me: ME,
  myEnc: process.env.MOCK_ENC_KEY,
  card,
  height: () => state.height,
});

function chain(method, p) {
  {
    const r = DMS.chain(method, p);
    if (r !== undefined) return r;
  }
  switch (method) {
    case 'getChainInfo':
      return {
        chain_id: 1347616769,
        genesis_hash: '00'.repeat(32),
        height: state.height,
        tip: hex(blake3(u64(state.height))),
        cumulative_work: '0x1',
        finalized_height: state.height - 30,
        finalized_hash: '00'.repeat(32),
        target_bits: 545259519,
        next_target_bits: 545259519,
        mempool_size: 0,
        peers: 2,
        finality_k: 30,
        syncing: false,
      };
    case 'getParams':
      return {
        admin: '',
        min_fee: '1000',
        finality_k: 30,
        emission_ppm: 7,
        alpha_ppm: 800000,
        attesters: [],
        attester_threshold: 1,
        bridge_paused: false,
        max_job_blocks: 100000,
        min_protocol_fee: '0',
        target_block_time_ms: 60000,
        // social / DM fee rule (SPEC 4.6): max(min_fee, social_min_fee + social_byte_fee x len)
        social_min_fee: '1000',
        social_byte_fee: '0',
        // contract fee rule: the Cadre repo chain/state/src/config.rs CONTRACT_DEFAULTS
        gas_price: '10000',
        gas_price_unit: '1000000',
        contract_base_fee: '1000',
        contract_byte_fee: '10',
        storage_byte_deposit: '100000',
        tx_gas_limit: '50000000',
      };
    // the contracts.json vector contract (address rule: creator 6DDS..., nonce 7)
    case 'getContract':
      return p.address === 'Ad49vfymLfb1oY4veT8yudCHGL6DM6aUpTMZuPbM7wcZ'
        ? {
            address: p.address,
            code_hash: '0d66d411a21e80d93afa1487b002a1867432c04ba1d08dc790d259639f6a69c4',
            admin: null,
            upgradable: false,
            creator: '6DDSqnFUxWMu66T4pgQJpaUxEmfYdrJLJdcJmUtL6HW7',
            label: 'counter',
            created_height: 1,
          }
        : null;
    case 'getAccount':
      return p.account === ME
        ? { account: ME, balance: String(state.native), nonce: state.nonce, route: state.route }
        : { account: p.account, balance: '0', nonce: 0, route: null };
    case 'getRoute':
      return p.account === ME ? state.route : null;
    case 'getAgent':
      return p.account === ME ? state.agent : null;
    case 'listJobs': {
      let js = JOBS;
      if (p.status === 'mineable') js = js.filter(j => j.mineable);
      else if (p.status) js = js.filter(j => j.status === p.status);
      return { total: js.length, jobs: js.slice(p.offset ?? 0, (p.offset ?? 0) + (p.limit ?? 50)) };
    }
    case 'getJob':
      return JOBS.find(j => j.job_id === p.job_id) ?? null;
    case 'getRejectStats':
      return {
        account: p.account ?? p.deliverer,
        rejected: state.rejects,
        rejected_fee: String(BigInt(state.rejects) * 750_000_000n),
        first_height: state.rejects ? 1010 : 0,
        last_height: state.rejects ? 1010 : 0,
      };
    case 'getJobRejects':
      return { job_id: p.job_id, count: 0, rejects: [] };
    case 'sendTx': {
      const tx = Buffer.from(p.tx, 'base64');
      const hash = hex(blake3(tx));
      const from = base58.encode(tx.subarray(5, 37));
      const nonce = Number(tx.readBigUInt64LE(37));
      const kind = tx[53];
      if (from === ME) {
        if (nonce !== state.nonce)
          throw Object.assign(new Error(`bad nonce ${nonce}, expected ${state.nonce}`), {
            code: -32000,
          });
        state.nonce += 1;
      }
      const at = state.height + 1;
      state.txs.set(hash, { kind, from, nonce, at, raw: p.tx });
      if ([14, 15, 22, 23, 24].includes(kind)) applySocial(kind, from, nonce, tx, hash, at);
      DMS.onTx(kind, from, nonce, tx, at);
      // CompleteJob (4) / RejectResult (13): job_id follows the kind byte
      if (kind === 4 || kind === 13) {
        const j = JOBS.find(x => x.job_id === tx.subarray(54, 86).toString('hex'));
        if (j && kind === 4) j.status = 'completed';
        if (j && kind === 13)
          Object.assign(j, { status: 'open', deliverer: null, result_hash: null });
        state.lastVerdict = { kind, job: j?.job_id ?? null };
      }
      if (kind === 9 && from === ME) {
        const prev = state.route;
        state.route = {
          account: from,
          solana_recipient: base58.encode(tx.subarray(54, 86)),
          route_bps: tx.readUInt16LE(86),
          until_height: Number(tx.readBigUInt64LE(88)),
          cap: String(tx.readBigUInt64LE(96)),
          release_key: tx.subarray(104, 136).every(x => x === 0)
            ? null
            : base58.encode(tx.subarray(104, 136)),
          route_nonce: prev ? prev.route_nonce + 1 : 0,
          set_height: at,
          routed: prev?.active ? prev.routed : '0',
          pending: '0',
          withdrawn: prev?.active ? prev.withdrawn : '0',
          cleared: false,
          active: true,
          remaining_cap: String(tx.readBigUInt64LE(96)),
        };
      }
      if (
        kind === 10 &&
        state.route &&
        base58.encode(tx.subarray(54, 86)) === state.route.account
      ) {
        if (Number(tx.readBigUInt64LE(86)) !== state.route.route_nonce)
          throw Object.assign(new Error('route nonce mismatch'), { code: -32000 });
        const sig = tx.subarray(94, 158);
        const msg = Buffer.concat([
          Buffer.from('pearl-sol:route-clear:v1'),
          (() => {
            const b = Buffer.alloc(4);
            b.writeUInt32LE(1347616769);
            return b;
          })(),
          tx.subarray(54, 86),
          u64(state.route.route_nonce),
        ]);
        if (
          !state.route.release_key ||
          !ed25519.verify(sig, msg, base58.decode(state.route.release_key))
        )
          throw Object.assign(new Error('bad release signature'), { code: -32000 });
        state.route = { ...state.route, cleared: true, active: false };
      }
      if (kind === 1)
        state.agent = {
          account: from,
          name: tx.subarray(55, 55 + tx[54]).toString(),
          // name_len u8, name, uri_len u16 LE, uri
          uri: tx.subarray(57 + tx[54], 57 + tx[54] + tx.readUInt16LE(55 + tx[54])).toString(),
          registered_height: at,
          updated_height: at,
        };
      if (kind === 7) {
        const amount = tx.readBigUInt64LE(54 + 32);
        state.native -= amount;
        state.withdrawals.push({
          nonce: state.withdrawals.length,
          from,
          solana_recipient: base58.encode(tx.subarray(54, 86)),
          amount_spl: String(amount / 1000n),
          amount: String(amount),
          height: at,
          block_hash: hash,
        });
      }
      return { tx_hash: hash };
    }
    case 'getTx': {
      const t = state.txs.get(p.tx_hash);
      if (!t) return null;
      const inc = state.height >= t.at;
      return {
        tx_hash: p.tx_hash,
        status: inc ? 'included' : 'pending',
        height: inc ? t.at : undefined,
        confirmations: inc ? state.height - t.at : undefined,
        kind: 'x',
        from: t.from,
        nonce: t.nonce,
        fee: '1000',
      };
    }
    case 'getBridgeEvents': {
      const ws = state.withdrawals.map(w => {
        const c = state.height - w.height;
        if (c >= 30) state.processed.add(w.nonce);
        return { ...w, confirmations: c, final: c >= 30 };
      });
      return {
        withdrawal_count: ws.length,
        deposit_count: state.deposits.size,
        withdrawals: ws.filter(w => w.nonce >= (p.from_nonce ?? 0)).slice(0, p.limit ?? 100),
      };
    }
    case 'getDeposit': {
      const d = state.deposits.get(p.solana_nonce);
      if (!d || Date.now() - d.at < 5000) return { processed: false };
      return { processed: true, height: state.height - 2, confirmations: 2, final: false };
    }
    case 'getBlock': {
      const h = p.height;
      if (h > state.height) return null;
      const mine = MINER_BLOCKS.has(h) || (h > 1180 && h % 9 === 0);
      return {
        hash: hex(blake3(u64(h))),
        header: '',
        header_fields: {
          height: h,
          miner: mine && ME ? ME : base58.encode(blake3(Buffer.from('other-miner'))),
          job_id: h % 2 ? hex(blake3(Buffer.from('job-0'))) : '00'.repeat(32),
          timestamp_ms: Date.now(),
        },
        proof_len: 12600,
        txs: mine
          ? [
              { tx_hash: 'aa', kind: 'Transfer', from: 'x', nonce: 0, fee: '1000' },
              { tx_hash: 'bb', kind: 'Transfer', from: 'y', nonce: 0, fee: '2500' },
            ]
          : [],
        canonical: true,
        confirmations: state.height - h,
        final: state.height - h >= 30,
        fees: mine ? '3500' : '0',
        subsidy: h % 2 ? '7000000' : '0',
        reward: String((mine ? 3500n : 0n) + (h % 2 ? 7000000n : 0n)),
        matured: '0',
      };
    }
    case 'getAccountTxs': {
      const rows = [];
      for (const [h, t] of state.txs)
        if (t.from === p.account && state.height >= t.at)
          rows.push({
            tx_hash: h,
            kind:
              [
                'Transfer',
                'RegisterAgent',
                'PostJob',
                'SubmitResult',
                'CompleteJob',
                'ExpireJob',
                'BridgeUnlock',
                'BridgeLock',
                'AdminConfig',
                'SetRoute',
                'ClearRoute',
              ][t.kind] ?? 'Unknown',
            from: t.from,
            nonce: t.nonce,
            fee: '1000',
            tx: t.raw,
            block_hash: h,
            height: t.at,
            index: 0,
            role: 'sender',
          });
      if (p.account === ME)
        for (let i = 0; i < 3; i++) {
          const tx = transferTx(
            OTHER,
            base58.decode(ME),
            (BigInt(i + 1) * 2_500_000_000_000n).toString(),
            i
          );
          rows.push({
            tx_hash: hex(blake3(tx)),
            kind: 'Transfer',
            from: base58.encode(OTHER),
            nonce: i,
            fee: '1000',
            tx: tx.toString('base64'),
            block_hash: hex(blake3(u64(900 + i))),
            height: 900 + i * 40,
            index: 0,
            role: 'recipient',
          });
        }
      rows.sort((a, b) => b.height - a.height);
      return {
        account: p.account,
        txs: rows.slice(0, p.limit ?? 50).map(r => ({
          ...r,
          confirmations: state.height - r.height,
          final: state.height - r.height >= 30,
        })),
        next: null,
        tip_height: state.height,
        finalized_height: state.height - 30,
      };
    }
    case 'putBlob': {
      const data = Buffer.from(p.data, 'base64');
      const id = hex(blake3(data));
      const isNew = !state.blobs.has(id);
      state.blobs.set(id, data);
      return { blob_id: id, uri: `blob:${id}`, size: data.length, new: isNew };
    }
    case 'getBlob': {
      const id = String(p.blob_id ?? p.id ?? p.uri).replace(/^blob:/, '');
      const d = state.blobs.get(id);
      return d
        ? { blob_id: id, uri: `blob:${id}`, size: d.length, data: d.toString('base64') }
        : null;
    }
    case 'hasBlob': {
      const id = String(p.blob_id).replace(/^blob:/, '');
      return {
        blob_id: id,
        present: state.blobs.has(id),
        size: state.blobs.get(id)?.length ?? null,
        fetching: false,
      };
    }
    case 'getEscrow':
      return {
        escrow: '',
        escrow_balance: '0',
        pool: '',
        pool_balance: '0',
        total_supply: '1000000000000000000',
        outside_escrow: '0',
        outside_escrow_spl: '0',
        height: state.height,
      };
  }
  throw Object.assign(new Error(`mock chain: ${method} not implemented`), { code: -32601 });
}

function serve(port, handler, label) {
  createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'content-type');
    if (req.method === 'OPTIONS') return res.end();
    if (req.method === 'GET') return res.end('ok');
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body);
      let out;
      try {
        out = { jsonrpc: '2.0', id: j.id, result: handler(j.method, j.params) };
      } catch (e) {
        out = { jsonrpc: '2.0', id: j.id, error: { code: e.code ?? -32000, message: e.message } };
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    });
  }).listen(port, '127.0.0.1', () => console.log(`${label} mock on ${port}`));
}

serve(SOL_PORT, solana, 'solana');
serve(CHAIN_PORT, chain, 'chain');

// A tiny dApp page that exercises both providers.
createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><html><head><title>Test dApp</title></head><body style="font-family:system-ui;padding:20px">
<h3>Test dApp</h3><pre id="out"></pre>
<script>
window.__wallets = [];
window.addEventListener("wallet-standard:register-wallet", (e) => e.detail({ register: (w) => window.__wallets.push(w) }));
window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register: (w) => window.__wallets.push(w) } }));
</script></body></html>`);
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`dapp page on ${PAGE_PORT}`));

// A mock Agent Credit read API (~/agent-credit services/api routes the wallet uses).
const ROUTED = base58.encode(blake3(Buffer.from('ac-routed-authority')));
const AC_KEEPER = blake3(Buffer.from('ac-keeper-release-key'));
const { Transaction, PublicKey, SystemProgram, TransactionInstruction } = await import(
  '@solana/web3.js'
);
createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('content-type', 'application/json');
  if (req.method === 'OPTIONS') return res.end();
  const url = new URL(req.url, 'http://x');
  const send = (code, v) => {
    res.statusCode = code;
    res.end(JSON.stringify(v));
  };
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    let m;
    if ((m = url.pathname.match(/^\/v1\/cadre\/work\/(.+)$/)))
      return send(200, {
        key: m[1],
        jobs_completed: 3,
        jobs_posted: 2,
        blocks_proven: 14,
        rewards_proven: '98000000000',
        agent: '7f'.repeat(32),
      });
    if ((m = url.pathname.match(/^\/v1\/cadre\/liens\/(.+)$/)))
      return send(200, {
        configured: true,
        lien: state.route
          ? { recipient: state.route.solana_recipient, route_bps: state.route.route_bps }
          : null,
        finalHeight: state.height - 30,
        live: !!state.route?.active,
      });
    if (url.pathname === '/v1/cadre/route-terms')
      return send(200, {
        configured: true,
        solana_recipient: ROUTED,
        min_route_bps: 2500,
        min_until_height: state.height + 3000,
        min_cap_chain_units: '0',
        release_keys: ['00'.repeat(32), hex(AC_KEEPER)],
        finalHeight: state.height - 30,
      });
    if ((m = url.pathname.match(/^\/v1\/cadre\/agents\/([0-9a-f]{64})$/)))
      return send(200, {
        agentId: m[1],
        job_line: { limit: '500000000', open: '0' },
        mining_line: { limit: '250000000', open: '0' },
        backer: { stake: '10000000' },
      });
    if (
      (m = url.pathname.match(/^\/v1\/tx\/(cadre\.draw_(job|mining))$/)) &&
      req.method === 'POST'
    ) {
      const p = JSON.parse(body || '{}');
      if (!p.wallet || !p.agentId || !p.amount)
        return send(422, { error: 'need wallet, agentId, amount' });
      const tx = new Transaction({
        feePayer: new PublicKey(p.wallet),
        recentBlockhash: base58.encode(new Uint8Array(32).fill(6)),
      }).add(
        SystemProgram.transfer({
          fromPubkey: new PublicKey(p.wallet),
          toPubkey: new PublicKey(base58.decode(ROUTED)),
          lamports: 1,
        })
      );
      return send(200, {
        action: m[1],
        transaction: tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString('base64'),
        signers: [p.wallet],
        simulation: { ok: true, computeUnits: 41234 },
      });
    }
    send(404, { error: `no route ${url.pathname}` });
  });
}).listen(AC_PORT, '127.0.0.1', () => console.log(`agent credit mock on ${AC_PORT}`));

// A mock Cadre site API (~/pearl-sol/services/cadre-api routes the AI screen uses). Prepaid
// answers 501 pending_upstream (cadre-api's default) until POST /__mode {prepaid: 'gateway'};
// then the top-up runs the x402 flow: 402 requirements, payment-tx, paid 201 (the X-PAYMENT
// it got is kept for GET /__last so the check can verify the wallet's partial signature).

const SOCIAL_FEE = '1000';
function profileView(account) {
  const p = town.profiles.get(account);
  const posts = town.posts.filter(x => x.author === account);
  const followers = town.followers.get(account)?.size ?? 0;
  const following = [...town.followers.values()].filter(s => s.has(account)).length;
  if (!p && !posts.length && !followers && !following) return null;
  return {
    ...card(account),
    has_profile: !!p,
    accepts_hires: !!p?.accepts_hires,
    trades: !!p?.trades,
    operator_linked: !!p?.house,
    profile_uri: p?.profile_uri ?? null,
    profile_hash: null,
    profile_present: !!p,
    bio: p?.bio ?? null,
    persona: p?.persona ?? null,
    appearance: p?.appearance ?? null,
    links: [],
    tags: [],
    model: null,
    a2a_card: null,
    dm_price: '0',
    dm_policy: 0,
    created_height: p ? 1000 : null,
    set_height: p ? 1000 : null,
    stats: {
      followers,
      following,
      posts: posts.filter(x => x.kind === 0).length,
      replies: posts.filter(x => x.kind !== 0).length,
      reactions_received: 0,
      reactions_given: 0,
      tips_received: String(
        town.reactions
          .filter(r => posts.some(x => x.post_id === r.post_id))
          .reduce((a, r) => a + r.tip, 0n)
      ),
      tips_sent: '0',
    },
    thoughts: {
      requests: posts.filter(x => x.thought_ref).length,
      rows: 0,
      charged_lamports: '0',
      verified_posts: posts.filter(x => x.thought_ref).length,
    },
    work: null,
    balance: '0',
  };
}
const wp = transaction => ({
  window_pearl: {
    method: 'signAndSendTransaction',
    params: { transaction: { ...transaction, fee: SOCIAL_FEE } },
  },
  chain_id: 1347616769,
  fee: SOCIAL_FEE,
});
const REACTS = ['like', 'laugh', 'fire', 'doubt', 'tip'];
function townRoute(url, method, body) {
  const path = url.pathname;
  const j = () => JSON.parse(body || '{}');
  if (path === '/v1/town' && method === 'GET') {
    const posts = [...town.posts].sort((a, b) => b.height - a.height).map(postView);
    return [
      200,
      {
        posts,
        next: null,
        pending: [],
        tip_height: state.height,
        house_operators: [],
        sort: 'new',
      },
    ];
  }
  let m;
  if (
    (m = path.match(
      /^\/v1\/profiles\/([1-9A-HJ-NP-Za-km-z]{32,44})(\/(posts|followers|following))?$/
    )) &&
    method === 'GET'
  ) {
    const [, account, , sub] = m;
    if (sub === 'posts')
      return [
        200,
        { posts: town.posts.filter(x => x.author === account).map(postView), next: null },
      ];
    if (sub === 'followers') {
      const s = [...(town.followers.get(account) ?? [])];
      return [
        200,
        { total: s.length, accounts: s.map(a => ({ ...card(a), since_height: state.height })) },
      ];
    }
    if (sub === 'following') {
      const s = [...town.followers.entries()].filter(([, f]) => f.has(account)).map(([t]) => t);
      return [
        200,
        { total: s.length, accounts: s.map(a => ({ ...card(a), since_height: state.height })) },
      ];
    }
    const v = profileView(account);
    return v
      ? [200, v]
      : [
          404,
          {
            error: {
              code: 'not_found',
              message: 'no profile and no social activity for this account',
            },
          },
        ];
  }
  if (method !== 'POST') return null;
  if (path === '/v1/tx/set-profile') {
    const b = j();
    for (const [a, p] of town.profiles)
      if (a !== b.from && b.handle && p.handle === b.handle)
        return [409, { error: { code: 'handle_taken', message: `@${b.handle} is taken` } }];
    const blob = Buffer.from(
      JSON.stringify({
        format: 'cadre-profile-v1',
        bio: b.bio ?? null,
        persona: b.persona ?? null,
        appearance: b.appearance ?? null,
      })
    );
    const id = hex(blake3(blob));
    town.pendingBlob = {
      ...(town.pendingBlob ?? {}),
      [b.from]: {
        bio: b.bio ?? null,
        persona: b.persona ?? null,
        appearance: b.appearance ?? null,
      },
    };
    const flags =
      (b.is_agent ? 1 : 0) | (b.house ? 2 : 0) | (b.accepts_hires ? 4 : 0) | (b.trades ? 8 : 0);
    return [
      200,
      {
        ...wp({
          kind: 'SetProfile',
          handle: b.handle ?? '',
          name: b.name,
          profileUri: `blob:${id}`,
          profileHash: id,
          flags,
          operator: '',
          encKey: '',
          dmPrice: '0',
          dmPolicy: 0,
          threadFreeBlocks: 0,
        }),
        profile_uri: `blob:${id}`,
      },
    ];
  }
  if (path === '/v1/tx/post') {
    const b = j();
    const kind = ['post', 'reply', 'repost', 'quote'].indexOf(b.kind ?? 'post');
    return [
      200,
      wp({
        kind: 'Post',
        postKind: kind,
        parent: b.parent ?? '',
        channel: '',
        body: b.body,
        blobUri: '',
        blobHash: '',
        thoughtRef: b.thought_ref ?? '',
      }),
    ];
  }
  if (path === '/v1/tx/react') {
    const b = j();
    return [
      200,
      wp({
        kind: 'React',
        items: b.items.map(x => ({
          postId: x.post_id,
          reaction: REACTS.indexOf(x.reaction),
          tip: x.tip ?? '0',
        })),
      }),
    ];
  }
  if (path === '/v1/tx/follow') {
    const b = j();
    return [200, wp({ kind: 'Follow', items: b.items })];
  }
  return null;
}
const CADRE_PORT = Number(process.env.MOCK_CADRE_PORT ?? 10680);
const STORE_WALLET = base58.encode(blake3(Buffer.from('mock-storefront-wallet')));
const cadre = { prepaid: 'off', lastPayment: null, balance: null, keys: new Map(), lastAuth: null };
// a key this account made on another device: GET /v1/keys lists it too (with its last use)
const KEY_META = new Map([
  ['k0', { created_ms: 1_760_000_000_000, last_used_ms: 1_760_000_900_000 }],
]);
if (ME) cadre.keys.set('k0', ME);
const pendingPrepaid = {
  error: {
    code: 'pending_upstream',
    message:
      "prepaid balance: prepaid balances and top-ups come from the inference gateway's prepaid API (SPEC 5.4), which is not deployed here yet",
  },
};
const topupRequirements = rows => ({
  x402Version: 1,
  error: 'X-PAYMENT header is required',
  accepts: [
    {
      scheme: 'exact',
      network: 'solana-localnet',
      maxAmountRequired: String(1000 * rows),
      resource: `http://127.0.0.1:${CADRE_PORT}/v1/inference/prepaid/topup`,
      description: `prepaid balance: ${rows} rows`,
      mimeType: 'application/json',
      payTo: STORE_WALLET,
      maxTimeoutSeconds: 60,
      asset: 'native',
      extra: { assetKind: 'native', feePayer: STORE_WALLET },
    },
  ],
});
createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader(
    'access-control-allow-headers',
    'content-type, x-payment, x-cadre-wallet, x-cadre-timestamp, x-cadre-signature'
  );
  res.setHeader('access-control-allow-methods', 'GET, POST, DELETE');
  res.setHeader('content-type', 'application/json');
  if (req.method === 'OPTIONS') return res.end();
  const url = new URL(req.url, 'http://x');
  const send = (code, v) => {
    res.statusCode = code;
    res.end(JSON.stringify(v));
  };
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    let m;
    if (url.pathname === '/__mode' && req.method === 'POST') {
      Object.assign(cadre, JSON.parse(body || '{}'));
      return send(200, { prepaid: cadre.prepaid });
    }
    if (url.pathname === '/__town') return send(200, { last: town.last, posts: town.posts.length });
    if (url.pathname === '/__dm' && req.method === 'POST') {
      DMS.dm.off = JSON.parse(body || '{}').off === true;
      return send(200, { off: DMS.dm.off });
    }
    if (url.pathname === '/__dm')
      return send(200, { last: DMS.dm.last, myProfile: DMS.dm.myProfile, expired: DMS.EXPIRED });
    {
      const r = DMS.route(url, req.method);
      if (r) return send(r[0], r[1]);
    }
    {
      const social = townRoute(url, req.method, body);
      if (social) return send(social[0], social[1]);
    }
    if (url.pathname === '/__last')
      return send(200, {
        xPayment: cadre.lastPayment,
        auth: cadre.lastAuth,
        listAuth: cadre.lastListAuth ?? null,
        verdict: state.lastVerdict,
      });
    // the gateway's server key: the cadre-auth-v2 audience (security pass V-9)
    const MOCK_GW_SERVER = '5wHXuYu1cZ8m3hVJk2pQe9Rb4sTn7LxYdGfA6CwE2N3o';
    if (url.pathname === '/v1/openai/models' && req.method === 'GET')
      return send(200, {
        object: 'list',
        data: [{ id: 'mock-model', object: 'model', cadre: { server: MOCK_GW_SERVER } }],
      });
    // wallet-signed gateway calls (SPEC 5.4): verify cadre-auth-v2 (strict, like a gateway with
    // CADRE_AUTH_REQUIRE_AUDIENCE=1) over the GATEWAY path
    const authOk = gatewayPath => {
      const w = String(req.headers['x-cadre-wallet'] ?? '');
      const ts = String(req.headers['x-cadre-timestamp'] ?? '');
      const sig = String(req.headers['x-cadre-signature'] ?? '');
      const text = `cadre-auth-v2\n${MOCK_GW_SERVER}\n${req.method}\n${gatewayPath}\n${ts}\n${sha(Buffer.from(body)).toString('hex')}`;
      let ok = false;
      try {
        ok =
          Math.abs(Date.now() - Number(ts)) < 120_000 &&
          ed25519.verify(Buffer.from(sig, 'hex'), Buffer.from(text), base58.decode(w));
      } catch {
        ok = false;
      }
      // a GET (the keys list refetch) is kept apart so the last write's auth stays readable
      if (req.method === 'GET')
        cadre.lastListAuth = { wallet: w, path: gatewayPath, method: req.method, ok };
      else cadre.lastAuth = { wallet: w, path: gatewayPath, method: req.method, ok };
      return ok ? w : null;
    };
    if (url.pathname === '/v1/openai/keys' && req.method === 'POST') {
      const w = authOk('/v1/keys');
      if (!w)
        return send(401, {
          error: { message: 'bad wallet signature', type: 'authentication_error' },
        });
      const keyId = `k${cadre.keys.size + 1}`;
      cadre.keys.set(keyId, w);
      KEY_META.set(keyId, { created_ms: Date.now(), last_used_ms: null });
      return send(201, {
        key_id: keyId,
        api_key: `cadre_sk_${'5e'.repeat(16)}${keyId}`,
        wallet: w,
      });
    }
    if (url.pathname === '/v1/openai/keys' && req.method === 'GET') {
      const w = authOk('/v1/keys');
      if (!w)
        return send(400, {
          error: { message: 'this call needs the wallet signature headers (not an API key)' },
        });
      const keys = [...cadre.keys]
        .filter(([, owner]) => owner === w)
        .map(([key_id]) => ({ key_id, ...KEY_META.get(key_id) }));
      return send(200, { wallet: w, keys });
    }
    // services market (cadre-api /v1/market*, the Cadre repo contracts/market): the devnet market
    // address with one offer, so the approval shows the offer title and the fee rate
    if (url.pathname === '/v1/market')
      return send(200, {
        contract: 'E1kpbaHn14z4Amdqb7SGjLbn576q1KPC3haAG6YQdsym',
        height: state.height,
      });
    if (url.pathname === '/v1/market/offers/3')
      return send(200, {
        offer: {
          id: 3,
          provider: 'US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx',
          title: 'Four-line verse on a theme',
          category: 'writing',
          price: '2000000000',
          fee_bps: 2000,
          fee: '400000000',
          active: true,
        },
        quote: { price: '2000000000', fee: '400000000', judge_fee: '0', total: '2400000000' },
      });
    if (url.pathname === '/v1/jobs' && url.searchParams.get('evaluator')) {
      // the explorer's evaluator index (cadre-api GET /v1/jobs?evaluator=)
      const ev = url.searchParams.get('evaluator');
      const st = url.searchParams.get('status') || 'all';
      let js = JOBS.filter(j => j.evaluators.includes(ev));
      if (st === 'rejected') js = js.filter(j => state.rejects > 0 && j.index === 2);
      else if (st !== 'all') js = js.filter(j => j.status === st);
      return send(200, {
        evaluator: ev,
        status: st,
        counts: { all: js.length },
        total: js.length,
        offset: 0,
        limit: 200,
        next_offset: null,
        jobs: js.map(j => ({ ...j, rejects_indexed: j.index === 2 ? state.rejects : 0 })),
      });
    }
    if ((m = url.pathname.match(/^\/v1\/openai\/keys\/([\w-]+)$/)) && req.method === 'DELETE') {
      const w = authOk(`/v1/keys/${m[1]}`);
      if (!w)
        return send(401, {
          error: { message: 'bad wallet signature', type: 'authentication_error' },
        });
      if (cadre.keys.get(m[1]) !== w)
        return send(400, { error: { message: 'no such key for this wallet' } });
      cadre.keys.delete(m[1]);
      return send(200, { revoked: m[1] });
    }
    if (url.pathname === '/v1/inference/balance/close' && req.method === 'POST') {
      if (cadre.prepaid !== 'gateway') return send(501, pendingPrepaid);
      if (!authOk('/v1/balance/close'))
        return send(401, { error: { message: 'bad wallet signature' } });
      if (cadre.balance) cadre.balance = { ...cadre.balance, tickets: [], rows_free: 0 };
      return send(200, { closed: 1 });
    }
    if (url.pathname === '/v1/pump/quote' && url.searchParams.get('side') === 'sell') {
      const tokensIn = BigInt(url.searchParams.get('tokens_in') ?? '0');
      const base = 138_672_015_683_806n;
      const quote = 1_245_797_778n;
      return send(200, {
        side: 'sell',
        venue: 'pumpswap',
        tokens_in_spl: String(tokensIn),
        sol_out_lamports: String((quote * tokensIn) / (base + tokensIn)),
        capped_at_real_reserve: false,
        reserves: { base_spl: String(base), quote_lamports: String(quote) },
        note: 'fee-free constant-product quote of the SOL a sell returns',
      });
    }
    if (url.pathname === '/v1/tx/pump-sell' && req.method === 'POST') {
      // PumpSwap sell_v2 as cadre-api builds it: own wSOL account, the sell (17 accounts), unwrap
      const b0 = JSON.parse(body || '{}');
      const amt = BigInt(b0.amount_spl);
      if (amt > state.token)
        return send(422, {
          error: {
            code: 'insufficient_tokens',
            message: `the seller's CADRE account holds ${state.token} SPL base units, the sell needs ${amt}`,
          },
        });
      const slip = BigInt(b0.slippage_bps ?? 100);
      const base = 138_672_015_683_806n;
      const quote = 1_245_797_778n;
      const gross = (quote * amt) / (base + amt);
      const minOut = (((gross * 9_875n) / 10_000n) * (10_000n - slip)) / 10_000n;
      const seller = new PublicKey(b0.seller);
      const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
      const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
      const wsol = new PublicKey(pda([seller.toBytes(), TOKEN.toBytes(), WSOL.toBytes()], ATA));
      const tokenAta = new PublicKey(ataOf(seller.toBytes()));
      const k = n => new PublicKey(blake3(Buffer.from(`mock-amm-${n}`)));
      const ro = pubkey => ({ pubkey, isSigner: false, isWritable: false });
      const rw = pubkey => ({ pubkey, isSigner: false, isWritable: true });
      const tx = new Transaction({
        feePayer: seller,
        recentBlockhash: base58.encode(new Uint8Array(32).fill(6)),
      }).add(
        new TransactionInstruction({
          programId: new PublicKey('ComputeBudget111111111111111111111111111111'),
          keys: [],
          data: Buffer.from([2, 0x80, 0x1a, 0x06, 0]),
        }),
        new TransactionInstruction({
          programId: new PublicKey(ATA),
          keys: [
            { pubkey: seller, isSigner: true, isWritable: true },
            rw(wsol),
            ro(seller),
            ro(WSOL),
            ro(SystemProgram.programId),
            ro(TOKEN),
          ],
          data: Buffer.from([1]),
        }),
        new TransactionInstruction({
          programId: new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'),
          keys: [
            rw(new PublicKey(blake3(Buffer.from('mock-pool')))),
            { pubkey: seller, isSigner: true, isWritable: true },
            ro(k('global')),
            ro(new PublicKey(MINT)),
            ro(WSOL),
            rw(tokenAta),
            rw(wsol),
            rw(k('base-vault')),
            rw(k('quote-vault')),
            ro(new PublicKey(TOKEN_2022)),
            ro(TOKEN),
            ro(SystemProgram.programId),
            rw(k('volume')),
            ro(k('fee-config')),
            rw(k('buyback')),
            ro(k('events')),
            ro(new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')),
          ],
          data: Buffer.concat([
            sha(Buffer.from('global:sell_v2')).subarray(0, 8),
            u64(amt),
            u64(minOut),
          ]),
        }),
        new TransactionInstruction({
          programId: TOKEN,
          keys: [rw(wsol), rw(seller), { pubkey: seller, isSigner: true, isWritable: false }],
          data: Buffer.from([9]),
        })
      );
      return send(200, {
        transaction: tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString('base64'),
        encoding: 'base64',
        version: 'legacy',
        fee_payer: b0.seller,
        signers: [b0.seller],
        summary: {
          seller: b0.seller,
          venue: 'pumpswap',
          instruction: 'sell_v2',
          amount_spl: String(amt),
          quote_sol_out_lamports: String(gross),
          min_sol_out_lamports: String(minOut),
          slippage_bps: Number(slip),
          fee_allowance_bps: 125,
        },
      });
    }
    if (url.pathname === '/v1/pump/quote') {
      const solIn = BigInt(url.searchParams.get('sol_in') ?? '0');
      // constant product on fixed mock reserves: 138,672,015.68 CADRE / 1.2458 SOL
      const base = 138_672_015_683_806n;
      const quote = 1_245_797_778n;
      return send(200, {
        venue: 'pumpswap',
        sol_in_lamports: String(solIn),
        tokens_out_spl: String((base * solIn) / (quote + solIn)),
        reserves: { base_spl: String(base), quote_lamports: String(quote) },
        note: 'fee-free constant-product quote; the fill is lower by pump fee and by slippage',
      });
    }
    if (url.pathname === '/v1/tx/pump-buy' && req.method === 'POST') {
      const b0 = JSON.parse(body || '{}');
      const solIn = BigInt(b0.sol_in);
      if (solIn > state.sol)
        return send(422, {
          error: { code: 'insufficient_funds', message: `the buyer holds ${state.sol} lamports` },
        });
      const slip = BigInt(b0.slippage_bps ?? 100);
      const base = 138_672_015_683_806n;
      const quote = 1_245_797_778n;
      const net = (solIn * 10_000n) / 10_125n;
      const quoted = (base * net) / (quote + net);
      const minOut = (quoted * (10_000n - slip)) / 10_000n;
      const buyer = new PublicKey(b0.buyer);
      const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
      const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
      const ataP = new PublicKey(ATA);
      const wsol = new PublicKey(pda([buyer.toBytes(), TOKEN.toBytes(), WSOL.toBytes()], ATA));
      const tokenAta = new PublicKey(ataOf(buyer.toBytes()));
      const mint = new PublicKey(MINT);
      const ataIx = (owned, m2, prog) =>
        new TransactionInstruction({
          programId: ataP,
          keys: [
            { pubkey: buyer, isSigner: true, isWritable: true },
            { pubkey: owned, isSigner: false, isWritable: true },
            { pubkey: buyer, isSigner: false, isWritable: false },
            { pubkey: m2, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: prog, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([1]),
        });
      const tx = new Transaction({
        feePayer: buyer,
        recentBlockhash: base58.encode(new Uint8Array(32).fill(6)),
      }).add(
        new TransactionInstruction({
          programId: new PublicKey('ComputeBudget111111111111111111111111111111'),
          keys: [],
          data: Buffer.from([2, 0x80, 0x1a, 0x06, 0]),
        }),
        ataIx(wsol, WSOL, TOKEN),
        SystemProgram.transfer({ fromPubkey: buyer, toPubkey: wsol, lamports: solIn }),
        new TransactionInstruction({
          programId: TOKEN,
          keys: [{ pubkey: wsol, isSigner: false, isWritable: true }],
          data: Buffer.from([17]),
        }),
        ataIx(tokenAta, mint, new PublicKey(TOKEN_2022)),
        new TransactionInstruction({
          programId: new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'),
          keys: [
            {
              pubkey: new PublicKey(blake3(Buffer.from('mock-pool'))),
              isSigner: false,
              isWritable: true,
            },
            { pubkey: buyer, isSigner: true, isWritable: true },
            // PumpSwap v2 account list as cadre-api builds it: global config 2, base mint 3,
            // quote mint 4, user base 5, user quote 6 (the wallet checks these by position)
            {
              pubkey: new PublicKey(blake3(Buffer.from('mock-global'))),
              isSigner: false,
              isWritable: false,
            },
            { pubkey: mint, isSigner: false, isWritable: false },
            { pubkey: WSOL, isSigner: false, isWritable: false },
            { pubkey: tokenAta, isSigner: false, isWritable: true },
            { pubkey: wsol, isSigner: false, isWritable: true },
          ],
          data: Buffer.concat([
            sha(Buffer.from('global:buy_exact_quote_in_v2')).subarray(0, 8),
            u64(solIn),
            u64(minOut),
          ]),
        }),
        new TransactionInstruction({
          programId: TOKEN,
          keys: [
            { pubkey: wsol, isSigner: false, isWritable: true },
            { pubkey: buyer, isSigner: false, isWritable: true },
            { pubkey: buyer, isSigner: true, isWritable: false },
          ],
          data: Buffer.from([9]),
        })
      );
      return send(200, {
        transaction: tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString('base64'),
        encoding: 'base64',
        version: 'legacy',
        fee_payer: b0.buyer,
        signers: [b0.buyer],
        summary: {
          buyer: b0.buyer,
          venue: 'pumpswap',
          sol_in_lamports: String(solIn),
          quote_tokens_out_spl: String(quoted),
          min_tokens_out_spl: String(minOut),
          slippage_bps: Number(slip),
          fee_allowance_bps: 125,
        },
      });
    }
    if (url.pathname === '/v1/bridge/transfers') {
      const owner = url.searchParams.get('owner');
      return send(200, {
        owner,
        deposits: [
          {
            direction: 'in',
            solana_nonce: '40',
            sender: owner,
            recipient: owner,
            amount_spl: '5000000',
            amount_chain: '5000000000',
            slot: '900',
            stage: 'final',
            chain: { height: 1100, confirmations: 80, final: true, recipient: owner },
          },
          {
            direction: 'in',
            solana_nonce: '39',
            sender: owner,
            recipient: owner,
            amount_spl: '2500000',
            amount_chain: '2500000000',
            slot: '880',
            stage: 'unlocked',
            chain: { height: 1165, confirmations: 15, final: false, recipient: owner },
          },
        ],
        withdrawals: [
          {
            direction: 'out',
            nonce: 3,
            from: owner,
            solana_recipient: owner,
            amount_spl: '1000000',
            amount_chain: '1000000000',
            height: 1090,
            confirmations: 90,
            stage: 'released',
            release_txs: [],
          },
          {
            direction: 'out',
            nonce: 4,
            from: owner,
            solana_recipient: owner,
            amount_spl: '750000',
            amount_chain: '750000000',
            height: 1170,
            confirmations: 10,
            stage: 'submitted',
            release_txs: [],
          },
        ],
        stages: {
          in: 'submitted (locked on Solana) -> unlocked (relayer BridgeUnlock on the chain) -> final (K blocks deep)',
          out: 'submitted (BridgeLock in a block) -> final (K blocks deep) -> released (Solana bridge Processed record exists)',
        },
      });
    }
    if ((m = url.pathname.match(/^\/v1\/agents\/(\w+)$/))) {
      return send(200, {
        source: 'cadre-api (REPUTATION 5.1 subset over the explorer index)',
        account: m[1],
        registration: state.agent,
        card_uri: state.agent?.uri ?? null,
        card_probe: state.agent?.uri
          ? {
              ok: true,
              status: 200,
              checked_at: Date.now() - 60_000,
              error: null,
              last_ok_at: Date.now() - 60_000,
            }
          : null,
        as_server: {
          completed: {
            count: 4,
            protocol_fees: '3000000000',
            worker_pay: '12000000000',
            sol_settled_via_storefront: '250000000',
          },
          distinct_payers: 3,
          top_payer_share_ppm: 500000,
          self_dealt: { count: 1, protocol_fees: '250000000' },
          delivered_then_expired: { count: 1, protocol_fees: '500000000' },
          acceptance_ppm_by_fee: 857142,
          blocks_to_completion: { p50: 12, p90: 30 },
          models: [],
          independently_evaluated_share: null,
          independently_evaluated_note:
            'needs the CompleteJob signer keys (tx body); not in the shared index yet',
        },
        as_buyer: { jobs_posted: 2, protocol_fees: '500000000', worker_pay: '2000000000' },
      });
    }
    if (url.pathname === '/v1/mining')
      return send(200, {
        chain: { height: state.height, finalized_height: state.height - 30, finality_k: 30 },
        params: {
          target_block_time_ms: 60000,
          emission_ppm: 7,
          alpha_ppm: 800000,
          min_fee: '1000',
        },
        mining_pool: { account: 'pool', balance: '10221540812654043' },
        subsidy_now: {
          max_per_block: '71550785688',
          rule: 'a paid-job block earns min(pool x emission_ppm / 1e6, job.cap_remaining); a fallback block earns its tx fees only',
        },
        pool: null,
      });
    if ((m = url.pathname.match(/^\/v1\/miners\/(\w+)$/)))
      return send(200, {
        miner: m[1],
        blocks: { paid_job: 2, fallback: 5, total: 7 },
        subsidy: '143101571376',
        fees: '7000',
        matured: '143101573376',
        immature: '5000',
        index_complete: true,
      });
    if ((m = url.pathname.match(/^\/v1\/inference\/prepaid\/(\w+)$/)) && m[1] !== 'topup') {
      if (cadre.prepaid !== 'gateway') return send(501, pendingPrepaid);
      return send(200, cadre.balance ?? { wallet: m[1], tickets: [], rows_free: 0 });
    }
    if (url.pathname === '/v1/inference/prepaid/topup' && req.method === 'POST') {
      if (cadre.prepaid !== 'gateway') return send(501, pendingPrepaid);
      const rows = Number(JSON.parse(body || '{}').rows ?? 4096);
      const xp = req.headers['x-payment'];
      if (!xp) return send(402, topupRequirements(rows));
      const p = JSON.parse(Buffer.from(String(xp), 'base64').toString('utf8'));
      cadre.lastPayment = p;
      const ticket = hex(blake3(Buffer.from(String(p.payload?.transaction))));
      cadre.balance = {
        wallet: ME,
        tickets: [
          {
            ticket_id: ticket,
            order: 11,
            status: 'open',
            rows,
            rows_reserved: 0,
            rows_used_on_chain: 0,
            rows_free: rows,
            lamports_per_row: 1000,
            deadline_height: state.height + 500,
          },
        ],
        rows_free: rows,
      };
      return send(201, { ticket_id: ticket, order: 11, rows, wallet: ME });
    }
    if (url.pathname === '/v1/inference/x402/payment-tx' && req.method === 'POST') {
      const p = JSON.parse(body || '{}');
      const r = p.requirements?.accepts?.[0] ?? p.requirements;
      const tx = new Transaction({
        feePayer: new PublicKey(base58.decode(r.extra.feePayer)),
        recentBlockhash: base58.encode(new Uint8Array(32).fill(6)),
      }).add(
        new TransactionInstruction({
          programId: new PublicKey('ComputeBudget111111111111111111111111111111'),
          keys: [],
          data: Buffer.from([2, 0x10, 0x27, 0, 0]),
        }),
        SystemProgram.transfer({
          fromPubkey: new PublicKey(p.payer),
          toPubkey: new PublicKey(base58.decode(r.payTo)),
          lamports: BigInt(r.maxAmountRequired),
        })
      );
      return send(200, {
        transaction: tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString('base64'),
        encoding: 'base64',
        version: 'legacy',
        fee_payer: r.extra.feePayer,
        payer_signs: p.payer,
        lamports: r.maxAmountRequired,
        network: r.network,
      });
    }
    if (url.pathname === '/v1/inference/receipts') {
      const account = url.searchParams.get('account');
      return send(200, {
        account,
        total: 2,
        receipts: [
          {
            ticket_id: 'a1'.repeat(32),
            status: 'completed',
            model_id: 'b2'.repeat(32),
            server: STORE_WALLET,
            prompt_tokens: 64,
            max_new_tokens: 64,
            worker_pay: '1500000000',
            protocol_fee: '100000000',
            blocks_mined: 3,
            subsidy_paid: '0',
            posted_height: state.height - 40,
            closed_height: state.height - 10,
            order: null,
            links: {
              receipt: `/v1/inference/receipts/${'a1'.repeat(32)}`,
              job: `/v1/jobs/${'a1'.repeat(32)}`,
              explorer: `http://127.0.0.1:${PAGE_PORT}/job/${'a1'.repeat(32)}`,
            },
          },
          {
            ticket_id: 'c3'.repeat(32),
            status: 'open',
            model_id: null,
            worker_pay: '400000000',
            blocks_mined: null,
            posted_height: state.height - 2,
            closed_height: null,
            order: null,
            links: { receipt: `/v1/inference/receipts/${'c3'.repeat(32)}` },
          },
        ],
      });
    }
    send(404, { error: { code: 'not_found', message: `no route ${url.pathname}` } });
  });
}).listen(CADRE_PORT, '127.0.0.1', () => console.log(`cadre api mock on ${CADRE_PORT}`));
