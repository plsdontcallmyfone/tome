import { useQuery } from '@tanstack/react-query';

import type { Network } from '@shared/cadre/networks';

import { call } from '@app/query/cadre/api';

import { NetworkListItemLayout } from './components/network-list-item.layout';

interface NetworkListItemProps {
  network: Network;
  isActive: boolean;
  onNetworkSelected(): void;
  onRemoveNetwork(): void;
  onEditNetwork(): void;
}
export function NetworkListItem({
  network,
  isActive,
  onNetworkSelected,
  onRemoveNetwork,
  onEditNetwork,
}: NetworkListItemProps) {
  const probe = useQuery({
    queryKey: ['cadre', 'probe', network.solanaRpc, network.chainRpc],
    queryFn: () =>
      call<{ chain: { ok: boolean }; solana: { ok: boolean } }>('probeNetwork', {
        solanaRpc: network.solanaRpc,
        chainRpc: network.chainRpc,
      }),
    refetchInterval: 10000,
  });
  // A network is selectable while its endpoints are unknown or up; editing is always possible.
  const isOnline = !probe.data || (probe.data.chain.ok && probe.data.solana.ok);
  return (
    <NetworkListItemLayout
      isActive={isActive}
      isOnline={isOnline}
      network={network}
      onSelectNetwork={onNetworkSelected}
      onEditNetwork={onEditNetwork}
      onRemoveNetwork={onRemoveNetwork}
    />
  );
}
