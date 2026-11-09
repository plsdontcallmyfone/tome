// Solana operations for the selected account: balance, SOL sends, activity.
import { hex, isSolanaAddress } from '@shared/tome/core/bytes';
import { SolanaRpc } from '@shared/tome/solana/rpc';
import { type Instruction, SYSTEM_PROGRAM, buildSigned, meta, pk } from '@shared/tome/solana/tx';
import type { ActivityItem, Balances } from '@shared/tome/types';

import { seedFor } from './keyring';
import { activeNetwork, getLocal, setLocal } from './store';

const rid = () => hex(crypto.getRandomValues(new Uint8Array(8)));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function ctx() {
  const net = await activeNetwork();
  return { net, sol: new SolanaRpc(net.solanaRpc) };
}
type Ctx = Awaited<ReturnType<typeof ctx>>;

// ---------------------------------------------------------------- activity

export async function recordActivity(a: Omit<ActivityItem, 'id' | 'at'> & { id?: string }) {
  const list = (await getLocal('activity')) ?? [];
  const item: ActivityItem = { id: a.id ?? rid(), at: Date.now(), ...a };
  list.unshift(item);
  await setLocal({ activity: list.slice(0, 300) });
  return item;
}
async function patchActivity(ref: string, patch: Partial<ActivityItem>) {
  const list = (await getLocal('activity')) ?? [];
  const it = list.find(x => x.ref === ref);
  if (!it) return;
  Object.assign(it, patch);
  await setLocal({ activity: list });
}

export async function activity(account: string) {
  const { net, sol } = await ctx();
  const local = ((await getLocal('activity')) ?? []).filter(
    a => a.account === account && a.network === net.id
  );
  const pend = local.filter(a => a.chain === 'solana' && a.status === 'pending');
  if (pend.length) {
    try {
      const st = await sol.statuses(pend.map(p => p.ref));
      for (let i = 0; i < pend.length; i++) {
        const s = st[i];
        if (s?.err)
          await patchActivity(pend[i].ref, { status: 'failed', error: JSON.stringify(s.err) });
        else if (s && s.confirmationStatus !== 'processed')
          await patchActivity(pend[i].ref, { status: 'confirmed' });
      }
    } catch {
      /* offline */
    }
  }
  let onchain: { signature: string; slot: number; err: unknown; blockTime: number | null }[] = [];
  let solanaError: string | undefined;
  try {
    onchain = await sol.signatures(account, 15);
  } catch (e) {
    solanaError = errMsg(e);
  }
  const fresh = ((await getLocal('activity')) ?? []).filter(
    a => a.account === account && a.network === net.id
  );
  const known = new Set(fresh.map(a => a.ref));
  const extra: ActivityItem[] = onchain
    .filter(s => !known.has(s.signature))
    .map(s => ({
      id: s.signature,
      account,
      network: net.id,
      chain: 'solana',
      kind: 'solana',
      title: 'Solana transaction',
      ref: s.signature,
      status: s.err ? 'failed' : 'confirmed',
      at: (s.blockTime ?? 0) * 1000,
    }));
  return {
    items: [...fresh, ...extra].sort((a, b) => b.at - a.at).slice(0, 60),
    solanaError,
  };
}

// ---------------------------------------------------------------- balances

export async function balances(address: string): Promise<Balances> {
  const c = await ctx();
  const out: Balances = { sol: null, errors: {} };
  try {
    out.sol = (await c.sol.balance(address)).toString();
  } catch (e) {
    out.errors.solana = errMsg(e);
  }
  return out;
}

// ---------------------------------------------------------------- Solana sends

/** System program transfer (instruction 2). */
export function systemTransfer(from: Uint8Array, to: Uint8Array, lamports: bigint): Instruction {
  const data = new Uint8Array(12);
  const dv = new DataView(data.buffer);
  dv.setUint32(0, 2, true);
  dv.setBigUint64(4, lamports, true);
  return {
    programId: SYSTEM_PROGRAM,
    keys: [meta(from, true, true), meta(to, true, false)],
    data,
  };
}

async function sendSolana(
  c: Ctx,
  address: string,
  ixs: Instruction[],
  title: string,
  kind: string,
  amount?: string
) {
  const seed = await seedFor(address);
  const bh = await c.sol.blockhash();
  const { tx, signature } = buildSigned(ixs, seed, pk(address), bh);
  const sig = await c.sol.send(tx);
  await recordActivity({
    account: address,
    network: c.net.id,
    chain: 'solana',
    kind,
    title,
    ref: sig,
    status: 'pending',
    amount,
  });
  if (sig !== signature) throw new Error('RPC returned a different signature');
  return sig;
}

export async function sendSol(address: string, to: string, lamports: bigint) {
  if (!isSolanaAddress(to)) throw new Error('recipient is not a valid Solana address');
  const c = await ctx();
  return sendSolana(
    c,
    address,
    [systemTransfer(pk(address), pk(to), lamports)],
    'Sent SOL',
    'send-sol',
    lamports.toString()
  );
}
