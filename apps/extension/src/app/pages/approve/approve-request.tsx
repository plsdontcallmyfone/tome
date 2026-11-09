// Approval window (window.ethereum, the Solana Wallet Standard wallet, and tome's own pages),
// built from
// The wallet's approver screens: ConnectAccountLayout for connect, TransactionWrapper +
// Approver sections for signing, with the decoded summary from src/shared/tome/summary.ts.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';

import { Approver, Button, Callout } from '@kit/ui';
import { Box, Stack, styled } from 'kit-styles/jsx';

import { originWarnings } from '@shared/tome/summary';
import type { ApprovalRequest } from '@shared/tome/types';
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
import { call } from '@app/query/tome/api';
import { useWalletState } from '@app/query/tome/hooks';
import { AccountAvatar } from '@app/ui/components/account/account-avatar/account-avatar';

const TITLES: Record<ApprovalRequest['kind'], string> = {
  connect: 'Connect app',
  'solana-sign': 'Sign transaction (Solana)',
  'solana-sign-send': 'Approve transaction (Solana)',
  'solana-message': 'Sign message (Solana)',
  'evm-message': 'Sign message (EVM)',
  'evm-typed-data': 'Sign request (EVM)',
  'login-message': 'Sign in to tome',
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

  // evm-* requests carry the EVM address; the rest the Solana address
  const same = (a: { address: string; evmAddress?: string }) =>
    a.address === req.account || a.evmAddress?.toLowerCase() === req.account.toLowerCase();
  const account = st?.accounts.find(same);
  const accountIndex = Math.max(0, st?.accounts.findIndex(same) ?? 0);
  const accountRow = (
    <AccountListItemLayout
      accountAddresses={accountAddresses(account?.address ?? req.account, account?.evmAddress)}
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
  const originNotes = req.internal
    ? []
    : [
        ...(insecureOrigin(req.origin) ? ['This site is not using HTTPS.'] : []),
        ...originWarnings(req.origin),
      ];
  // tome's own pages (side panel, wallet) ask through the same window; say so instead of a URL
  // the UI kit parses requester as a URL and shows its hostname, so tome's own requests read "tome"
  const requester = req.internal ? 'https://tome' : req.origin;
  const warning =
    originNotes.length || req.internal ? (
      <Box px="space.05" pb="space.03">
        {req.internal && (
          <Callout variant="info" data-testid="approval-internal" mb="space.02">
            This request comes from tome itself, not from a website.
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
          `See your ${(req.chains ?? [])
            .map(c => (c === 'solana' ? 'Solana' : 'EVM'))
            .join(' and ')} address`,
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
      <Approver requester={requester} width="100%">
        <TransactionHeader
          title={TITLES[req.kind]}
          onPressRequestedByLink={e => {
            e.preventDefault();
            if (!req.internal) openInNewTab(req.origin);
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
          <Approver.Subheader>Signing with</Approver.Subheader>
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
