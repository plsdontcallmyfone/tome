import { Outlet, useNavigate, useParams } from 'react-router';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Box, Flex } from 'cadre-styles/jsx';
import { Form, Formik } from 'formik';
import * as yup from 'yup';

import { Button } from '@cadre/ui';

import {
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  TOKEN_SYMBOL,
  formatFixed,
  formatUnits,
  parseUnits,
} from '@shared/cadre/constants';
import { chainAddressError, isSolanaAddress } from '@shared/cadre/core/bytes';
import type { SendFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';

import { AssetAvatar } from '@app/components/asset-avatar';
import { FeeRow } from '@app/components/fee-row';
import { AvailableBalance, ButtonRow, Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { ASSETS, type AssetId, assetBalance, isAssetId } from '@app/query/cadre/assets';
import { useBalances, useFees } from '@app/query/cadre/hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

import { AmountField } from '../components/amount-field';
import { SelectAccountButton } from '../components/recipient-accounts-dialog/select-account-button';
import { RecipientAddressTypeField } from '../components/recipient-address-type-field';
import { SelectedAssetField } from '../components/selected-asset-field';
import { SendMaxButton } from '../components/send-max-button';

/** What the review page needs (route state). Amounts in base units. */
export interface SendReviewState {
  asset: AssetId;
  amount: string;
  recipient: string;
  fee: string;
  nonce?: number;
}

/** Fee of a send, in the units of the asset it is paid in (CADRE on the chain, SOL on Solana). */
function useSendFee(asset: AssetId, feeOverride?: string) {
  const { data: fees } = useFees();
  if (asset === 'cadre') {
    const min = fees?.chain?.minFee ?? null;
    const fee = feeOverride && /^\d+$/.test(feeOverride) ? feeOverride : min;
    return {
      units: fee,
      min,
      label: fee === null ? 'loading' : `${formatUnits(fee, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`,
      nonce: fees?.chain?.nonce,
      error: fees?.errors.chain,
    };
  }
  const per = fees?.solana.feePerSignature ?? '5000';
  return {
    units: per,
    min: per,
    label: `${formatUnits(per, SOL_DECIMALS, 9)} native coin`,
    nonce: undefined,
  };
}

export function SendForm() {
  const { symbol } = useParams();
  const navigate = useNavigate();
  const asset: AssetId = isAssetId(symbol) ? symbol : 'cadre';
  const a = ASSETS[asset];
  const { data: b } = useBalances();
  const isPrivate = useIsPrivateMode();
  const balance = assetBalance(b, asset);
  const fee = useSendFee(asset);

  // The fee is paid in the asset itself on the agent chain and for SOL; SPL sends pay SOL.
  const feeFromBalance = asset === 'cadre' || asset === 'sol' ? BigInt(fee.units ?? '0') : 0n;
  const max =
    balance === null ? null : balance - feeFromBalance > 0n ? balance - feeFromBalance : 0n;

  const validationSchema = yup.object({
    amount: yup
      .string()
      .required('Enter an amount')
      .test('amount', 'Enter a valid amount', function (v) {
        try {
          const x = parseUnits(v ?? '', a.decimals);
          if (x <= 0n) return this.createError({ message: 'Amount must be more than 0' });
          if (balance !== null && x + feeFromBalance > balance)
            return this.createError({ message: 'Insufficient balance' });
          return true;
        } catch (e) {
          return this.createError({ message: (e as Error).message });
        }
      }),
    recipient: yup
      .string()
      .required('Enter a recipient')
      .test('addr', 'Not a valid address', function (v) {
        if (!v) return false;
        // Cadre chain: Cx (checksummed or lowercase) or legacy base58; Solana: base58 only
        if (asset !== 'cadre') return isSolanaAddress(v);
        const bad = chainAddressError(v);
        return bad ? this.createError({ message: bad }) : true;
      }),
    fee: yup
      .string()
      .test('fee', 'Fee is below the network minimum', v =>
        asset !== 'cadre' || !v || !fee.min ? true : /^\d+$/.test(v) && BigInt(v) >= BigInt(fee.min)
      ),
  });

  const initialValues: SendFormValues = { amount: '', recipient: '', fee: '', symbol: asset };

  function onSubmit(v: SendFormValues) {
    const state: SendReviewState = {
      asset,
      amount: parseUnits(v.amount, a.decimals).toString(),
      recipient: v.recipient.trim(),
      fee: asset === 'cadre' && v.fee ? v.fee : (fee.units ?? '0'),
      nonce: fee.nonce,
    };
    void navigate(RouteUrls.SendCryptoAssetReview.replace(':symbol', asset), { state });
  }

  return (
    <>
      <PageHeader title="Send" />
      <Content>
        <Page>
          <Formik
            initialValues={initialValues}
            onSubmit={onSubmit}
            validationSchema={validationSchema}
            validateOnBlur
            validateOnChange={false}
            validateOnMount={false}
          >
            {props => (
              <Form>
                <Card
                  dataTestId={SendCryptoAssetSelectors.SendForm}
                  footer={
                    <ButtonRow>
                      <Button
                        aria-busy={props.isValidating}
                        data-testid={SendCryptoAssetSelectors.PreviewSendTxBtn}
                        type="submit"
                        fullWidth
                      >
                        Continue
                      </Button>
                      <AvailableBalance
                        balance={
                          balance === null
                            ? '-'
                            : `${formatFixed(balance, a.decimals, 4)} ${a.symbol}`
                        }
                        isPrivate={isPrivate}
                      />
                    </ButtonRow>
                  }
                >
                  <Flex
                    width="100%"
                    flexDirection="column"
                    marginBottom={{ base: 'unset', sm: '33px' }}
                  >
                    <AmountField
                      symbol={a.symbol}
                      autofocus
                      bottomInputOverlay={
                        <SendMaxButton
                          sendMaxBalance={
                            max === null
                              ? null
                              : formatUnits(max, a.decimals, a.decimals).replace(/,/g, '')
                          }
                        />
                      }
                    />
                    <SelectedAssetField
                      icon={<AssetAvatar asset={asset} />}
                      name={`${a.name} on ${a.network}`}
                      symbol={a.symbol}
                    />
                    <RecipientAddressTypeField
                      name="recipient"
                      placeholder="Recipient address"
                      rightLabel={
                        <SelectAccountButton
                          onClick={() => navigate(RouteUrls.SendCryptoAssetFormRecipientAccounts)}
                        />
                      }
                    />
                    {props.touched.recipient && props.errors.recipient && (
                      <Box textStyle="caption.01" color="red.action-primary-default">
                        {props.errors.recipient}
                      </Box>
                    )}
                    <Box mt="space.04" width="100%">
                      <FeeRow
                        value={sendFeeLabel(asset, props.values.fee, fee)}
                        tooltip={
                          asset === 'cadre'
                            ? 'Paid to the miner of the block that includes it. The network minimum is min_fee.'
                            : 'Network base fee per signature.'
                        }
                        editable={asset === 'cadre'}
                        minFeeUnits={fee.min ?? undefined}
                      />
                    </Box>
                    {props.errors.fee && (
                      <Box textStyle="caption.01" color="red.action-primary-default" mt="space.02">
                        {props.errors.fee}
                      </Box>
                    )}
                  </Flex>
                </Card>
                <Outlet />
              </Form>
            )}
          </Formik>
        </Page>
      </Content>
    </>
  );
}

function sendFeeLabel(asset: AssetId, custom: string, fee: ReturnType<typeof useSendFee>): string {
  if (asset === 'cadre' && custom && /^\d+$/.test(custom))
    return `${formatUnits(custom, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`;
  return fee.label;
}
