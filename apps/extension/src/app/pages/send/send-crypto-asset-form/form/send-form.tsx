import { Outlet, useNavigate, useParams } from 'react-router';

import { Button } from '@kit/ui';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Form, Formik } from 'formik';
import { Box, Flex } from 'kit-styles/jsx';
import * as yup from 'yup';

import type { SendFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';
import { SOL_DECIMALS, formatFixed, formatUnits, parseUnits } from '@shared/tome/constants';
import { isSolanaAddress } from '@shared/tome/core/bytes';
import { isEvmAddress } from '@shared/tome/evm';

import { AssetAvatar } from '@app/components/asset-avatar';
import { FeeRow } from '@app/components/fee-row';
import { AvailableBalance, ButtonRow, Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { ASSETS, type AssetId, assetBalance, isAssetId } from '@app/query/tome/assets';
import { useBalances, useFees } from '@app/query/tome/hooks';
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
}

/** Fee of a SOL send: Solana's base fee per signature. */
function useSendFee() {
  const { data: fees } = useFees();
  const per = fees?.solana.feePerSignature ?? '5000';
  return {
    units: per,
    label: `${formatUnits(per, SOL_DECIMALS, 9)} SOL`,
  };
}

export function SendForm() {
  const { symbol } = useParams();
  const navigate = useNavigate();
  const asset: AssetId = isAssetId(symbol) ? symbol : 'sol';
  const a = ASSETS[asset];
  const { data: b } = useBalances();
  const isPrivate = useIsPrivateMode();
  const balance = assetBalance(b, asset);
  const fee = useSendFee();

  // a SOL send pays its fee from the same balance
  const feeFromBalance = BigInt(fee.units);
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
        if (isEvmAddress(v.trim()))
          return this.createError({
            message: 'That is an EVM (0x) address. SOL goes to a Solana address.',
          });
        return isSolanaAddress(v.trim());
      }),
  });

  const initialValues: SendFormValues = { amount: '', recipient: '', fee: '', symbol: asset };

  function onSubmit(v: SendFormValues) {
    const state: SendReviewState = {
      asset,
      amount: parseUnits(v.amount, a.decimals).toString(),
      recipient: v.recipient.trim(),
      fee: fee.units,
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
                      <FeeRow value={fee.label} tooltip="Network base fee per signature." />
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
