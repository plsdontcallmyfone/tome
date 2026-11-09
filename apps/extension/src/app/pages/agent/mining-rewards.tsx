import { Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, Caption } from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { openInNewTab } from '@app/common/utils/open-in-new-tab';
import { InfoCardAssetValue, InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { TransactionItemLayout } from '@app/components/transaction-item/transaction-item.layout';
import { ActivityIcon } from '@app/components/transaction/activity-icon';
import { PageHeader } from '@app/features/container/headers/page.header';
import { MinerControl } from '@app/features/mining/miner-control';
import {
  type MiningInfoState,
  useMiningInfo,
  useMiningRewards,
  useWalletState,
} from '@app/query/cadre/hooks';

const nat = (v: string) => `${formatUnits(v, NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;

function StartMining({ siteUrl, guideUrl }: { siteUrl: string; guideUrl: string }) {
  const cmd = siteUrl ? `curl -fsSL ${siteUrl}/install-miner.sh | bash` : '';
  const { onCopy, hasCopied } = useClipboard(cmd);
  return (
    <InfoSection title="Mine on a server" testId="mining-start">
      <styled.p textStyle="caption.01" color="ink.text-subdued">
        For an always-on machine without this wallet. The installer builds the miner, makes its own
        payout key in ~/.cadre/miner-key.json and installs a service. To see that key's rewards
        here, import the file in Switch account, Import key (it is a JSON byte array).
      </styled.p>
      {cmd ? (
        <>
          <styled.span textStyle="label.02" wordBreak="break-all" data-testid="mining-command">
            {cmd}
          </styled.span>
          <Stack gap="space.02">
            <Button size="sm" variant="outline" onClick={onCopy} data-testid="mining-copy">
              {hasCopied ? 'Copied' : 'Copy command'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => openInNewTab(guideUrl || `${siteUrl}/mine`)}
            >
              Mining guide on the Cadre site
            </Button>
          </Stack>
        </>
      ) : (
        <Callout variant="info" data-testid="mining-no-site">
          No Cadre site URL for this network, so there is no installer link to show. The installer
          is served by the Cadre site at /install-miner.sh; add the site URL to this network (Change
          network, Edit).
        </Callout>
      )}
    </InfoSection>
  );
}

function NetworkMining({ s }: { s: MiningInfoState | undefined }) {
  if (!s) return null;
  if (!s.configured)
    return (
      <Callout variant="info" title="Network figures unavailable" data-testid="mining-unconfigured">
        {s.message}
      </Callout>
    );
  const m = s.mining.ok ? s.mining.v : null;
  const me = s.miner.ok ? s.miner.v : null;
  return (
    <>
      {me ? (
        <InfoSection
          title="This account as a miner (all time)"
          testId="mining-me"
          rows={[
            [
              'Blocks',
              `${me.blocks?.total ?? 0} (${me.blocks?.paid_job ?? 0} paid, ${me.blocks?.fallback ?? 0} fallback)`,
            ],
            ['Subsidy', nat(String(me.subsidy ?? '0'))],
            ['Fees', `${formatUnits(String(me.fees ?? '0'), NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`],
            ['Matured', nat(String(me.matured ?? '0'))],
            [
              'Maturing',
              `${formatUnits(String(me.immature ?? '0'), NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`,
            ],
            ...(me.index_complete === false
              ? [['Index', 'still catching up'] as [string, string]]
              : []),
          ]}
        />
      ) : (
        <Callout variant="error">{!s.miner.ok ? s.miner.message : ''}</Callout>
      )}
      {m ? (
        <InfoSection
          title="Network"
          testId="mining-network"
          rows={[
            [
              'Height',
              `${m.chain?.height ?? 'not reported'} (final ${m.chain?.finalized_height ?? 'not reported'})`,
            ],
            ['Max subsidy per block', nat(String(m.subsidy_now?.max_per_block ?? '0'))],
            ['Mining pool', nat(String(m.mining_pool?.balance ?? '0'))],
            ['Target block time', `${((m.params?.target_block_time_ms ?? 0) / 1000).toFixed(0)} s`],
            ['Rewards mature after', `${m.chain?.finality_k ?? 'not reported'} blocks`],
          ]}
        >
          {m.subsidy_now?.rule && <Caption wordBreak="break-word">{m.subsidy_now.rule}</Caption>}
        </InfoSection>
      ) : (
        <Callout variant="error">{!s.mining.ok ? s.mining.message : ''}</Callout>
      )}
      <InfoCardSeparator />
      <StartMining siteUrl={s.siteUrl} guideUrl={s.guideUrl} />
    </>
  );
}

/** Coinbase receipts of blocks this account mined (getBlock: fees, subsidy, maturity at +K). */
export function MiningRewardsPage() {
  const q = useMiningRewards();
  const info = useMiningInfo();
  const net = useWalletState().data?.network;
  const siteUrl = (net?.siteUrl ?? '').trim().replace(/\/+$/, '');
  const r = q.data;
  return (
    <>
      <PageHeader title="Mining" />
      <Content>
        <Page>
          <Card contentStyle={{ p: 'space.00' }} dataTestId="mining-rewards">
            <Stack px="space.06" pt="space.05">
              <MinerControl siteUrl={siteUrl} />
              <InfoCardSeparator />
            </Stack>
            {q.isLoading && <LoadingSpinner height="200px" />}
            {q.error && (
              <Callout variant="error" m="space.05">
                {q.error.message}
              </Callout>
            )}
            {r && (
              <>
                <InfoCardAssetValue
                  value={formatUnits(r.totals.maturedReward, NATIVE_DECIMALS, 4)}
                  symbol={TOKEN_SYMBOL}
                />
                <Caption textAlign="center" mb="space.04">
                  Matured reward, credited after {r.finalityK} blocks
                </Caption>
                <Stack px="space.06" pb="space.06" gap="space.03">
                  <NetworkMining s={info.data} />
                  <InfoCardSeparator />
                  <InfoSection
                    title="Recent blocks scanned on this device"
                    testId="rewards-summary"
                    rows={[
                      ['Blocks mined', `${r.totals.blocks} (${r.totals.jobBlocks} job blocks)`],
                      [
                        'Matured',
                        `${r.totals.maturedBlocks} blocks, ${nat(r.totals.maturedReward)}`,
                      ],
                      [
                        'Maturing',
                        `${r.totals.immatureBlocks} blocks, ${nat(r.totals.immatureReward)}`,
                      ],
                      ['Fees (matured)', nat(r.totals.maturedFees)],
                      ['Scanned heights', `${r.scanned.from} to ${r.scanned.to}`],
                    ]}
                  />
                  <InfoCardSeparator />
                  {r.blocks.length === 0 && (
                    <Caption py="space.04">
                      No block in the scanned range was mined by this account.
                    </Caption>
                  )}
                  {r.blocks.map(blk => (
                    <TransactionItemLayout
                      key={blk.hash}
                      openTxLink={() => {}}
                      txIcon={
                        <ActivityIcon kind="job" status={blk.matured ? 'confirmed' : 'pending'} />
                      }
                      txTitle={`Block ${blk.height.toLocaleString('en-US')}`}
                      txCaption={blk.jobBlock ? 'Job block' : 'Fallback block'}
                      txStatus={
                        <Badge
                          label={blk.matured ? 'Matured' : `${blk.confirmations} / ${r.finalityK}`}
                          variant={blk.matured ? 'success' : 'warning'}
                        />
                      }
                      txValue={blk.reward !== undefined ? nat(blk.reward) : nat(blk.fees)}
                    />
                  ))}
                </Stack>
              </>
            )}
          </Card>
        </Page>
      </Content>
    </>
  );
}
