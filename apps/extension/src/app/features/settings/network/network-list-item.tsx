import { useQuery } from '@tanstack/react-query';

import type { Network } from '@shared/tome/networks';

import { call } from '@app/query/tome/api';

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
    queryKey: ['wallet', 'probe', network.solanaRpc, network.hlApi, network.tomeApi],
    queryFn: () =>
      call<{ solana: { ok: boolean }; hl: { ok: boolean }; tome: { ok: boolean } }>(
        'probeNetwork',
        { solanaRpc: network.solanaRpc, hlApi: network.hlApi, tomeApi: network.tomeApi }
      ),
    refetchInterval: 10000,
  });
  // A network is selectable while its endpoints are unknown or up; editing is always possible.
  const isOnline = !probe.data || (probe.data.solana.ok && probe.data.hl.ok);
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
