import { SwapSelectors } from '@tests/selectors/swap.selectors';

import { ItemLayout, Pressable } from '@cadre/ui';

import { formatUnits } from '@shared/cadre/constants';
import type { SwapAssetId } from '@shared/models/form.model';

import { AssetAvatar } from '@app/components/asset-avatar';
import { useBalances } from '@app/query/cadre/hooks';

import { swapAsset, swapBalance } from '../../../swap.assets';

interface SwapAssetItemProps {
  asset: SwapAssetId;
  onClick(): void;
}
export function SwapAssetItem({ asset, onClick }: SwapAssetItemProps) {
  const { data: b } = useBalances();
  const a = swapAsset(asset);
  const bal = swapBalance(b, asset);
  return (
    <Pressable
      data-testid={`${SwapSelectors.SwapAssetListItem}-${asset}`}
      onClick={onClick}
      my="space.02"
    >
      <ItemLayout
        img={<AssetAvatar asset={asset} />}
        titleLeft={a.name}
        captionLeft={a.network}
        titleRight={bal === null ? '' : formatUnits(bal, a.decimals, 4)}
        captionRight={a.symbol}
      />
    </Pressable>
  );
}
