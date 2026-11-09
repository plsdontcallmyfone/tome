import { RouteUrls } from '@shared/route-urls';

/** Where the unlock page returns to: the page that sent here (state.from), else home. */
export function unlockReturnPath(state: unknown) {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith(RouteUrls.Unlock)
    ? from
    : RouteUrls.Home;
}
