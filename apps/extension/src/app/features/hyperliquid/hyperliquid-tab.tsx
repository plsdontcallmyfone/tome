// Hyperliquid tab: the selected account's EVM address on Hyperliquid (account value, withdrawable,
// positions) and "Connect to tome", which lets tome trade for it with a trading-only agent key.
// Every signature in that flow is approved in the wallet's approval window.
import { useState } from 'react';
import { Outlet } from 'react-router';

import { Button, Callout, Caption } from '@kit/ui';
import { truncateMiddle } from '@kit/utils';
import { Box, HStack, Stack, styled } from 'kit-styles/jsx';

import { formatUsd } from '@shared/tome/constants';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/tome/api';
import { useHlState, useRefreshWallet, useWalletState } from '@app/query/tome/hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

type ConnectResult = { ok: true } | { ok: false; step: string; error: string };

const usd = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? formatUsd(n) : v;
};

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <HStack justifyContent="space-between" py="space.02">
      <styled.span textStyle="body.02" color="ink.text-subdued">
        {label}
      </styled.span>
      <styled.span
        textStyle="label.02"
        data-testid={testId}
        style={{ fontVariantNumeric: 'tabular-nums' }}
      >
        {value}
      </styled.span>
    </HStack>
  );
}

export function HyperliquidTab() {
  const st = useWalletState().data;
  const sel = st?.selected;
  const hl = useHlState();
  const refresh = useRefreshWallet();
  const toast = useToast();
  const isPrivate = useIsPrivateMode();
  const { onCopy } = useClipboard(sel?.evmAddress ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (sel && !sel.evmAddress)
    return (
      <Stack py="space.05" gap="space.03" data-testid="hl-no-evm">
        <Callout variant="info" title="Not available for imported keys">
          This account is an imported Solana key, so it has no EVM address. Switch to an account
          made from your secret phrase to use Hyperliquid.
        </Callout>
        <Outlet />
      </Stack>
    );

  if (hl.isLoading || !hl.data)
    return (
      <Box py="space.06">
        <LoadingSpinner />
        <Outlet />
      </Box>
    );

  const d = hl.data;
  const hidden = (v: string) => (isPrivate ? '***' : v);

  async function connect() {
    setBusy(true);
    setErr(null);
    try {
      const r = await call<ConnectResult>('hlConnect');
      if (!r.ok) setErr(`Hyperliquid refused ${r.step}: ${r.error}`);
      else toast.success('Connected to tome');
      await hl.refetch();
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const until =
    d.tome?.agentValidUntil != null
      ? new Date(d.tome.agentValidUntil).toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : null;

  return (
    <Stack gap="space.05" pb="space.06" data-testid="hl-tab">
      <Stack gap="space.01">
        <HStack justifyContent="space-between">
          <styled.span textStyle="label.01">Hyperliquid testnet</styled.span>
          <styled.button
            type="button"
            textStyle="caption.01"
            color="ink.text-subdued"
            cursor="pointer"
            data-testid="hl-address"
            onClick={() => {
              onCopy();
              toast.success('Address copied');
            }}
          >
            {truncateMiddle(d.address, 6)}
          </styled.button>
        </HStack>
        {d.error ? (
          <Callout variant="warning" data-testid="hl-error">
            {d.error}
          </Callout>
        ) : (
          <Box borderTop="default" borderBottom="default" py="space.02">
            <Row label="Account value" value={hidden(usd(d.accountValue))} testId="hl-value" />
            <Row
              label="Withdrawable"
              value={hidden(usd(d.withdrawable))}
              testId="hl-withdrawable"
            />
          </Box>
        )}
      </Stack>

      <Stack gap="space.02">
        <styled.span textStyle="label.02">Positions</styled.span>
        {d.positions.length === 0 ? (
          <Caption data-testid="hl-no-positions">No open positions.</Caption>
        ) : (
          d.positions.map(p => {
            const long = !p.szi.startsWith('-');
            const pnl = Number(p.unrealizedPnl);
            return (
              <HStack
                key={p.coin}
                justifyContent="space-between"
                py="space.02"
                borderBottom="default"
                data-testid="hl-position"
              >
                <Stack gap="0">
                  <styled.span textStyle="label.02">
                    {p.coin} {long ? 'long' : 'short'}
                  </styled.span>
                  <Caption>
                    {hidden(p.szi.replace('-', ''))}
                    {p.entryPx ? ` at ${p.entryPx}` : ''}
                  </Caption>
                </Stack>
                <Stack gap="0" alignItems="flex-end">
                  <styled.span textStyle="label.02" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {hidden(usd(p.positionValue))}
                  </styled.span>
                  <Caption
                    color={pnl < 0 ? 'red.action-primary-default' : 'green.action-primary-default'}
                  >
                    {hidden(`${pnl >= 0 ? '+' : ''}${usd(p.unrealizedPnl)}`)}
                  </Caption>
                </Stack>
              </HStack>
            );
          })
        )}
      </Stack>

      <Stack gap="space.03">
        <styled.span textStyle="label.02">tome trading</styled.span>
        {d.tome?.error ? (
          <Caption data-testid="hl-tome-error">
            tome is not reachable or you are not signed in ({d.tome.error}).
          </Caption>
        ) : d.tome?.ready ? (
          <Caption data-testid="hl-tome-ready">
            Connected. tome can place trades for this account with a key that cannot withdraw
            {until ? `, valid until ${until}` : ''}.
          </Caption>
        ) : (
          <Caption data-testid="hl-tome-not-connected">
            Not connected. Connecting signs two approvals: a trading-only key for tome (it cannot
            withdraw) and tome's builder fee.
          </Caption>
        )}
        <Button
          fullWidth
          variant={d.tome?.ready ? 'outline' : 'solid'}
          aria-busy={busy}
          disabled={busy}
          onClick={connect}
          data-testid="hl-connect"
        >
          {d.tome?.ready ? 'Reconnect to tome' : 'Connect to tome'}
        </Button>
        {err && (
          <Callout variant="error" data-testid="hl-connect-error">
            {err}
          </Callout>
        )}
      </Stack>
      <Outlet />
    </Stack>
  );
}
