import { Stack, styled } from 'cadre-styles/jsx';

import { Avatar, Button, ItemLayout, Sheet, SheetHeader } from '@cadre/ui';

import { shortAddress } from '@shared/cadre/core/cx-address';

import { call } from '@app/query/cadre/api';
import { usePermissions, useRefreshCadre } from '@app/query/cadre/hooks';

const host = (o: string) => o.replace(/^https?:\/\//, '');

interface ConnectedAppsSheetProps {
  onClose(): void;
}

/** Sites connected over window.cadre / the Solana Wallet Standard wallet, with revoke. */
export function ConnectedAppsSheet({ onClose }: ConnectedAppsSheetProps) {
  const { data: perms = [], refetch } = usePermissions();
  const refresh = useRefreshCadre();

  async function stopReading(origin: string) {
    await call('revokeDmOpen', { origin });
    await refetch();
  }

  async function revoke(origin: string) {
    await call('revoke', { origin });
    await refetch();
    await refresh();
  }

  return (
    <Sheet header={<SheetHeader title="Connected apps" />} isShowing onClose={onClose}>
      <Stack px="space.05" pb="space.05" gap="space.03" data-testid="connected-apps">
        {perms.length === 0 && (
          <styled.p textStyle="body.02" color="ink.text-subdued" py="space.05">
            No app is connected. Apps ask to connect through window.cadre or the browser's wallet
            list.
          </styled.p>
        )}
        {perms.map(p => (
          <ItemLayout
            key={p.origin}
            img={<Avatar fallback={host(p.origin).slice(0, 1).toUpperCase()} />}
            titleLeft={host(p.origin)}
            captionLeft={`${[p.cadre && 'Agent chain', p.solana && 'Native']
              .filter(Boolean)
              .join(
                ' + '
              )}, account ${shortAddress(p.account)}${p.dmOpen ? ', reads sealed messages' : ''}`}
            titleRight={
              <Button size="sm" variant="outline" onClick={() => revoke(p.origin)}>
                Revoke
              </Button>
            }
            captionRight={
              p.dmOpen ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => stopReading(p.origin)}
                  data-testid="connected-app-stop-reading"
                >
                  Stop reading messages
                </Button>
              ) : undefined
            }
          />
        ))}
      </Stack>
    </Sheet>
  );
}
