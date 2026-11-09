import { type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, Caption } from '@cadre/ui';
import { truncateMiddle } from '@cadre/utils';

import { RouteUrls } from '@shared/route-urls';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { InfoCardRow } from '@app/components/info-card/info-card';
import { InfoSection } from '@app/components/section';
import { useWalletState } from '@app/query/cadre/hooks';
import {
  type MinerStatus,
  useMinerActions,
  useNativeMiner,
  walletInstallCommand,
} from '@app/query/cadre/native-miner';

const short = (hex: string) => `${hex.slice(0, 8)}...${hex.slice(-4)}`;

function Rows({ rows, children }: { rows: [string, ReactNode][]; children?: ReactNode }) {
  return (
    <Stack gap="space.03">
      {rows.map(([k, v]) => (
        <InfoCardRow key={k} title={k} value={v} />
      ))}
      {children}
    </Stack>
  );
}

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e ?? '');
}

function InstallHost({ siteUrl, message }: { siteUrl: string; message?: string }) {
  const cmd = walletInstallCommand(siteUrl);
  const { onCopy, hasCopied } = useClipboard(cmd);
  const q = useNativeMiner();
  return (
    <Stack gap="space.03" data-testid="miner-install">
      <styled.p textStyle="caption.01" color="ink.text-subdued">
        Install the Cadre miner once, then the wallet starts and stops it. Run this in a terminal on
        this computer (macOS arm64 or Linux): it builds the miner and lets this wallet, and only
        this wallet, control it.
      </styled.p>
      {cmd ? (
        <>
          <styled.span textStyle="label.02" wordBreak="break-all" data-testid="miner-command">
            {cmd}
          </styled.span>
          <Button size="sm" variant="outline" onClick={onCopy} data-testid="miner-copy">
            {hasCopied ? 'Copied' : 'Copy command'}
          </Button>
        </>
      ) : (
        <Callout variant="info" data-testid="mining-no-site">
          No Cadre site URL for this network, so there is no installer link to show. Add the site
          URL to this network (Change network, Edit).
        </Callout>
      )}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => q.refetch()}
        aria-busy={q.isFetching}
        data-testid="miner-check-again"
      >
        I ran it, check again
      </Button>
      {message && <Caption wordBreak="break-word">Chrome said: {message}</Caption>}
    </Stack>
  );
}

function Running({ s, account }: { s: MinerStatus; account: string }) {
  const navigate = useNavigate();
  const { start, stop } = useMinerActions();
  const st = useWalletState().data;
  const cfg = s.config;
  const stats = s.log?.stats;
  const job = s.log?.job;
  const blocks = s.log?.blocks ?? [];
  const forOther = cfg && cfg.payout !== account;
  const rate = stats ? Number(stats.nonces_per_s ?? 0) : null;
  return (
    <Stack gap="space.03" data-testid="miner-running">
      <Rows
        rows={[
          ['Status', <Badge key="b" label="Mining" variant="success" />],
          ['Pays', cfg ? truncateMiddle(cfg.payout, 4) : 'unknown'],
          ['Mode', cfg?.pool ? `Pool ${cfg.pool}` : 'Solo'],
          ['Threads', `${cfg?.threads ?? '?'} of ${s.cores}`],
          ['Speed', rate === null ? 'starting' : `${rate.toFixed(2)} nonces/s`],
          ['Height', stats?.height !== undefined ? String(stats.height) : 'starting'],
          ['Blocks this run', String(blocks.length)],
        ]}
      />
      {job?.job && (
        <styled.button
          textAlign="left"
          cursor="pointer"
          onClick={() => navigate(RouteUrls.JobDetail.replace(':jobId', job.job))}
          data-testid="miner-job"
        >
          <Caption>
            Working on {job.kind === 'segment' ? 'an inference segment' : 'an AI job'}{' '}
            {short(job.job)} ({job.m} x {job.n}): open the job
          </Caption>
        </styled.button>
      )}
      {blocks.slice(0, 5).map(b => (
        <Caption key={b.block_hash ?? b.hash ?? b.height} data-testid="miner-block">
          Block {Number(b.height).toLocaleString('en-US')}:{' '}
          {b.job ? `paid job ${short(String(b.job))}` : 'fallback work'}
        </Caption>
      ))}
      {s.log?.errors?.[0] && (
        <Caption color="ink.text-subdued" wordBreak="break-word">
          Last miner warning: {String(s.log.errors[0].error)}
        </Caption>
      )}
      {forOther && (
        <Callout variant="warning" data-testid="miner-other-account">
          The miner pays {truncateMiddle(cfg.payout, 4)}, not the account selected now.
        </Callout>
      )}
      <HStack gap="space.02">
        <Button
          flex={1}
          size="sm"
          variant="outline"
          onClick={() => stop.mutate()}
          aria-busy={stop.isPending}
          data-testid="miner-stop"
        >
          Stop mining
        </Button>
        {forOther && st && (
          <Button
            flex={1}
            size="sm"
            onClick={() =>
              start.mutate({
                payout: account,
                threads: cfg.threads,
                rpc: [st.network.chainRpc],
                pool: st.network.miningPool || undefined,
              })
            }
            data-testid="miner-switch"
          >
            Pay this account
          </Button>
        )}
      </HStack>
      {(stop.error || start.error) && (
        <Callout variant="error">{errorText(stop.error ?? start.error)}</Callout>
      )}
    </Stack>
  );
}

