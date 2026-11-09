import { Stack, styled } from 'cadre-styles/jsx';

import { formatFixed, formatUsd, toUsd } from '@shared/cadre/constants';

import { AssetAvatar } from '@app/components/asset-avatar';
import { BridgeTransferItem } from '@app/components/bridge-transfer-item/bridge-transfer-item';
import { CryptoAssetItemError } from '@app/components/crypto-asset-item/crypto-asset-item-error';
import { CryptoAssetItemLayout } from '@app/components/crypto-asset-item/crypto-asset-item.layout';
import { ASSETS, type AssetId, LISTED_ASSETS, assetBalance } from '@app/query/cadre/assets';
import { useBalances, usePendingTransfers, usePrices } from '@app/query/cadre/hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

/** home's network filter: the Cadre chain asset, the Solana ones, or all */
export type AssetNetworkFilter = 'all' | 'cadre' | 'solana';
const inFilter = (id: AssetId, f: AssetNetworkFilter) =>
  f === 'all' || (f === 'cadre' ? id === 'cadre' : id !== 'cadre');

interface AssetListProps {
  onSelectAsset?(asset: AssetId): void;
  filter?: AssetNetworkFilter;
  /** show bridge transfers in flight under the assets (home) */
  showPending?: boolean;
}

/** The wallet's asset list for our three assets: agent-chain CADRE, Solana CADRE, SOL. */
export function AssetList({ onSelectAsset, showPending = false, filter = 'all' }: AssetListProps) {
  const balances = useBalances();
  const { data: prices } = usePrices();
  const pending = usePendingTransfers();
  const isPrivate = useIsPrivateMode();
  const b = balances.data;
  const inFlight = (pending.data ?? []).filter(p => p.stage !== 'done' && p.stage !== 'failed');

  return (
    <Stack data-testid="asset-list">
      {LISTED_ASSETS.filter(id => inFilter(id, filter)).map(id => {
        const a = ASSETS[id];
        const err = id === 'cadre' ? b?.errors.chain : b?.errors.solana;
        const value = assetBalance(b, id);
        const price = id === 'sol' ? prices?.solUsd : prices?.cadreUsd;
        if (b && err && value === null)
          return (
            <CryptoAssetItemError
              key={id}
              title={a.name}
              caption={a.network}
              icon={<AssetAvatar asset={id} />}
              onRefetch={() => balances.refetch()}
            />
          );
        return (
          <CryptoAssetItemLayout
            key={id}
            dataTestId={`asset-${id}`}
            icon={<AssetAvatar asset={id} />}
            titleLeft={a.name}
            captionLeft={a.network}
            balance={value === null ? '0' : formatFixed(value, a.decimals, 4)}
            balanceSuffix={a.symbol}
            captionRight={
              price != null
                ? formatUsd(toUsd(value ?? 0n, a.decimals, price))
                : id === 'cadre' && b?.chain
                  ? `height ${b.chain.height.toLocaleString('en-US')}`
                  : id === 'spl' && b?.mint
                    ? 'Native token'
                    : undefined
            }
            isLoading={balances.isLoading}
            isPrivate={isPrivate}
            onSelectAsset={onSelectAsset ? () => onSelectAsset(id) : undefined}
          />
        );
      })}
      {showPending && inFlight.length > 0 && (
        <>
          <styled.span textStyle="body.02" color="ink.text-subdued" mt="space.05">
            Bridge transfers in flight
          </styled.span>
          <Stack mt="space.02">
            {inFlight.map(p => (
              <BridgeTransferItem key={p.id} transfer={p} />
            ))}
          </Stack>
        </>
      )}
    </Stack>
  );
}
