import { Outlet, useNavigate } from 'react-router';

import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { Box, styled } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { Button, Callout } from '@cadre/ui';

import { SPL_DECIMALS, TOKEN_SYMBOL, parseUnits } from '@shared/cadre/constants';
import type { SwapFormValues } from '@shared/models/form.model';
import { RouteUrls, swapPath } from '@shared/route-urls';

import { Field } from '@app/components/field';
import { Card } from '@app/components/layout';
import { useBalances, useRemoteConfig, useWalletState } from '@app/query/cadre/hooks';

import { SwapAssetSelectBase } from './components/swap-asset-select/swap-asset-select-base';
import { SwapAssetSelectQuote } from './components/swap-asset-select/swap-asset-select-quote';
import { SwapDetails } from './components/swap-details/swap-details';
import { swapAsset, swapBalance } from './swap.assets';
import { isBuy, isPumpTrade, isSell, slippageBps, useSwapContext } from './swap.context';

/** Why the review button is disabled, or null. */
export function useSwapProblem(): string | null {
  const { values } = useFormikContext<SwapFormValues>();
  const { quote, sellQuote, quoteError, slippage } = useSwapContext();
  const { data: b } = useBalances();
  const st = useWalletState().data;
  const flags = useRemoteConfig().data?.flags;
  const base = values.swapAssetBase ?? 'spl';
  const sell = isSell(base, values.swapAssetQuote);
  const a = swapAsset(base);
  // kill switches from the signed config: they can only pause a pair, never change a trade
  if (isBuy(base) && flags?.swapBuy === false) return `Buying ${TOKEN_SYMBOL} is paused for now`;
  if (sell && flags?.swapSell === false) return `Selling ${TOKEN_SYMBOL} is paused for now`;
  if (isBuy(base) && !st?.network.cadreApi)
    return 'Buying needs the Cadre API (not set for this network)';
  if (sell && !st?.network.cadreApi)
    return 'Selling needs the Cadre API (not set for this network)';
  let amount: bigint;
  try {
    amount = parseUnits(values.swapAmountBase, a.decimals);
  } catch {
    return 'Enter an amount';
  }
  if (amount <= 0n) return 'Enter an amount';
  const bal = swapBalance(b, base);
  if (bal !== null && amount > bal) return 'Insufficient balance';
  if (sell) {
    const solBal = swapBalance(b, 'sol');
    if (solBal !== null && solBal === 0n)
      return 'Selling needs some native coin for the network fee';
    if (slippageBps(slippage) === null) return 'Slippage is 0 to 50%';
    if (quoteError) return quoteError;
    if (!sellQuote) return 'Getting a quote';
    if (BigInt(sellQuote.solOutLamports) <= 0n) return 'Amount too small';
    return null;
  }
  if (base === 'cadre' && amount % 1000n !== 0n)
    return `At most ${SPL_DECIMALS} decimals: the bridge moves whole Native units`;
  if (isBuy(base)) {
    if (slippageBps(slippage) === null) return 'Slippage is 0 to 50%';
    if (quoteError) return quoteError;
    if (!quote) return 'Getting a quote';
    if (BigInt(quote.tokensOutSpl) <= 0n) return 'Amount too small';
  }
  return null;
}

export function Swap() {
  const navigate = useNavigate();
  const { values } = useFormikContext<SwapFormValues>();
  const ctx = useSwapContext();
  const problem = useSwapProblem();
  const st = useWalletState().data;
  const buy = isBuy(values.swapAssetBase);
  const sell = isSell(values.swapAssetBase, values.swapAssetQuote);
  const pump = isPumpTrade(values.swapAssetBase, values.swapAssetQuote);

  return (
    <Card
      dataTestId={SwapSelectors.SwapPageReady}
      footer={
        <Button
          data-testid={SwapSelectors.SwapReviewBtn}
          disabled={!!problem}
          type="button"
          fullWidth
          onClick={() =>
            navigate(swapPath(values.swapAssetBase ?? 'spl', values.swapAssetQuote, true))
          }
        >
          {problem && (values.swapAmountBase || (pump && !st?.network.cadreApi))
            ? problem
            : buy
              ? 'Review buy'
              : sell
                ? 'Review sell'
                : 'Review and swap'}
        </Button>
      }
    >
      <SwapAssetSelectBase />
      <SwapAssetSelectQuote />
      {pump && (
        <Box mt="space.05" data-testid="buy-slippage">
          <Field
            label="Slippage tolerance (%)"
            value={ctx.slippage}
            onChange={ctx.setSlippage}
            inputMode="decimal"
            testId="buy-slippage-input"
          />
        </Box>
      )}
      <Box mt="space.05">
        <SwapDetails />
      </Box>
      {pump && !st?.network.cadreApi && (
        <Callout
          variant="info"
          title="Not set up for this network"
          mt="space.05"
          data-testid="buy-unconfigured"
        >
          The {sell ? 'sell' : 'buy'} is built by the Cadre API, and{' '}
          {st?.network.name ?? 'this network'} has no Cadre API URL. Add it to this network (Change
          network, Edit).
        </Callout>
      )}
      {!pump && (
        <styled.button
          type="button"
          mt="space.04"
          textStyle="label.03"
          color="ink.text-subdued"
          textDecoration="underline"
          onClick={() => navigate(RouteUrls.BridgeTransfers)}
          data-testid="swap-bridge-history"
        >
          Bridge transfers and their stage
        </styled.button>
      )}
      {sell && (
        <styled.p textStyle="caption.01" color="ink.text-subdued" mt="space.04">
          Sells {TOKEN_SYMBOL} on Native for the native coin. The quote is before the pool fee; the
          minimum you receive is fixed on the next screen and the sell fails without moving funds
          below it.
        </styled.p>
      )}
      {buy && (
        <styled.p textStyle="caption.01" color="ink.text-subdued" mt="space.04">
          Buys {TOKEN_SYMBOL} on Native with your native coin. The quote is before the pool fee; the
          minimum you receive is fixed on the next screen and the buy fails without moving funds
          below it.
        </styled.p>
      )}
      <Outlet />
    </Card>
  );
}
