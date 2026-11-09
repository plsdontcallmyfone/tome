import { Box, Flex } from 'cadre-styles/jsx';

import {
  BulletSeparator,
  Caption,
  ItemLayout,
  Pressable,
  SkeletonLoader,
  shimmerStyles,
} from '@cadre/ui';

import { PrivateTextLayout } from '@app/components/privacy/private-text.layout';

interface CryptoAssetItemLayoutProps {
  /** formatted balance, e.g. "1,250.5" */
  balance: string;
  balanceSuffix?: string;
  captionLeft: string;
  captionRight?: React.ReactNode;
  icon: React.ReactNode;
  isLoading?: boolean;
  isLoadingAdditionalData?: boolean;
  isPrivate?: boolean;
  onSelectAsset?(): void;
  titleLeft: string;
  titleRightBulletInfo?: React.ReactNode;
  dataTestId: string;
}
export function CryptoAssetItemLayout({
  balance,
  balanceSuffix,
  captionLeft,
  captionRight,
  icon,
  isLoading = false,
  isLoadingAdditionalData = false,
  isPrivate = false,
  onSelectAsset,
  titleLeft,
  titleRightBulletInfo,
  dataTestId,
}: CryptoAssetItemLayoutProps) {
  const titleRight = (
    <SkeletonLoader width="126px" isLoading={isLoading}>
      <Flex alignItems="center" gap="space.02" textStyle="label.02">
        <BulletSeparator>
          <PrivateTextLayout
            isPrivate={isPrivate}
            data-state={isLoadingAdditionalData ? 'loading' : undefined}
            className={shimmerStyles}
          >
            {balance} {balanceSuffix}
          </PrivateTextLayout>
          {titleRightBulletInfo}
        </BulletSeparator>
      </Flex>
    </SkeletonLoader>
  );

  const right = (
    <SkeletonLoader width="78px" isLoading={isLoading}>
      <Flex alignItems="center" color="ink.text-subdued" gap="space.02">
        <Caption>{captionRight}</Caption>
      </Flex>
    </SkeletonLoader>
  );

  const content = (
    <ItemLayout
      img={icon}
      titleLeft={titleLeft}
      captionLeft={captionLeft}
      titleRight={titleRight}
      captionRight={right}
    />
  );

  if (onSelectAsset)
    return (
      <Pressable data-testid={dataTestId} onClick={onSelectAsset} my="space.02">
        {content}
      </Pressable>
    );

  return (
    <Box my="space.02" data-testid={dataTestId}>
      {content}
    </Box>
  );
}
