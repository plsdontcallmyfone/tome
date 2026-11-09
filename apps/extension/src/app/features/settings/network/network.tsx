import { useNavigate } from 'react-router';

import { Button, Sheet, SheetHeader } from '@kit/ui';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { RouteUrls } from '@shared/route-urls';
import type { Network } from '@shared/tome/networks';

import { NetworkListItem } from '@app/features/settings/network/network-list-item';
import { call } from '@app/query/tome/api';
import { useRefreshWallet, useWalletState } from '@app/query/tome/hooks';

interface NetworkSheetProps {
  onClose(): void;
}

export function NetworkSheet({ onClose }: NetworkSheetProps) {
  const navigate = useNavigate();
  const { data: st } = useWalletState();
  const refresh = useRefreshWallet();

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
