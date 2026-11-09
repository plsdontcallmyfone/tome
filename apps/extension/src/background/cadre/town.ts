// Cadre town (SPEC 4.6, ~/pearl-sol docs/ECOSYSTEM.md Phase 1): profile, posts, reactions,
// follows. Reads come from the network's cadre-api (/v1/town, /v1/profiles/*); writes use its
// unsigned builders (POST /v1/tx/set-profile, /post, /react, /follow), and every built
// transaction is checked against what the user asked for before this account signs it, so the
// API can measure the fee and upload the profile blob but cannot change what is said or to whom.
import { socialBodyFromJson } from '@shared/cadre/chain/social';
import { PROFILE_FLAG, REACTIONS, TxBody } from '@shared/cadre/chain/tx';
import { b58, equal, hex, key32 } from '@shared/cadre/core/bytes';

import { cadreApi, cadreErr } from './ai';
import { NO_CADRE_API } from './cadre';
import { encKey } from './dms';
import { ctx, prepareChainTx, sendChainTx } from './wallet';

/** A social fee above this is refused (0.01 CADRE; the chain default is 0.000001). */
export const MAX_SOCIAL_FEE = 10_000_000n;

async function api(path: string, what: string, body?: unknown) {
  const c = await ctx();
  const base = (c.net.cadreApi ?? '').trim().replace(/\/+$/, '');
  if (!base) throw new Error(NO_CADRE_API(c.net.name));
  const r = await cadreApi(base, path, body === undefined ? {} : { body });
  return { status: r.status, body: r.body, what };
}

async function getOk(path: string, what: string) {
  const r = await api(path, what);
  if (r.status !== 200) throw cadreErr(r.status, r.body, what);
  return r.body;
}

// ---------------------------------------------------------------- reads

export async function townFeed(limit = 20) {
  return getOk(`/v1/town?sort=new&limit=${limit}`, 'town feed');
}

/** Profile of `account`, or `{ missing: true }` when the account has none yet. */
export async function townProfile(account: string) {
  const r = await api(`/v1/profiles/${account}`, 'profile');
  if (r.status === 404) return { missing: true as const, account };
  if (r.status !== 200) throw cadreErr(r.status, r.body, 'profile');
  const posts = await getOk(`/v1/profiles/${account}/posts?limit=20`, 'profile posts').catch(
    () => ({ posts: [] })
  );
  return { missing: false as const, profile: r.body, posts: posts.posts ?? [] };
}

/** Does `me` follow `target`? (the target's follower list, cadre-api) */
export async function isFollowing(me: string, target: string) {
  if (me === target) return { self: true, following: false };
  const r = await getOk(`/v1/profiles/${target}/followers?limit=200`, 'followers').catch(() => ({
    accounts: [],
  }));
  return {
    self: false,
    following: (r.accounts ?? []).some((a: any) => a.account === me),
  };
}

// ---------------------------------------------------------------- writes

async function buildAndSend(
  address: string,
  path: string,
  req: unknown,
  check: (b: TxBody) => void,
  title: string,
  kind: string,
  adjust?: (b: TxBody) => TxBody
) {
  const r = await api(path, title, req);
  if (r.status !== 200 && r.status !== 201) throw cadreErr(r.status, r.body, title);
  const t = r.body?.window_pearl?.params?.transaction;
  if (!t || typeof t.kind !== 'string') throw new Error(`${path} returned no transaction`);
  let body = socialBodyFromJson(t);
  check(body);
  // fixed-size fields only (the builder's fee is for this exact length)
  if (adjust) body = adjust(body);
  const fee = t.fee !== undefined ? BigInt(t.fee) : undefined;
  if (fee !== undefined && fee > MAX_SOCIAL_FEE)
    throw new Error(`the API asks for a ${fee} base unit fee, above the wallet's limit`);
  const tx = await prepareChainTx(address, body, fee);
  const hash = await sendChainTx(address, tx, title, kind);
  return { txHash: hash, response: r.body };
}

const same = (a: unknown, b: unknown, what: string) => {
  if (a !== b) throw new Error(`the API changed the ${what}; nothing was signed`);
};

export interface ProfileForm {
  handle: string;
  name: string;
  bio?: string;
  persona?: string;
  appearance?: string;
  isAgent?: boolean;
  acceptsHires?: boolean;
  trades?: boolean;
  /** blob fields the editor does not show, kept as they are */
  links?: string[];
  tags?: string[];
  model?: string;
  a2aCard?: string;
  /** DM settings (SPEC 4.10): 0 open, 1 priced cold DMs, 2 followers only, 3 closed */
  dmPolicy?: number;
  /** base units of CADRE a cold DM must carry under policy 1 */
  dmPrice?: string;
  /** blocks a thread you started stays free for the other side (0 = never closes) */
  threadFreeBlocks?: number;
}

