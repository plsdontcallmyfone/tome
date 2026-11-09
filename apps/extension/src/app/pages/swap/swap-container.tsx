import { useEffect, useRef, useState } from 'react';
import { Outlet, useParams } from 'react-router';

import { useQuery } from '@tanstack/react-query';
import { Form, Formik, useFormikContext } from 'formik';

import { SOL_DECIMALS, SPL_DECIMALS, parseUnits } from '@shared/cadre/constants';
import type { SwapFormValues } from '@shared/models/form.model';

import { call } from '@app/query/cadre/api';

import { SwapFormLayout } from './form/swap-form.layout';
import {
  type BuyQuote,
  SWAP_PAIRS,
  type SellQuote,
  SwapContext,
  isSell,
  isSwapBase,
} from './swap.context';

function unitsOf(v: string, decimals = SOL_DECIMALS): bigint | null {
  try {
    const x = parseUnits(v, decimals);
    return x > 0n ? x : null;
  } catch {
    return null;
  }
}

function SwapProvider({ children }: { children: React.ReactNode }) {
  const { values } = useFormikContext<SwapFormValues>();
  const [slippage, setSlippage] = useState('1');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lamports = values.swapAssetBase === 'sol' ? unitsOf(values.swapAmountBase) : null;
  const sell = isSell(values.swapAssetBase, values.swapAssetQuote);
  const tokens = sell ? unitsOf(values.swapAmountBase, SPL_DECIMALS) : null;
  const sq = useQuery({
    queryKey: ['cadre', 'sellQuote', tokens?.toString()],
    queryFn: () => call<SellQuote>('sellQuote', { tokensIn: tokens!.toString() }),
    enabled: tokens !== null,
    refetchInterval: 10000,
  });
  const q = useQuery({
    queryKey: ['cadre', 'buyQuote', lamports?.toString()],
    queryFn: () => call<BuyQuote>('buyQuote', { solIn: lamports!.toString() }),
    enabled: lamports !== null,
    refetchInterval: 10000,
  });
  return (
    <SwapContext.Provider
      value={{
        slippage,
        setSlippage,
        quote: lamports === null ? null : (q.data ?? null),
        sellQuote: tokens === null ? null : (sq.data ?? null),
        quoteError: sell ? (sq.error ? sq.error.message : null) : q.error ? q.error.message : null,
        isFetchingQuote: sell ? sq.isFetching : q.isFetching,
        isSubmitting,
        setIsSubmitting,
      }}
    >
      {children}
    </SwapContext.Provider>
  );
}

/**
 * The swap shell stays mounted across /swap/:base/:quote, so Formik keeps its values when only
 * the URL changes. The in-page pickers set the pair before navigating; any other navigation to
 * a different pair (Buy CADRE -> Sell CADRE from outside the page) starts that pair afresh.
 */
function FollowUrlPair({ pair }: { pair: SwapFormValues }) {
  const { values, setValues } = useFormikContext<SwapFormValues>();
  const last = useRef(`${pair.swapAssetBase}/${pair.swapAssetQuote}`);
  useEffect(() => {
    const k = `${pair.swapAssetBase}/${pair.swapAssetQuote}`;
    if (k === last.current) return;
    last.current = k;
    if (
      values.swapAssetBase !== pair.swapAssetBase ||
      values.swapAssetQuote !== pair.swapAssetQuote
    )
      void setValues(pair);
  });
  return null;
}

/** The wallet's swap shell: one Formik form shared by the swap screen and its review. */
export function SwapContainer() {
  const { base, quote } = useParams();
  const b = isSwapBase(base) ? base : 'spl';
  const initialValues: SwapFormValues = {
    swapAmountBase: '',
    swapAmountQuote: '',
    swapAssetBase: b,
    swapAssetQuote:
      quote && SWAP_PAIRS[b].includes(quote as never) ? (quote as never) : SWAP_PAIRS[b][0],
  };
  return (
    <Formik initialValues={initialValues} onSubmit={() => {}} validateOnChange={false}>
      <Form>
        <FollowUrlPair pair={initialValues} />
        <SwapProvider>
          <SwapFormLayout>
            <Outlet />
          </SwapFormLayout>
        </SwapProvider>
      </Form>
    </Formik>
  );
}
