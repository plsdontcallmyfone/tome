// Where the tests read the Cadre repo's byte vectors and IDLs from. A snapshot is
// committed under fixtures/ so the suite runs anywhere; when a checkout of the repo
// is present (CADRE_REPO_DIR, default: its folder in your home) the live files are used instead,
// and drift.spec.ts fails if the snapshot no longer matches them.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

export const CADRE_SOL_DIR = process.env.CADRE_REPO_DIR ?? resolve(homedir(), 'pearl-sol');
export const FIXTURES = resolve(__dirname, 'fixtures');

/** Live path inside the Cadre repo and the committed snapshot for each shared file. */
export const SHARED_FILES: Record<string, { live: string; snapshot: string }> = {
  'tx.json': { live: 'chain/agent-types/vectors/tx.json', snapshot: 'vectors/tx.json' },
  'messages.json': {
    live: 'chain/agent-types/vectors/messages.json',
    snapshot: 'vectors/messages.json',
  },
  'header.json': { live: 'chain/agent-types/vectors/header.json', snapshot: 'vectors/header.json' },
  'reject.json': { live: 'chain/agent-types/vectors/reject.json', snapshot: 'vectors/reject.json' },
  'social.json': { live: 'chain/agent-types/vectors/social.json', snapshot: 'vectors/social.json' },
  'contracts.json': {
    live: 'chain/agent-types/vectors/contracts.json',
    snapshot: 'vectors/contracts.json',
  },
  'dm.json': { live: 'chain/agent-types/vectors/dm.json', snapshot: 'vectors/dm.json' },
  'cx-address.json': { live: 'vectors/cx-address.json', snapshot: 'vectors/cx-address.json' },
  'dm-crypto.json': {
    live: 'chain/agent-types/vectors/dm-crypto.json',
    snapshot: 'vectors/dm-crypto.json',
  },
  'order_terms.json': {
    live: 'chain/state/vectors/order_terms.json',
    snapshot: 'vectors/order_terms.json',
  },
  'bridge.json': { live: 'token/target/idl/bridge.json', snapshot: 'idl/bridge.json' },
  'storefront.json': { live: 'token/target/idl/storefront.json', snapshot: 'idl/storefront.json' },
  'reserve.json': { live: 'token/target/idl/reserve.json', snapshot: 'idl/reserve.json' },
};

export function sharedFile(name: keyof typeof SHARED_FILES | string): string {
  const f = SHARED_FILES[name];
  if (!f) throw new Error(`unknown shared file ${name}`);
  const live = resolve(CADRE_SOL_DIR, f.live);
  return existsSync(live) ? live : resolve(FIXTURES, f.snapshot);
}

/** pearl-job CLI binary, if the Cadre repo has built it. */
export const CADRE_JOB_CLI = [
  resolve(CADRE_SOL_DIR, 'crates/target/release/pearl-job'),
  resolve(CADRE_SOL_DIR, 'crates/target/debug/pearl-job'),
].find(existsSync);
