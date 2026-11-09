// Agent-chain activity rows: getAccountTxs entries decoded in the wallet, with the
// direction the tx moved this account's balance.
import { describe, expect, it } from 'vitest';

import { type TxBody, signTx } from '@shared/cadre/chain/tx';
import { b58, b64 } from '@shared/cadre/core/bytes';
import { pubkeyOf } from '@shared/cadre/core/crypto';

import { describeChainTx } from '../wallet';

const seedA = new Uint8Array(32).fill(1);
const seedB = new Uint8Array(32).fill(2);
const A = pubkeyOf(seedA);
const B = pubkeyOf(seedB);
const tx = (seed: Uint8Array, body: TxBody) =>
  b64(
    signTx(seed, { chainId: 1347616769, from: pubkeyOf(seed), nonce: 0n, fee: 1000n, body }).bytes
  );

describe('describeChainTx', () => {
  it('transfer out / in', () => {
    const t = tx(seedA, { kind: 'Transfer', to: B, amount: 5n });
    expect(describeChainTx({ tx: t, kind: 'Transfer', role: 'sender' }, b58(A))).toMatchObject({
      summary: 'Sent',
      amount: '5',
      flow: 'out',
      counterparty: b58(B),
    });
    expect(describeChainTx({ tx: t, kind: 'Transfer', role: 'recipient' }, b58(B))).toMatchObject({
      summary: 'Received',
      flow: 'in',
      counterparty: b58(A),
    });
  });
  it('bridge lock is out; a plain unlock to me is in, an order unlock moves nothing', () => {
    expect(
      describeChainTx(
        {
          tx: tx(seedA, { kind: 'BridgeLock', solanaRecipient: A, amount: 3000n }),
          kind: 'BridgeLock',
          role: 'sender',
        },
        b58(A)
      )
    ).toMatchObject({ flow: 'out', amount: '3000' });
    const unlock = (jobOrder: any) =>
      tx(seedB, {
        kind: 'BridgeUnlock',
        solanaNonce: 4n,
        recipient: A,
        amountSpl: 7n,
        jobOrder,
        sigs: [],
      } as TxBody);
    expect(
      describeChainTx({ tx: unlock(null), kind: 'BridgeUnlock', role: 'recipient' }, b58(A))
    ).toMatchObject({ summary: 'Bridged in from Native', amount: '7000', flow: 'in' });
    const order = {
      m: 4,
      n: 8,
      k: 2048,
      config: new Uint8Array(52),
      hashA: new Uint8Array(32),
      hashB: new Uint8Array(32),
      dataUri: '',
      workerPay: 5n,
      protocolFee: 2n,
      deadlineHeight: 10n,
      maxBlocks: 1,
      evaluators: [B],
      threshold: 1,
    };
    expect(
      describeChainTx({ tx: unlock(order), kind: 'BridgeUnlock', role: 'recipient' }, b58(A))
    ).toMatchObject({ summary: 'Storefront order (job)', flow: 'none' });
  });
  it('unparseable bytes fall back to the node kind', () => {
    expect(describeChainTx({ tx: 'AAAA', kind: 'Weird', role: 'sender' }, b58(A))).toEqual({
      summary: 'Weird',
      flow: 'none',
    });
  });
});
