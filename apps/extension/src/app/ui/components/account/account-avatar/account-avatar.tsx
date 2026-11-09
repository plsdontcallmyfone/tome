import { memo } from 'react';

import { Box, Circle, CircleProps } from 'cadre-styles/jsx';

import { logoBg } from '@app/components/asset-avatar';
import { LOGO_URL } from '@app/components/wordmark/wordmark';

const getAccountNumber = (index: number) => {
  // Always return account number on the avatar
  return String(index + 1);
};

interface AccountAvatarProps extends CircleProps {
  name: string;
  publicKey: string;
  index: number;
}
export const AccountAvatar = memo(
  ({ name, publicKey: _publicKey, index, ...props }: AccountAvatarProps) => (
    <Circle position="relative" size="40px" flexShrink={0} bg={logoBg} {...props}>
      <img src={LOGO_URL} alt={name} width="40" height="40" style={{ borderRadius: '50%' }} />
      <Box
        position="absolute"
        bottom="-2px"
        right="-2px"
        minWidth="16px"
        height="16px"
        px="space.01"
        borderRadius="round"
        bg="ink.text-primary"
        color="ink.background-primary"
        textStyle="label.03"
        display="flex"
        alignItems="center"
        justifyContent="center"
      >
        {getAccountNumber(index)}
      </Box>
    </Circle>
  )
);
