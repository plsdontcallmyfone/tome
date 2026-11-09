import type { ReactNode } from 'react';

import { Circle, CircleProps } from 'cadre-styles/jsx';

interface TransactionTypeIconWrapperProps extends CircleProps {
  bg?: any;
  icon: ReactNode;
}
export function TransactionTypeIconWrapper({
  bg,
  icon,
  ...props
}: TransactionTypeIconWrapperProps) {
  return (
    <Circle
      bg={bg ?? 'ink.text-primary'}
      border="background"
      bottom="-2px"
      color="ink.background-primary"
      position="absolute"
      right="-9px"
      size="21px"
      {...props}
    >
      {icon}
    </Circle>
  );
}
