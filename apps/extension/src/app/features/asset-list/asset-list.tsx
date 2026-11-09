import { Stack } from 'kit-styles/jsx';

import { formatFixed, formatUsd, toUsd } from '@shared/tome/constants';

import { AssetAvatar } from '@app/components/asset-avatar';
import { CryptoAssetItemError } from '@app/components/crypto-asset-item/crypto-asset-item-error';
import { CryptoAssetItemLayout } from '@app/components/crypto-asset-item/crypto-asset-item.layout';
import { ASSETS, type AssetId, LISTED_ASSETS, assetBalance } from '@app/query/tome/assets';
import { useBalances, usePrices } from '@app/query/tome/hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

interface AssetListProps {
  onSelectAsset?(asset: AssetId): void;
}

/** The wallet's asset list: SOL on Solana. Hyperliquid balances are in the Hyperliquid tab. */
export function AssetList({ onSelectAsset }: AssetListProps) {
  const balances = useBalances();
  const { data: prices } = usePrices();
  const isPrivate = useIsPrivateMode();
  const b = balances.data;

  return (
    <Stack data-testid="asset-list">
      {LISTED_ASSETS.map(id => {
        const a = ASSETS[id];
        const err = b?.errors.solana;
        const value = assetBalance(b, id);
        const price = prices?.solUsd;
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
              price != null ? formatUsd(toUsd(value ?? 0n, a.decimals, price)) : undefined
            }
            isLoading={balances.isLoading}
            isPrivate={isPrivate}
            onSelectAsset={onSelectAsset ? () => onSelectAsset(id) : undefined}
          />
        );
      })}
    </Stack>
  );
}
