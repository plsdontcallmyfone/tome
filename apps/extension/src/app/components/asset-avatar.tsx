import { Avatar } from '@kit/ui';

import { ASSETS, type AssetId } from '@app/query/tome/assets';

/** Token avatar: the plain fallback letter (no token images). */
export function AssetAvatar({ asset, size }: { asset: AssetId; size?: 'sm' | 'md' | 'lg' }) {
  return <Avatar imageAlt={ASSETS[asset].name} fallback={ASSETS[asset].avatar} size={size} />;
}
