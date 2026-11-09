// Hyperliquid tab: the account's clearinghouse state from the HL API, and "Connect to tome",
// which runs tome's connect flow (services/api/src/hl.ts): tome issues two typed-data payloads
// (approve its trading-only agent key, approve its builder fee), the user approves each in the
// wallet's approval window, the background signs, and tome relays the signatures to Hyperliquid.
import { hlIsMainnet } from '@shared/tome/networks';
import type { HlState, PublicAccount } from '@shared/tome/types';

import { tomeApi } from './api';
import { activeNetwork } from './store';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function hlState(acct: PublicAccount): Promise<HlState> {
  if (!acct.evmAddress) throw new Error('imported keys have no EVM address');
  const net = await activeNetwork();
  const out: HlState = {
    address: acct.evmAddress,
    accountValue: '0',
    withdrawable: '0',
    positions: [],
    tome: null,
  };
  await Promise.all([
    (async () => {
      try {
        const r = await fetch(`${net.hlApi}/info`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: 'clearinghouseState',
            user: acct.evmAddress!.toLowerCase(),
          }),
        });
        if (!r.ok) throw new Error(`Hyperliquid ${r.status}: ${(await r.text()).slice(0, 160)}`);
        const j = await r.json();
        out.accountValue = String(j?.marginSummary?.accountValue ?? '0');
        out.withdrawable = String(j?.withdrawable ?? '0');
        out.positions = (j?.assetPositions ?? []).map((p: any) => ({
          coin: String(p.position?.coin ?? ''),
          szi: String(p.position?.szi ?? '0'),
          entryPx: p.position?.entryPx ?? null,
          unrealizedPnl: String(p.position?.unrealizedPnl ?? '0'),
          positionValue: String(p.position?.positionValue ?? '0'),
        }));
      } catch (e) {
        out.error = errMsg(e);
      }
    })(),
    (async () => {
      try {
        const me = await tomeApi<any>('/api/me');
        const h = me?.hyperliquid;
        const mine = h?.address && h.address.toLowerCase() === acct.evmAddress!.toLowerCase();
        out.tome = {
          connected: Boolean(h?.connected && mine),
          ready: Boolean(h?.ready && mine),
          agentValidUntil: mine && h?.agentValidUntil ? Date.parse(h.agentValidUntil) : null,
        };
      } catch (e) {
        out.tome = { connected: false, ready: false, error: errMsg(e) };
      }
    })(),
  ]);
  return out;
}

export interface ConnectSigner {
  /** asks the user in the approval window, then signs; throws when rejected */
  signTyped(data: unknown, title: string): Promise<string>;
}

/** Runs the whole connect flow. Returns Hyperliquid's own message when a step is refused. */
export async function hlConnect(acct: PublicAccount, signer: ConnectSigner) {
  if (!acct.evmAddress) throw new Error('imported keys have no EVM address');
  const net = await activeNetwork();
  const start = await tomeApi<any>('/api/hl/connect', { address: acct.evmAddress });
  const wantChain = hlIsMainnet(net) ? 'Mainnet' : 'Testnet';
  for (const p of [start.approveAgent, start.approveBuilderFee])
    if (p?.message?.hyperliquidChain !== wantChain)
      throw new Error(
        `tome asked for a ${p?.message?.hyperliquidChain} signature but the wallet is on Hyperliquid ${wantChain}`
      );
  const s1 = await signer.signTyped(start.approveAgent, 'Allow the tome trading key');
  const s2 = await signer.signTyped(start.approveBuilderFee, 'Allow the tome fee');
  const fin = await tomeApi<any>('/api/hl/connect/finish', {
    approveAgent: {
      action: start.approveAgent.action,
      nonce: start.approveAgent.nonce,
      signature: s1,
    },
    approveBuilderFee: {
      action: start.approveBuilderFee.action,
      nonce: start.approveBuilderFee.nonce,
      signature: s2,
    },
  });
  if (!fin?.ok) {
    const resp = fin?.response?.response ?? fin?.response;
    return {
      ok: false as const,
      step: String(fin?.step ?? 'connect'),
      error: typeof resp === 'string' ? resp : JSON.stringify(resp),
    };
  }
  return { ok: true as const };
}
