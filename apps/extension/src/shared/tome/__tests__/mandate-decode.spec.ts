// tome vault approvals in plain words. The instructions are encoded with Anchor from the program's own
// IDL (fixtures/mandate-idl.json, copied from programs/target/idl), so a layout drift fails here.
import { BN, BorshInstructionCoder, type Idl } from '@coral-xyz/anchor';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { MANDATE_PROGRAM } from '../mandate-decode';
import { parseMessage } from '../solana/tx';
import { summarizeSolanaTx } from '../summary';
import idl from './fixtures/mandate-idl.json';

const coder = new BorshInstructionCoder(idl as Idl);
const PROG = new PublicKey(MANDATE_PROGRAM);
const pk = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const ME = pk(3);
const AGENT = pk(5);
const MANDATE = pk(6);
const VAULT = pk(7);
const MINT = pk(8);
const FEE_TO = pk(9);
const SOL = 1_000_000_000;

const limits = (over: Record<string, unknown> = {}) => ({
  venues: 1,
  any_mint: false,
  n_mints: 1,
  mints: [MINT, PublicKey.default, PublicKey.default, PublicKey.default],
  max_in_per_trade: new BN(0.5 * SOL),
  window_cap: new BN(5 * SOL),
  window_secs: 3600,
  max_trades_per_window: 20,
  expiry_ts: new BN(0),
  paused: false,
  ...over,
});

function summarize(ixs: TransactionInstruction[]) {
  const t = new Transaction({
    feePayer: ME,
    recentBlockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k',
  }).add(...ixs);
  return summarizeSolanaTx(parseMessage(new Uint8Array(t.serializeMessage())), {
    me: ME.toBase58(),
  });
}
const ix = (name: string, args: object, keys: PublicKey[]) =>
  new TransactionInstruction({
    programId: PROG,
    data: coder.encode(name, args),
    keys: keys.map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: true })),
  });
const text = (s: ReturnType<typeof summarize>) => JSON.stringify(s);

describe('tome vault approvals', () => {
  it('the program id is the one in the IDL', () => {
    expect((idl as { address: string }).address).toBe(MANDATE_PROGRAM);
  });

  it('open: deposit, limits, the trading key, fees, and that only you can withdraw', () => {
    const s = summarize([
      SystemProgram.transfer({ fromPubkey: ME, toPubkey: AGENT, lamports: 0.01 * SOL }),
      ix(
        'open',
        {
          mandate_id: new BN(42),
          agent: AGENT,
          fee_to: FEE_TO,
          limits: limits(),
          terms: { perf_fee_bps: 1000, royalty_bps: 1000, settle_interval_secs: 86400 },
          deposit: new BN(1 * SOL),
        },
        [ME, pk(10), MANDATE, VAULT, SystemProgram.programId]
      ),
    ]);
    expect(s.headline).toBe('Open a tome vault with 1 SOL');
    const t = text(s);
    expect(t).toMatch(/Only you can withdraw/);
    expect(t).toMatch(/Most per trade","value":"0.5 SOL/);
    expect(t).toMatch(/Most per hour","value":"5 SOL/);
    expect(t).toMatch(/up to 20/);
    expect(t).toMatch(/10% to/);
    expect(t).toContain(AGENT.toBase58());
    expect(t).toContain(MINT.toBase58());
    // the fee transfer to the trading key is shown as its own step
    expect(s.sections[0].title).toMatch(/Send SOL/);
    expect(s.warnings).toEqual([]);
  });

  it('open with any token allowed carries a warning', () => {
    const s = summarize([
      ix(
        'open',
        {
          mandate_id: new BN(1),
          agent: AGENT,
          fee_to: FEE_TO,
          limits: limits({ any_mint: true, n_mints: 0 }),
          terms: { perf_fee_bps: 1000, royalty_bps: 0, settle_interval_secs: 0 },
          deposit: new BN(SOL),
        },
        [ME, pk(10), MANDATE, VAULT, SystemProgram.programId]
      ),
    ]);
    expect(s.warnings.join(' ')).toMatch(/ANY token/);
  });

  it('deposit and withdraw say the amount and where it goes', () => {
    const dep = summarize([
      ix('deposit', { lamports: new BN(0.25 * SOL) }, [
        ME,
        MANDATE,
        VAULT,
        SystemProgram.programId,
      ]),
    ]);
    expect(dep.headline).toBe('Deposit 0.25 SOL into your tome vault');
    const wd = summarize([
      ix('withdraw_sol', { lamports: new BN(2 * SOL) }, [
        ME,
        MANDATE,
        VAULT,
        SystemProgram.programId,
      ]),
    ]);
    expect(wd.headline).toBe('Withdraw 2 SOL from your tome vault');
    expect(text(wd)).toMatch(/"To","value":"you/);
    expect(wd.warnings).toEqual([]);
  });

  it('pause, new limits, revoke and resume are named for what they do', () => {
    const pause = summarize([
      ix('set_limits', { limits: limits({ paused: true }) }, [ME, MANDATE]),
    ]);
    expect(pause.headline).toBe('Pause your tome vault');
    expect(text(pause)).toMatch(/you can still withdraw/);
    const lim = summarize([
      ix('set_limits', { limits: limits({ window_secs: 86400 }) }, [ME, MANDATE]),
    ]);
    expect(lim.headline).toBe('Set your tome vault limits');
    expect(text(lim)).toMatch(/Most per day/);
    const rev = summarize([ix('revoke', {}, [ME, MANDATE])]);
    expect(rev.headline).toBe('Remove the trading key from your tome vault');
    const res = summarize([ix('set_agent', { agent: AGENT }, [ME, MANDATE])]);
    expect(text(res)).toContain(AGENT.toBase58());
    expect(text(res)).toMatch(/cannot withdraw/);
  });

  it('an instruction of the program this wallet does not decode is flagged, never guessed', () => {
    const s = summarize([
      new TransactionInstruction({
        programId: PROG,
        data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]),
        keys: [{ pubkey: ME, isSigner: true, isWritable: true }],
      }),
    ]);
    expect(s.warnings.join(' ')).toMatch(/cannot decode/);
  });
});
