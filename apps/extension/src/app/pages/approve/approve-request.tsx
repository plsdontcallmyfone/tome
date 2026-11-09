// dApp approval popup (window.cadre and the Solana Wallet Standard wallet), built from
// The wallet's approver screens: ConnectAccountLayout for connect, TransactionWrapper +
// Approver sections for signing, with the decoded summary from src/shared/cadre/summary.ts.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';

import { Box, Stack, styled } from 'cadre-styles/jsx';

import { Approver, Button, Callout } from '@cadre/ui';

import { CHAIN_NAME } from '@shared/cadre/constants';
import { originWarnings } from '@shared/cadre/summary';
import type { ApprovalRequest } from '@shared/cadre/types';
import { closeWindow } from '@shared/utils';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';
import { accountAddresses } from '@app/components/account/account-addresses';
import { AccountListItemLayout } from '@app/components/account/account-list-item.layout';
import { AccountNameLayout } from '@app/components/account/account-name';
import { ConnectAccountLayout } from '@app/components/connect-account/connect-account.layout';
import { InfoCardRow } from '@app/components/info-card/info-card';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { getTransactionActions } from '@app/components/rpc-transaction-request/get-transaction-actions';
import { TransactionHeader } from '@app/components/rpc-transaction-request/transaction-header';
import { TransactionWrapper } from '@app/components/rpc-transaction-request/transaction-wrapper';
import { call } from '@app/query/cadre/api';
import { useWalletState } from '@app/query/cadre/hooks';
import { AccountAvatar } from '@app/ui/components/account/account-avatar/account-avatar';

const TITLES: Record<ApprovalRequest['kind'], string> = {
  connect: 'Connect app',
  'solana-sign': 'Sign transaction (Native)',
  'solana-sign-send': 'Approve transaction (Native)',
  'solana-message': 'Sign message (Native)',
  'cadre-sign': `Sign transaction (${CHAIN_NAME.toLowerCase()})`,
  'cadre-sign-send': `Approve transaction (${CHAIN_NAME.toLowerCase()})`,
  'cadre-message': `Sign message (${CHAIN_NAME.toLowerCase()})`,
  'cadre-dm-open': 'Read sealed messages',
};

function insecureOrigin(origin: string) {
  return origin.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin);
}

export function ApproveRequest() {
  const id = useParams().id ?? '';
  const { data: st } = useWalletState();
  const [req, setReq] = useState<ApprovalRequest | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    call<ApprovalRequest | null>('getApproval', { id }).then(setReq, e => setErr(e.message));
  }, [id]);

  async function decide(approve: boolean) {
    setBusy(true);
    try {
      await call('resolveApproval', { id, approve });
      if (!approve) return closeWindow();
      setDone(true);
      setTimeout(() => closeWindow(), 600);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  if (req === undefined && !err) return <LoadingSpinner height="600px" />;

  if (!req)
    return (
      <TransactionWrapper>
        <Approver requester="" width="100%">
          <Approver.Header title="Request unavailable" />
          <Approver.Section>
            <styled.p textStyle="body.02" data-testid="approval-expired">
              {err ?? 'The app withdrew it or it was already answered.'}
            </styled.p>
          </Approver.Section>
          <Approver.Actions
            actions={[
              <Button key="close" fullWidth variant="outline" onClick={() => closeWindow()}>
                Close
              </Button>,
            ]}
          />
        </Approver>
      </TransactionWrapper>
    );

  const account = st?.accounts.find(a => a.address === req.account);
  const accountIndex = Math.max(0, st?.accounts.findIndex(a => a.address === req.account) ?? 0);
  const accountRow = (
    <AccountListItemLayout
      accountAddresses={accountAddresses(req.account)}
      accountName={<AccountNameLayout>{account?.name ?? 'Account'}</AccountNameLayout>}
      avatar={
        <AccountAvatar index={accountIndex} name={account?.name ?? ''} publicKey={req.account} />
      }
      balanceLabel={req.network}
      index={accountIndex}
      isLoading={false}
      isSelected={false}
      onSelectAccount={() => {}}
    />
  );
  const originNotes = [
    ...(insecureOrigin(req.origin) ? ['This site is not using HTTPS.'] : []),
    ...originWarnings(req.origin),
  ];
  const warning =
    originNotes.length || req.cadreSite ? (
      <Box px="space.05" pb="space.03">
        {req.cadreSite && (
          <Callout variant="info" data-testid="approval-cadre-site" mb="space.02">
            Cadre lists this site as one of its own. The label grants nothing: check the request as
            usual.
          </Callout>
        )}
        {originNotes.map(w => (
          <Callout key={w} variant="warning" data-testid="approval-origin-warning" mb="space.02">
            {w}
          </Callout>
        ))}
      </Box>
    ) : null;

  if (req.kind === 'connect')
    return (
      <ConnectAccountLayout
        requester={req.origin}
        switchAccount={accountRow}
        warning={
          <>
            {warning}
            {st?.locked && (
              <Box px="space.05" pb="space.03">
                <Callout variant="warning">Unlock the wallet, then retry from the app.</Callout>
              </Box>
            )}
          </>
        }
        permissions={[
          `See your address on ${(req.chains ?? [])
            .map(c => (c === 'solana' ? 'Native' : CHAIN_NAME))
            .join(' and ')}`,
          'Ask you to sign transactions and messages',
          'Nothing moves without a new approval',
        ]}
        onDeny={() => decide(false)}
        onUserApprovesGetAddresses={async () => {
          await call('resolveApproval', { id, approve: true });
        }}
        onClickRequestedByLink={() => openInNewTab(req.origin)}
      />
    );

  const s = req.summary;
  return (
    <TransactionWrapper>
      <Approver requester={req.origin} width="100%">
        <TransactionHeader
          title={TITLES[req.kind]}
          onPressRequestedByLink={e => {
            e.preventDefault();
            openInNewTab(req.origin);
          }}
        />
        {warning}
        {s && (
          <Approver.Section>
            <styled.span textStyle="heading.05" data-testid="approval-headline">
              {s.headline}
            </styled.span>
            {s.notes?.map(n => (
              <Callout key={n} variant="info" mt="space.03" data-testid="approval-note">
                {n}
              </Callout>
            ))}
            {s.warnings.map(w => (
              <Callout key={w} variant="warning" mt="space.03">
                {w}
              </Callout>
            ))}
          </Approver.Section>
        )}
        {s?.sections.map(sec => (
          <Approver.Section key={sec.title}>
            <Approver.Subheader>{sec.title}</Approver.Subheader>
            <Stack gap="space.03" pb="space.03">
              {sec.rows.map((r, i) => (
                <InfoCardRow key={`${i}:${r.label}`} title={r.label} value={r.value} />
              ))}
            </Stack>
          </Approver.Section>
        ))}
        <Approver.Section>
          <Approver.Subheader>
            {req.kind === 'cadre-dm-open' ? 'Account' : 'Signing with'}
          </Approver.Subheader>
          <Box mb="space.03">{accountRow}</Box>
        </Approver.Section>
        {st?.locked && (
          <Box px="space.05">
            <Callout variant="warning">The wallet locked: close this window and retry.</Callout>
          </Box>
        )}
        {err && (
          <Box px="space.05">
            <Callout variant="error">{err}</Callout>
          </Box>
        )}
        <Approver.Actions
          actions={getTransactionActions({
            isLoading: false,
            isError: !!st?.locked,
            isBroadcasting: busy && !done,
            isSubmitted: done,
            onCancel: () => decide(false),
            onApprove: () => decide(true),
          })}
        />
      </Approver>
    </TransactionWrapper>
  );
}