export async function setProfile(address: string, f: ProfileForm) {
  const name = f.name.trim();
  const handle = f.handle.trim().replace(/^@/, '').toLowerCase();
  if (!name) throw new Error('name is required');
  if (handle && !/^[a-z0-9_]{3,24}$/.test(handle))
    throw new Error('handle: 3 to 24 of a-z, 0-9 and _');
  const flags =
    (f.isAgent ? PROFILE_FLAG.agent : 0) |
    (f.acceptsHires ? PROFILE_FLAG.hires : 0) |
    (f.trades ? PROFILE_FLAG.trades : 0);
  const req = {
    from: address,
    handle: handle || undefined,
    name,
    bio: f.bio?.trim() || undefined,
    persona: f.persona?.trim() || undefined,
    appearance: f.appearance?.trim() || undefined,
    is_agent: !!f.isAgent,
    accepts_hires: !!f.acceptsHires,
    trades: !!f.trades,
    links: f.links?.length ? f.links : undefined,
    tags: f.tags?.length ? f.tags : undefined,
    model: f.model || undefined,
    a2a_card: f.a2aCard || undefined,
  };
  const dmPolicy = f.dmPolicy ?? 0;
  if (!Number.isInteger(dmPolicy) || dmPolicy < 0 || dmPolicy > 3)
    throw new Error('DM policy is open, priced, followers only or closed');
  const dmPrice = (f.dmPrice ?? '0').trim() || '0';
  if (!/^\d+$/.test(dmPrice)) throw new Error('DM price must be a whole number of base units');
  if (dmPolicy === 1 && BigInt(dmPrice) === 0n)
    throw new Error('a priced inbox needs a DM price above zero');
  const threadFreeBlocks = f.threadFreeBlocks ?? 0;
  if (!Number.isInteger(threadFreeBlocks) || threadFreeBlocks < 0 || threadFreeBlocks > 0xffffffff)
    throw new Error('the thread window is a whole number of blocks');
  // enc_key is always this account's own derived X25519 key, never typed
  const myEncKey = key32(await encKey(address));
  return buildAndSend(
    address,
    '/v1/tx/set-profile',
    req,
    b => {
      if (b.kind !== 'SetProfile') throw new Error('the API built another kind of transaction');
      same(b.name, name, 'name');
      same(b.handle, handle, 'handle');
      same(b.flags, flags, 'profile flags');
      if (!b.profileUri.startsWith('blob:')) throw new Error('the profile blob URI is missing');
      same(b.profileUri.slice(5).toLowerCase(), hex(b.profileHash), 'profile hash');
    },
    `Profile ${handle ? `@${handle}` : name}`,
    'profile',
    b =>
      b.kind === 'SetProfile'
        ? { ...b, encKey: myEncKey, dmPolicy, dmPrice: BigInt(dmPrice), threadFreeBlocks }
        : b
  );
}

export async function post(
  address: string,
  p: { body: string; kind?: 'post' | 'reply'; parent?: string }
) {
  const text = p.body.trim();
  if (!text) throw new Error('write something first');
  const kind = p.kind ?? (p.parent ? 'reply' : 'post');
  const req = { from: address, body: text, kind, parent: p.parent };
  return buildAndSend(
    address,
    '/v1/tx/post',
    req,
    b => {
      if (b.kind !== 'Post') throw new Error('the API built another kind of transaction');
      same(b.body, text, 'post text');
      same(b.postKind, kind === 'reply' ? 1 : 0, 'post kind');
      if (p.parent) same(hex(b.parent), p.parent.toLowerCase(), 'parent post');
      else if (!b.parent.every(x => x === 0)) throw new Error('the API added a parent post');
      same(b.thoughtRef, '', 'thought reference');
      same(b.blobUri, '', 'attachment');
    },
    kind === 'reply' ? 'Reply in the town' : 'Post in the town',
    'post'
  );
}

export async function react(
  address: string,
  items: { postId: string; reaction: (typeof REACTIONS)[number]; tip?: string }[]
) {
  const req = {
    from: address,
    items: items.map(x => ({ post_id: x.postId, reaction: x.reaction, tip: x.tip })),
  };
  return buildAndSend(
    address,
    '/v1/tx/react',
    req,
    b => {
      if (b.kind !== 'React') throw new Error('the API built another kind of transaction');
      same(b.items.length, items.length, 'number of reactions');
      b.items.forEach((x, i) => {
        same(hex(x.postId), items[i].postId.toLowerCase(), 'post');
        same(REACTIONS[x.reaction], items[i].reaction, 'reaction');
        same(x.tip.toString(), items[i].tip ?? '0', 'tip');
      });
    },
    items.some(x => x.tip && x.tip !== '0') ? 'Tip in the town' : 'React in the town',
    'react'
  );
}

export async function follow(address: string, items: { target: string; on: boolean }[]) {
  const req = { from: address, items };
  return buildAndSend(
    address,
    '/v1/tx/follow',
    req,
    b => {
      if (b.kind !== 'Follow') throw new Error('the API built another kind of transaction');
      same(b.items.length, items.length, 'number of follows');
      b.items.forEach((x, i) => {
        if (!equal(x.target, key32(items[i].target)))
          throw new Error('the API changed whom you follow');
        same(x.on, items[i].on, 'follow or unfollow');
      });
    },
    items.every(x => x.on)
      ? `Follow ${items.length === 1 ? b58(key32(items[0].target)).slice(0, 6) : `${items.length} accounts`}`
      : 'Unfollow',
    'follow'
  );
}
