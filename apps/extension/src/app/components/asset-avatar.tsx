import { Avatar } from '@cadre/ui';

import { LOGO_URL } from '@app/components/wordmark/wordmark';
import { ASSETS, type AssetId } from '@app/query/cadre/assets';

/** Token avatar: the Cadre logo on a light circle for CADRE (both chains), the plain fallback for the native coin. */
// the logo is black line art, so it sits on the light brand background in both themes
export const logoBg = '#F5F1ED';

export function AssetAvatar({ asset, size }: { asset: AssetId; size?: 'sm' | 'md' | 'lg' }) {
  const isCadre = asset === 'cadre' || asset === 'spl';
  return (
    <Avatar
      image={isCadre ? LOGO_URL : undefined}
      bg={isCadre ? logoBg : undefined}
      imageAlt={ASSETS[asset].name}
      fallback={ASSETS[asset].avatar}
      size={size}
    />
  );
}
