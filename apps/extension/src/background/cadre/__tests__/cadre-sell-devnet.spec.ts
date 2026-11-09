// Live, opt-in (CADRE_DEVNET=1): a real cadre-api CADRE -> SOL sell on the Cadre public devnet,
// built for our own devnet e2e user (it holds CADRE there), passes the wallet's pre-sign check
// (checkPumpSellTx) and simulates cleanly against the real PumpSwap program on Solana devnet.
// Nothing is signed or sent (simulateTransaction with sigVerify off), so no key is used.
//   CADRE_DEVNET=1 pnpm vitest run src/background/cadre/__tests__/cadre-sell-devnet.spec.ts
import { describe, expect, it, vi } from 'vitest';

import { PRESETS } from '@shared/cadre/networks';

vi.mock('../store', () => ({ getLocal: async () => undefined, setLocal: async () => {} }));
vi.mock('../wallet', () => ({}));
vi.mock('../keyring', () => ({}));

const { checkPumpSellTx } = await import('../cadre');

const DEVNET = PRESETS.find(n => n.solanaChain === 'solana:devnet');
const API = (DEVNET?.cadreApi ?? '').replace(/\/+$/, '');
const SOL = DEVNET?.solanaRpc ?? 'https://api.devnet.solana.com';
const MINT = 'BwJqbsJUXshRj9ABxXs4RZ838kZrSqw8TT4CKMNfEu5e';

async function rpc(method: string, params: unknown[]) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(SOL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const j = await r.json();
      if (j.error) throw new Error(JSON.stringify(j.error));
      return j.result;
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise(res => setTimeout(res, 1500));
    }
  }
}

describe.skipIf(process.env.CADRE_DEVNET !== '1')('CADRE sell on the public devnet', () => {
  it('cadre-api sell passes checkPumpSellTx and simulates on the AMM pool', async () => {
    // our own devnet e2e user (Cadre repo scripts/devnet-e2e: it bought CADRE on PumpSwap), or
    // CADRE_SELLER; a public address only, its balance read from the chain
    const seller = process.env.CADRE_SELLER || '7Xr74d3Mrrfi73PhwrkZzfVQTSAWxTQWaMVjhr1ormWD';
    const accts = (
      await rpc('getTokenAccountsByOwner', [seller, { mint: MINT }, { encoding: 'jsonParsed' }])
    ).value as any[];
    const held = accts.reduce(
      (s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount),
      0n
    );
    expect(held > 0n, `${seller} holds no CADRE`).toBe(true);
    // a hundredth of the holding (a simulation moves nothing either way)
    const amount = held / 100n > 0n ? held / 100n : held;

    const q = await (await fetch(`${API}/v1/pump/quote?side=sell&tokens_in=${amount}`)).json();
    expect(q.side).toBe('sell');
    const r = await fetch(`${API}/v1/tx/pump-sell`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seller, amount_spl: String(amount), slippage_bps: 300 }),
    });
    const body = await r.json();
    expect(r.status, JSON.stringify(body).slice(0, 300)).toBe(200);

    const checked = checkPumpSellTx(body.transaction, seller, amount, MINT);
    expect(checked.venue).toBe(q.venue);
    expect(checked.minSolOut > 0n).toBe(true);
    expect(checked.minSolOut <= BigInt(q.sol_out_lamports)).toBe(true);

    const sim = (
      await rpc('simulateTransaction', [
        body.transaction,
        { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true },
      ])
    ).value;
    expect(sim.err, (sim.logs ?? []).slice(-8).join('\n')).toBeNull();
    expect((sim.logs ?? []).some((l: string) => /Instruction: Sell/i.test(l))).toBe(true);
    console.log(
      `devnet sell sim: ${checked.venue}, ${amount} base units, min ${checked.minSolOut} lamports, quote ${q.sol_out_lamports}, ${sim.unitsConsumed} CU`
    );
  }, 90_000);
});
