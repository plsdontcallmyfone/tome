import { Stack, styled } from 'cadre-styles/jsx';

import { Button, Sheet, SheetHeader } from '@cadre/ui';

import { explorerLink } from '@shared/cadre/remote-config/effective';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { openInNewTab } from '@app/common/utils/open-in-new-tab';
import { InfoCardRow, InfoCardSeparator } from '@app/components/info-card/info-card';
import { useToast } from '@app/features/toasts/use-toast';
import { useRemoteConfig, useWalletState } from '@app/query/cadre/hooks';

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
  const { data: cfg } = useRemoteConfig();
  const netId = useWalletState().data?.network.id;
  // explorer link only when the signed config names an explorer for this network
  const explorer = cfg && netId && firstId ? explorerLink(cfg, netId, firstId) : null;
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
