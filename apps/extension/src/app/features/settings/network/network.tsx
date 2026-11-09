import { useNavigate } from 'react-router';

import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { Button, Sheet, SheetHeader } from '@cadre/ui';

import type { Network } from '@shared/cadre/networks';
import { RouteUrls } from '@shared/route-urls';

import { NetworkListItem } from '@app/features/settings/network/network-list-item';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre, useWalletState } from '@app/query/cadre/hooks';

interface NetworkSheetProps {
  onClose(): void;
}

export function NetworkSheet({ onClose }: NetworkSheetProps) {
  const navigate = useNavigate();
  const { data: st } = useWalletState();
  const refresh = useRefreshCadre();

  async function selectNetwork(id: string) {
    await call('selectNetwork', { id });
    await refresh();
    onClose();
  }

  async function removeNetwork(id: string) {
    await call('deleteNetwork', { id });
    await refresh();
  }

  return (
    <Sheet
      header={<SheetHeader title="Change network" />}
      isShowing
      onClose={onClose}
      footer={
        <Button
          data-testid={SettingsSelectors.AddNewNetworkBtn}
          fullWidth
          onClick={() => {
            onClose();
            void navigate(RouteUrls.AddNetwork);
          }}
        >
          Add a network
        </Button>
      }
    >
      {(st?.networks ?? []).map((n: Network) => (
        <NetworkListItem
          key={n.id}
          network={n}
          isActive={st?.network.id === n.id}
          onNetworkSelected={() => selectNetwork(n.id)}
          onRemoveNetwork={() => removeNetwork(n.id)}
          onEditNetwork={() => {
            onClose();
            void navigate(RouteUrls.EditNetwork, { state: { network: n } });
          }}
        />
      ))}
    </Sheet>
  );
}
