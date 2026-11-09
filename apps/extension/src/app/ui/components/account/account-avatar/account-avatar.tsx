import { memo } from 'react';

import { Box, Circle, CircleProps } from 'kit-styles/jsx';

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
    <Circle
      position="relative"
      size="40px"
      flexShrink={0}
      bg="ink.component-background-default"
      color="ink.text-primary"
      textStyle="label.01"
      aria-label={name}
      {...props}
    >
      {name.trim().slice(0, 1).toUpperCase() || 'A'}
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
