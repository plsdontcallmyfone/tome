import { QueryClient } from '@tanstack/react-query';

import { IS_TEST_ENV } from '@shared/environment';

// Wallet data comes from the background engine (agent-chain node + Solana RPC); nothing is
// persisted on this side, so a reopened popup never shows stale balances as current.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: IS_TEST_ENV ? false : 1,
      refetchOnWindowFocus: true,
    },
  },
});

export async function persistAndRenderApp(renderApp: () => void) {
  renderApp();
}
