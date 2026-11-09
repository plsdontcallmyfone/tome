import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { Stack } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { Button, Callout } from '@cadre/ui';

import {
  SOL_DECIMALS,
  SPL_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
  parseUnits,
} from '@shared/cadre/constants';
import type { Summary } from '@shared/cadre/summary';
import type { SwapFormValues } from '@shared/models/form.model';
import { RouteUrls, swapPath } from '@shared/route-urls';

import { AssetAvatar } from '@app/components/asset-avatar';
import { InfoCardRow, InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre } from '@app/query/cadre/hooks';

import { useSwapProblem } from '../../swap';
import { swapAsset } from '../../swap.assets';
import { isBuy, isSell, slippageBps, useSwapContext, venueLabel } from '../../swap.context';
import { SwapAssetItemLayout } from '../swap-assets-pair/swap-asset-item.layout';
import { SwapAssetsPairLayout } from '../swap-assets-pair/swap-assets-pair.layout';
import { SwapDetails } from '../swap-details/swap-details';

/** engine `buyPrepare` (src/background/cadre/cadre.ts) */
interface PreparedBuy {
  id: string;
  venue: 'curve' | 'pumpswap';
  solIn: string;
  minOutSpl: string;
  quoteSpl: string | null;
  slippageBps: number;
  feeAllowanceBps: number | null;
  decimals: number;
  summary: Summary;
}

/** engine `sellPrepare` (src/background/cadre/cadre.ts) */
interface PreparedSell {
  id: string;
  venue: 'curve' | 'pumpswap';
  amountSpl: string;
  minSolOut: string;
  quoteSolOut: string | null;
  slippageBps: number;
  feeAllowanceBps: number | null;
  decimals: number;
  summary: Summary;
}