function Stopped({ s, account }: { s: MinerStatus; account: string }) {
  const { start } = useMinerActions();
  const st = useWalletState().data;
  const [threads, setThreads] = useState(() => Math.max(1, Math.floor(s.cores / 2)));
  const tail = s.log?.raw_tail?.[0];
  const net = st?.network;
  return (
    <Stack gap="space.03" data-testid="miner-stopped">
      <Rows
        rows={[
          ['Status', <Badge key="b" label="Stopped" variant="info" />],
          ['Pays', truncateMiddle(account, 4)],
          ['Mode', net?.miningPool ? `Pool ${net.miningPool}` : 'Solo'],
        ]}
      >
        <HStack justifyContent="space-between">
          <styled.span textStyle="label.02">Threads</styled.span>
          <HStack gap="space.02">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setThreads(t => Math.max(1, t - 1))}
              data-testid="miner-threads-down"
            >
              -
            </Button>
            <styled.span textStyle="label.02" data-testid="miner-threads">
              {threads} of {s.cores}
            </styled.span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setThreads(t => Math.min(s.cores, t + 1))}
              data-testid="miner-threads-up"
            >
              +
            </Button>
          </HStack>
        </HStack>
      </Rows>
      <Button
        size="sm"
        disabled={!net}
        aria-busy={start.isPending}
        onClick={() =>
          net &&
          start.mutate({
            payout: account,
            threads,
            rpc: [net.chainRpc],
            pool: net.miningPool || undefined,
          })
        }
        data-testid="miner-start"
      >
        Start mining
      </Button>
      <Caption>
        Blocks pay this account directly. The wallet sends the miner the address only, never a key.
        The miner keeps running when the wallet is closed; stop it here.
      </Caption>
      {start.error && <Callout variant="error">{errorText(start.error)}</Callout>}
      {tail && <Caption wordBreak="break-word">Last run ended with: {tail}</Caption>}
    </Stack>
  );
}

/** Start, stop and watch pearl-miner on this computer for the selected account. */
export function MinerControl({ siteUrl }: { siteUrl: string }) {
  const q = useNativeMiner();
  const { connect } = useMinerActions();
  const account = useWalletState().data?.selected?.address;
  const d = q.data;
  if (!account) return null;

  let body;
  if (q.error) body = <Callout variant="error">{errorText(q.error)}</Callout>;
  else if (!d) body = <Caption>Looking for the miner on this computer</Caption>;
  else if (d.kind === 'no-permission')
    body = (
      <Stack gap="space.03">
        <styled.p textStyle="caption.01" color="ink.text-subdued">
          Mine CADRE on this computer. Its processor does the matrix work of paid AI jobs as proof
          of work, and each block it finds pays this account. The miner runs outside the browser;
          the wallet starts it, stops it and shows what it is doing.
        </styled.p>
        <Button
          size="sm"
          onClick={() => connect.mutate()}
          aria-busy={connect.isPending}
          data-testid="miner-connect"
        >
          Connect the miner
        </Button>
        {connect.error && <Callout variant="error">{errorText(connect.error)}</Callout>}
      </Stack>
    );
  else if (d.kind === 'no-host') body = <InstallHost siteUrl={siteUrl} message={d.message} />;
  else if (!d.status.miner_installed)
    body = <InstallHost siteUrl={siteUrl} message={`no miner at ${d.status.miner_path}`} />;
  else if (d.status.running) body = <Running s={d.status} account={account} />;
  else body = <Stopped s={d.status} account={account} />;

  return (
    <InfoSection title="Mine on this computer" testId="miner-control">
      {body}
    </InfoSection>
  );
}
