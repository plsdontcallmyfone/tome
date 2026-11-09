import { Button, Sheet, SheetHeader } from '@kit/ui';
import { Stack, styled } from 'kit-styles/jsx';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { openInNewTab } from '@app/common/utils/open-in-new-tab';
import { InfoCardRow, InfoCardSeparator } from '@app/components/info-card/info-card';
import { useToast } from '@app/features/toasts/use-toast';
import { useWalletState } from '@app/query/tome/hooks';

export interface TxDetail {
  title: string;
  rows: [string, string][];
}

const looksLikeId = (v: string) =>
  /^[0-9a-fA-F]{64}$/.test(v) || /^[1-9A-HJ-NP-Za-km-z]{32,90}$/.test(v);

/** Transaction detail: the wallet's sheet + info-card rows (hashes are copyable). */
export function TxDetailSheet({ detail, onClose }: { detail: TxDetail; onClose(): void }) {
  const firstId = detail.rows.find(([, v]) => looksLikeId(v))?.[1] ?? '';
  const { onCopy } = useClipboard(firstId);
  const toast = useToast();
  const net = useWalletState().data?.network;
  // Solana signatures open in the public explorer for the network's cluster
  const cluster = net?.solanaChain.split(':')[1];
  const explorer =
    firstId && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(firstId) && cluster && cluster !== 'localnet'
      ? `https://explorer.solana.com/tx/${firstId}${cluster === 'mainnet' ? '' : `?cluster=${cluster}`}`
      : null;
  return (
    <Sheet
      header={<SheetHeader title={detail.title} onClose={onClose} />}
      isShowing
      onClose={onClose}
      footer={
        firstId ? (
          <Stack gap="space.02" width="100%">
            <Button
              fullWidth
              variant="outline"
              onClick={() => {
                onCopy();
                toast.success('ID copied');
              }}
            >
              Copy ID
            </Button>
            {explorer && (
              <Button
                fullWidth
                variant="ghost"
                data-testid="tx-detail-explorer"
                onClick={() => openInNewTab(explorer)}
              >
                View in explorer
              </Button>
            )}
          </Stack>
        ) : undefined
      }
    >
      <Stack px="space.05" pb="space.05" gap="space.03" data-testid="tx-detail">
        {detail.rows.map(([k, v], i) => (
          <Stack key={k} gap="space.03">
            {i > 0 && <InfoCardSeparator />}
            <InfoCardRow
              title={k}
              value={
                <styled.span
                  textStyle="label.02"
                  textAlign="right"
                  wordBreak="break-all"
                  maxWidth="230px"
                >
                  {v}
                </styled.span>
              }
            />
          </Stack>
        ))}
      </Stack>
    </Sheet>
  );
}