/** The wallet's swap review: the pair, the details, then submit (bridge, or the CADRE buy / sell). */
export function SwapReview() {
  const { values } = useFormikContext<SwapFormValues>();
  const ctx = useSwapContext();
  const problem = useSwapProblem();
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefreshCadre();
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedBuy | null>(null);
  const [preparedSell, setPreparedSell] = useState<PreparedSell | null>(null);
  const [preparing, setPreparing] = useState(false);
  const base = values.swapAssetBase ?? 'spl';
  const quoteId = values.swapAssetQuote ?? 'cadre';
  const a = swapAsset(base);
  const q = swapAsset(quoteId);
  const buy = isBuy(base);
  const sell = isSell(base, quoteId);
  const pump = buy || sell;

  async function prepareSell() {
    setError(null);
    setPreparing(true);
    try {
      setPreparedSell(
        await call<PreparedSell>('sellPrepare', {
          amountSpl: parseUnits(values.swapAmountBase, SPL_DECIMALS).toString(),
          slippageBps: slippageBps(ctx.slippage) ?? 100,
        })
      );
    } catch (e) {
      setPreparedSell(null);
      setError((e as Error).message);
    } finally {
      setPreparing(false);
    }
  }

  async function prepareBuy() {
    setError(null);
    setPreparing(true);
    try {
      setPrepared(
        await call<PreparedBuy>('buyPrepare', {
          solIn: parseUnits(values.swapAmountBase, SOL_DECIMALS).toString(),
          slippageBps: slippageBps(ctx.slippage) ?? 100,
        })
      );
    } catch (e) {
      setPrepared(null);
      setError((e as Error).message);
    } finally {
      setPreparing(false);
    }
  }

  useEffect(() => {
    if (buy && !problem) void prepareBuy();
    if (sell && !problem) void prepareSell();
    // build once per visit; "Refresh" builds again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onSubmitSwap() {
    setError(null);
    ctx.setIsSubmitting(true);
    try {
      if (sell) {
        if (!preparedSell) throw new Error('the sell is not built yet');
        await call<string>('sellSend', { id: preparedSell.id });
        toast.success(`${TOKEN_SYMBOL} sell sent`);
      } else if (base === 'spl') {
        await call('bridgeIn', {
          amountSpl: parseUnits(values.swapAmountBase, SPL_DECIMALS).toString(),
        });
        toast.success('Bridge transfer submitted');
      } else if (base === 'cadre') {
        await call('bridgeOut', { amount: parseUnits(values.swapAmountBase, 9).toString() });
        toast.success('Bridge transfer submitted');
      } else {
        if (!prepared) throw new Error('the buy is not built yet');
        await call<string>('buySend', { id: prepared.id });
        toast.success(`${TOKEN_SYMBOL} buy sent`);
      }
      await refresh();
      void navigate(RouteUrls.Activity);
    } catch (e) {
      setError((e as Error).message);
      if (buy) setPrepared(null);
      if (sell) setPreparedSell(null);
    } finally {
      ctx.setIsSubmitting(false);
    }
  }

  const dec = prepared?.decimals ?? SPL_DECIMALS;
  const receiveValue = buy
    ? prepared
      ? formatUnits(prepared.minOutSpl, dec, 2)
      : '-'
    : sell
      ? preparedSell
        ? formatUnits(preparedSell.minSolOut, SOL_DECIMALS, 9)
        : '-'
      : values.swapAmountQuote || '0';
  const built = buy ? !!prepared : sell ? !!preparedSell : true;

  return (
    <Card
      dataTestId={SwapSelectors.SwapPageReady}
      footer={
        pump && !built ? (
          <Button
            fullWidth
            aria-busy={preparing}
            disabled={preparing || !!problem}
            onClick={sell ? prepareSell : prepareBuy}
            data-testid="buy-refresh"
          >
            {problem ??
              (preparing
                ? `Building the ${sell ? 'sell' : 'buy'}`
                : `Build the ${sell ? 'sell' : 'buy'} again`)}
          </Button>
        ) : (
          <Button
            aria-busy={ctx.isSubmitting}
            disabled={ctx.isSubmitting || !!problem}
            data-testid={SwapSelectors.SwapSubmitBtn}
            type="button"
            onClick={onSubmitSwap}
            fullWidth
          >
            {problem ?? (buy ? 'Sign and buy' : sell ? 'Sign and sell' : 'Swap')}
          </Button>
        )
      }
    >
      <SwapAssetsPairLayout
        swapAssetBase={
          <SwapAssetItemLayout
            caption="You will pay"
            icon={<AssetAvatar asset={base} />}
            symbol={a.id === 'sol' ? 'Native coin' : `${a.symbol} (${a.network})`}
            value={values.swapAmountBase || '0'}
          />
        }
        swapAssetQuote={
          <SwapAssetItemLayout
            caption={pump ? 'You receive at least' : 'You will receive'}
            icon={<AssetAvatar asset={quoteId} />}
            symbol={q.id === 'sol' ? 'Native coin' : `${q.symbol} (${q.network})`}
            value={receiveValue}
          />
        }
      />
      {sell ? (
        <Stack px="space.04" gap="space.00" data-testid="sell-review">
          {preparing && <LoadingSpinner height="80px" />}
          {preparedSell && (
            <>
              <InfoCardRow title="Venue" value={venueLabel(preparedSell.venue)} />
              <InfoCardRow
                title="Sell exactly"
                value={`${formatUnits(preparedSell.amountSpl, preparedSell.decimals, preparedSell.decimals)} ${TOKEN_SYMBOL}`}
              />
              {preparedSell.quoteSolOut && (
                <InfoCardRow
                  title="Quote before fee"
                  value={`${formatUnits(preparedSell.quoteSolOut, SOL_DECIMALS, 9)} native coin`}
                />
              )}
              <InfoCardRow
                title="Minimum received"
                value={`${formatUnits(preparedSell.minSolOut, SOL_DECIMALS, 9)} native coin`}
              />
              <InfoCardRow
                title="Slippage"
                value={`${(preparedSell.slippageBps / 100).toFixed(2)}%`}
              />
              {preparedSell.feeAllowanceBps !== null && (
                <InfoCardRow
                  title="Fee allowance"
                  value={`${(preparedSell.feeAllowanceBps / 100).toFixed(2)}%`}
                />
              )}
              <InfoCardSeparator />
              {preparedSell.summary.warnings.map(w => (
                <Callout key={w} variant="warning" mt="space.03">
                  {w}
                </Callout>
              ))}
            </>
          )}
        </Stack>
      ) : buy ? (
        <Stack px="space.04" gap="space.00" data-testid="buy-review">
          {preparing && <LoadingSpinner height="80px" />}
          {prepared && (
            <>
              <InfoCardRow title="Venue" value={venueLabel(prepared.venue)} />
              <InfoCardRow
                title="Spend at most"
                value={`${formatUnits(prepared.solIn, SOL_DECIMALS, 9)} native coin`}
              />
              {prepared.quoteSpl && (
                <InfoCardRow
                  title="Quote before fee"
                  value={`${formatUnits(prepared.quoteSpl, dec, 2)} ${TOKEN_SYMBOL}`}
                />
              )}
              <InfoCardRow
                title="Minimum received"
                value={`${formatUnits(prepared.minOutSpl, dec, 2)} ${TOKEN_SYMBOL}`}
              />
              <InfoCardRow title="Slippage" value={`${(prepared.slippageBps / 100).toFixed(2)}%`} />
              {prepared.feeAllowanceBps !== null && (
                <InfoCardRow
                  title="Fee allowance"
                  value={`${(prepared.feeAllowanceBps / 100).toFixed(2)}%`}
                />
              )}

              <InfoCardSeparator />
              {prepared.summary.warnings.map(w => (
                <Callout key={w} variant="warning" mt="space.03">
                  {w}
                </Callout>
              ))}
            </>
          )}
        </Stack>
      ) : (
        <SwapDetails />
      )}
      {error && (
        <Callout variant="error" title="Not submitted" mt="space.05" data-testid="swap-error">
          {error}
        </Callout>
      )}
      <Button
        mt="space.04"
        variant="ghost"
        onClick={() => navigate(swapPath(base, quoteId))}
        type="button"
      >
        Edit
      </Button>
    </Card>
  );
}
