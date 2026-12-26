// Stand-in for collect-line.tsx in a build without the rewards companion (TOME_COLLECT unset): no line.
import type { CollectState } from './collect.off';

export function CollectLine(_: { state: CollectState; onPause(on: boolean): void }) {
  return null;
}
