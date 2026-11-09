import { Suspense } from 'react';
import { Route } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { FullPageWithHeaderLoadingSpinner } from '@app/components/loading-spinner';
import { AccountGate } from '@app/routes/account-gate';

import { ChooseCryptoAsset } from '../choose-crypto-asset/choose-crypto-asset';
import { SentTxSummary } from '../sent-summary/sent-tx-summary';
import { RecipientAccountsSheet } from './components/recipient-accounts-dialog/recipient-accounts-dialog';
import { SendForm } from './form/send-form';
import { SendFormConfirmation } from './form/send-form-confirmation';

export const sendCryptoAssetFormRoutes = (
  <Route>
    <Route
      path={RouteUrls.SendCryptoAsset}
      element={
        <AccountGate>
          <Suspense fallback={<FullPageWithHeaderLoadingSpinner />}>
            <ChooseCryptoAsset />
          </Suspense>
        </AccountGate>
      }
    />
    <Route
      path={RouteUrls.SendCryptoAssetForm}
      element={
        <AccountGate>
          <SendForm />
        </AccountGate>
      }
    >
      <Route
        path={RouteUrls.SendCryptoAssetFormRecipientAccounts}
        element={<RecipientAccountsSheet />}
      />
    </Route>
    <Route
      path={RouteUrls.SendCryptoAssetReview}
      element={
        <AccountGate>
          <SendFormConfirmation />
        </AccountGate>
      }
    />
    <Route
      path={RouteUrls.SentTxSummary}
      element={
        <AccountGate>
          <SentTxSummary />
        </AccountGate>
      }
    />
  </Route>
);
