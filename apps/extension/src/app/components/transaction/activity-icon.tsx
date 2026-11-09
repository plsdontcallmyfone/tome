import type { ReactNode } from 'react';

import { Circle } from 'cadre-styles/jsx';

import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowsRepeatLeftRightIcon,
  FunctionIcon,
  PlusIcon,
} from '@cadre/ui';

import { TransactionTypeIconWrapper } from './transaction-type-icon-wrapper';

export type ActivityIconKind = 'in' | 'out' | 'bridge' | 'job' | 'other';
type ActivityIconStatus = 'pending' | 'preconfirmed' | 'confirmed' | 'final' | 'failed';

function glyph(kind: ActivityIconKind): ReactNode {
  const p = { color: 'ink.background-primary', variant: 'small' } as const;
  switch (kind) {
    case 'in':
      return <ArrowDownIcon {...p} />;
    case 'out':
      return <ArrowUpIcon {...p} />;
    case 'bridge':
      return <ArrowsRepeatLeftRightIcon {...p} />;
    case 'job':
      return <PlusIcon {...p} />;
    default:
      return <FunctionIcon {...p} />;
  }
}

/** The wallet's activity icon (circle + status badge) for agent-chain and Solana txs. */
export function ActivityIcon({
  kind,
  status,
}: {
  kind: ActivityIconKind;
  status: ActivityIconStatus;
}) {
  return (
    <Circle
      bg="ink.text-primary"
      color="ink.background-primary"
      flexShrink={0}
      position="relative"
      size="xl"
    >
      {glyph(kind)}
      {status !== 'confirmed' && status !== 'final' && (
        <TransactionTypeIconWrapper
          bg={
            status === 'pending' || status === 'preconfirmed'
              ? 'yellow.action-primary-default'
              : 'red.action-primary-default'
          }
          icon={null}
        />
      )}
    </Circle>
  );
}
