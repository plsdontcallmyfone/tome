// In-wallet notices from the signed remote config (docs/REMOTE-CONFIG.md): plain text in the
// wallet's own Callout, an optional https link, dismissed per notice id on this device.
import { useState } from 'react';

import { Box, Stack, styled } from 'cadre-styles/jsx';

import { Callout } from '@cadre/ui';

import { noticesFor } from '@shared/cadre/remote-config/effective';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';
import { useRemoteConfig, useWalletState } from '@app/query/cadre/hooks';

const DISMISSED = 'cadre:dismissed-notices';

function readDismissed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DISMISSED) ?? '[]');
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function RemoteNotices() {
  const { data: cfg } = useRemoteConfig();
  const net = useWalletState().data?.network;
  const [dismissed, setDismissed] = useState(readDismissed);
  if (!cfg || !net) return null;
  const list = noticesFor(cfg, net.id, Math.floor(Date.now() / 1000)).filter(
    n => !dismissed.includes(n.id)
  );
  if (!list.length) return null;
  const dismiss = (id: string) => {
    const next = [...dismissed, id];
    setDismissed(next);
    try {
      localStorage.setItem(DISMISSED, JSON.stringify(next.slice(-50)));
    } catch {
      /* private mode: dismissed for this session only */
    }
  };
  return (
    <Stack gap="space.02" px={{ base: 'space.05', md: 0 }} pb="space.03">
      {list.map(n => (
        <Callout key={n.id} variant={n.level} data-testid="remote-notice">
          <styled.span>{n.text}</styled.span>
          <Box display="flex" gap="space.04" mt="space.02">
            {n.url && (
              <styled.button
                type="button"
                textStyle="label.03"
                textDecoration="underline"
                onClick={() => openInNewTab(n.url!)}
              >
                Learn more
              </styled.button>
            )}
            <styled.button
              type="button"
              textStyle="label.03"
              textDecoration="underline"
              data-testid="remote-notice-dismiss"
              onClick={() => dismiss(n.id)}
            >
              Dismiss
            </styled.button>
          </Box>
        </Callout>
      ))}
    </Stack>
  );
}
